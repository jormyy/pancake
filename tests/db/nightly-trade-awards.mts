import assert from 'node:assert/strict'

const db = new URL(Deno.env.get('SUPABASE_DB_URL')!)
const api = new URL(Deno.env.get('SUPABASE_URL')!)
assert.equal(db.hostname, '127.0.0.1')
assert.equal(db.port, Deno.env.get('PANCAKE_TEST_DB_PORT') ?? '54322')
assert.equal(api.hostname, '127.0.0.1')
assert.equal(api.port, Deno.env.get('PANCAKE_TEST_API_PORT') ?? '54321')
const zones = ['America/Los_Angeles', 'America/Tijuana']
let handler: (request: Request) => Promise<Response>

async function runWorker(timezone: string, date: string) {
  if (!handler) {
    const descriptor = Object.getOwnPropertyDescriptor(Deno, 'serve')!
    Object.defineProperty(Deno, 'serve', { value: (callback: typeof handler) => { handler = callback } })
    try { await import('../../supabase/functions/process-waivers/index.ts') } finally { Object.defineProperty(Deno, 'serve', descriptor) }
  }
  const response = await handler(new Request('http://localhost/process-waivers', {
    method: 'POST', headers: { 'x-internal-function-token': Deno.env.get('PANCAKE_EDGE_INTERNAL_TOKEN')! },
    body: JSON.stringify({ timezone, date }),
  }))
  assert.equal(response.status, 200, await response.clone().text())
  return (await response.json()).processed
}

function psql(statement?: string) {
  return new Deno.Command('psql', {
    env: { PGHOST: db.hostname, PGPORT: db.port, PGUSER: db.username, PGPASSWORD: decodeURIComponent(db.password),
      PGDATABASE: db.pathname.slice(1), PGOPTIONS: '-c statement_timeout=30000' },
    args: ['-XqAtv', 'ON_ERROR_STOP=1', ...(statement ? ['-c', statement] : [])],
    stdin: statement ? 'null' : 'piped', stdout: 'piped', stderr: 'piped',
  })
}

async function sql(statement: string) {
  const result = await psql(statement).output()
  assert.equal(result.code, 0, new TextDecoder().decode(result.stderr))
  return new TextDecoder().decode(result.stdout).trim()
}

// Release on the RPC response, not a timer: even a slow worker has to actually skip this trade.
async function holdTrade(tag: string, zone: string) {
  const blocker = psql().spawn()
  const input = blocker.stdin.getWriter()
  const output = blocker.stdout.getReader()
  const release = async () => {
    await input.close()
    await output.cancel()
    await blocker.stderr.cancel()
    assert.equal((await blocker.status).code, 0)
  }
  try {
    await input.write(new TextEncoder().encode(`BEGIN; SELECT count(*) FROM (SELECT id FROM trades
      WHERE league_id IN (SELECT id FROM leagues WHERE name='${tag}' AND timezone='${zone}') FOR UPDATE) locked;\n`))
    assert.equal(new TextDecoder().decode((await output.read()).value).trim(), '1', 'trade row locked')
    return release
  } catch (error) {
    await release()
    throw error
  }
}

async function checkAwards(holds: number, first: number) {
  assert.equal(await sql('SELECT count(*) FROM leagues'), '0', 'The worker drains globally; use an empty isolated stack')
  const support = await Deno.readTextFile(new URL('./rules-support.sql', import.meta.url))
  const tag = crypto.randomUUID()
  const fixture = `SELECT id FROM leagues WHERE name='${tag}'`
  const day = await sql(`SELECT (now() AT TIME ZONE '${zones[first]}')::date`)
  const fetch = globalThis.fetch
  let release: (() => Promise<void>) | undefined
  try {
    await sql(`BEGIN;
      ${support}
      DO $$
      DECLARE
        f record; deal uuid; i_member int; ids uuid[]; zone text; day date; held boolean; paid boolean;
      BEGIN
        WITH inserted AS (
          INSERT INTO players(first_name,last_name,position,eligible_positions,injury_status)
            SELECT '${tag}', i::text, 'PG', ARRAY['PG'], CASE WHEN i=1 THEN 'Out' END FROM generate_series(1,7) i
            RETURNING id,last_name
        ) SELECT array_agg(id ORDER BY last_name) INTO ids FROM inserted;
        FOR i IN 1..${holds + 2} LOOP
          held := i <= ${holds};
          paid := i = ${holds + 2};
          zone := CASE WHEN paid THEN '${zones[1]}' ELSE '${zones[0]}' END;
          day := (now() AT TIME ZONE zone)::date;
          SELECT * INTO f FROM pg_temp.rules_fixture(2, 9654);
          UPDATE leagues SET name='${tag}', timezone=zone, roster_size=5, ir_slots=1,
            waiver_mode=CASE WHEN paid THEN 'faab' ELSE 'rolling' END, faab_starting_budget=100,
            trade_veto_mode='commissioner', trade_veto_window_hours=24 WHERE id=f.league_id;
          UPDATE lineup_optimizer_settings SET enabled=false WHERE league_id=f.league_id;
          INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
            SELECT f.league_id,f.season_id,f.member_ids[1],id,'draft' FROM unnest(CASE WHEN held THEN ids[1:1] ELSE ids[1:5] END) id
            UNION ALL SELECT f.league_id,f.season_id,f.member_ids[2],ids[6],'draft';
          deal := public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],
            CASE WHEN held THEN ids[1:1] ELSE ids[1:2] END,ids[6:6],'{}','{}',p_offer_faab_amount => CASE WHEN paid THEN 7 ELSE 0 END);
          PERFORM public.accept_trade_with_plan_atomic(deal,f.member_ids[2],f.user_ids[2],'{}',
            CASE WHEN held THEN ids[1:1] ELSE '{}'::uuid[] END,'{}');
          UPDATE trades SET veto_window_expires_at=now()-make_interval(mins => ${holds + 3}-i) WHERE id=deal;
          IF NOT held THEN
            FOREACH i_member IN ARRAY ARRAY[${first + 1},${2 - first}] LOOP
              PERFORM public.create_waiver_claim_atomic(f.league_id,f.member_ids[i_member],ids[7],NULL,f.user_ids[i_member],11);
            END LOOP;
            UPDATE waiver_claims SET process_date=day, submitted_at=(day::timestamp AT TIME ZONE zone) - interval '1 hour'
              WHERE league_id=f.league_id;
          END IF;
        END LOOP;
        UPDATE players SET injury_status=NULL WHERE id=ids[1];
      END $$;
      COMMIT;`)
    if (!holds) release = await holdTrade(tag, zones[first])
    const turns: string[][] = []
    const activated: string[] = []
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const response = await fetch(input, init)
      if (url.pathname.endsWith('/process_due_accepted_trades_atomic')) {
        if (release) { await release(); release = undefined }
        turns.push((await response.clone().json()).map((trade: { status: string }) => trade.status))
      }
      if (url.pathname.endsWith('/trades') && url.searchParams.get('status') === 'eq.completed') {
        activated.push(url.searchParams.get('id')!)
      }
      return response
    }
    await runWorker(zones[first], day)
    const awards = () => sql(`SELECT l.waiver_mode,c.priority_at_submission,c.status,r.member_id=c.member_id,t.status,b.balance
      FROM waiver_claims c JOIN leagues l ON l.id=c.league_id JOIN trades t ON t.league_id=l.id
      LEFT JOIN roster_players r ON r.league_id=l.id AND r.player_id=c.player_id
      LEFT JOIN faab_balances b ON b.league_id=l.id AND b.member_id=c.member_id
      WHERE l.name='${tag}' ORDER BY l.waiver_mode,c.priority_at_submission`)
    const initial = await awards()
    const firstTurns = turns.splice(0)
    assert.equal(await runWorker(zones[1 - first], day), 0)
    const replay = await awards()
    assert.equal(initial, ['faab|1|succeeded|t|completed|82', 'faab|2|failed_priority|f|completed|107',
      'rolling|1|succeeded|t|completed|100', 'rolling|2|failed_priority|f|completed|100'].join('\n'))
    assert.equal(replay, initial)
    assert.deepEqual(firstTurns, [holds ? Array(holds).fill('deferred') : ['completed'],
      holds ? ['completed', 'completed'] : ['completed']])
    assert.deepEqual(turns, [Array(holds).fill('deferred')])
    assert.equal(new Set(activated).size, 2)
    assert.equal(activated.length, 2)
  } finally {
    globalThis.fetch = fetch
    await release?.()
    await sql(`BEGIN; CREATE TEMP TABLE fixture_users AS SELECT user_id FROM league_members WHERE league_id IN (${fixture});
      DELETE FROM leagues WHERE name='${tag}'; DELETE FROM players WHERE first_name='${tag}';
      DELETE FROM auth.users WHERE id IN (SELECT user_id FROM fixture_users); COMMIT`)
  }
}

for (const first of [0, 1]) for (const holds of [50, 0]) {
  Deno.test({
    name: `nightly trades: ${zones[first]} first, priority wins ${holds ? 'behind 50 holds' : 'after a row lock'}`,
    fn: () => checkAwards(holds, first),
  })
}
