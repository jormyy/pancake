import assert from 'node:assert/strict'

const db = new URL(Deno.env.get('SUPABASE_DB_URL')!)
const api = new URL(Deno.env.get('SUPABASE_URL')!)
assert.equal(db.hostname, '127.0.0.1')
assert.equal(db.port, Deno.env.get('PANCAKE_TEST_DB_PORT') ?? '54322')
assert.equal(api.hostname, '127.0.0.1')
assert.equal(api.port, Deno.env.get('PANCAKE_TEST_API_PORT') ?? '54321')
const zones = ['America/Los_Angeles', 'America/Tijuana']
let handler: (request: Request) => Promise<Response>

async function invokeWorker(timezone: string, date: string) {
  if (!handler) {
    const descriptor = Object.getOwnPropertyDescriptor(Deno, 'serve')!
    Object.defineProperty(Deno, 'serve', { value: (callback: typeof handler) => { handler = callback } })
    try { await import('../../supabase/functions/process-waivers/index.ts') } finally { Object.defineProperty(Deno, 'serve', descriptor) }
  }
  return handler(new Request('http://localhost/process-waivers', {
    method: 'POST', headers: { 'x-internal-function-token': Deno.env.get('PANCAKE_EDGE_INTERNAL_TOKEN')! },
    body: JSON.stringify({ timezone, date }),
  }))
}

async function runWorker(timezone: string, date: string) {
  const response = await invokeWorker(timezone, date)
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

async function removeFixture(tag: string) {
  await sql(`BEGIN; CREATE TEMP TABLE fixture_users AS SELECT user_id FROM league_members
      WHERE league_id IN (SELECT id FROM leagues WHERE name='${tag}');
    DELETE FROM leagues WHERE name='${tag}'; DELETE FROM players WHERE first_name='${tag}';
    DELETE FROM auth.users WHERE id IN (SELECT user_id FROM fixture_users); COMMIT`)
}

async function checkAwards(holds: number, first: number) {
  assert.equal(await sql('SELECT count(*) FROM leagues'), '0', 'The worker drains globally; use an empty isolated stack')
  const support = await Deno.readTextFile(new URL('./rules-support.sql', import.meta.url))
  const tag = crypto.randomUUID()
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
    await removeFixture(tag)
  }
}

for (const first of [0, 1]) for (const holds of [50, 0]) {
  Deno.test({
    name: `nightly trades: ${zones[first]} first, priority wins ${holds ? 'behind 50 holds' : 'after a row lock'}`,
    fn: () => checkAwards(holds, first),
  })
}

// Only Auto IR or the two-for-one deal makes room for the higher bidder. A later
// run cannot reverse a premature award, even after it clears the roster spot.
async function withCompetingBids(
  preparation: 'trade' | 'Auto IR', count: number, check: (day: string, awards: () => Promise<string>) => Promise<void>,
) {
  assert.equal(await sql('SELECT count(*) FROM leagues'), '0', 'The worker drains globally; use an empty isolated stack')
  const support = await Deno.readTextFile(new URL('./rules-support.sql', import.meta.url))
  const tag = crypto.randomUUID()
  const day = await sql(`SELECT (now() AT TIME ZONE '${zones[0]}')::date`)
  try {
    await sql(`BEGIN;
      ${support}
      DO $$
      DECLARE f record; deal uuid; ids uuid[];
      BEGIN
        WITH inserted AS (
          INSERT INTO players(first_name,last_name,position,eligible_positions)
            SELECT '${tag}', i::text, 'PG', ARRAY['PG'] FROM generate_series(1,7) i RETURNING id,last_name
        ) SELECT array_agg(id ORDER BY last_name) INTO ids FROM inserted;
        FOR i IN 1..${count} LOOP
          SELECT * INTO f FROM pg_temp.rules_fixture(2, 9655);
          UPDATE leagues SET name='${tag}', timezone='${zones[0]}', roster_size=5, ir_slots=1, waiver_mode='faab',
            faab_starting_budget=100, trade_veto_mode='commissioner', trade_veto_window_hours=24 WHERE id=f.league_id;
          INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
            SELECT f.league_id,f.season_id,f.member_ids[1],id,'draft' FROM unnest(ids[1:5]) id
            UNION ALL SELECT f.league_id,f.season_id,f.member_ids[2],ids[6],'draft';
          IF ${preparation === 'Auto IR'} THEN
            UPDATE players SET injury_status='Out', injury_expected_return=(current_date+30)::text WHERE id=ids[1];
            UPDATE lineup_optimizer_settings SET enabled=false WHERE league_id=f.league_id;
            INSERT INTO lineup_optimizer_settings(league_id,league_season_id,member_id,enabled)
              VALUES(f.league_id,f.season_id,f.member_ids[1],true)
              ON CONFLICT ON CONSTRAINT lineup_optimizer_settings_pkey DO UPDATE SET enabled=true;
          ELSE
            deal := public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],ids[1:2],ids[6:6],'{}','{}');
            PERFORM public.accept_trade_with_plan_atomic(deal,f.member_ids[2],f.user_ids[2],'{}','{}','{}');
            UPDATE trades SET veto_window_expires_at=now()-interval '1 minute' WHERE id=deal;
          END IF;
          PERFORM public.create_waiver_claim_atomic(f.league_id,f.member_ids[1],ids[7],NULL,f.user_ids[1],50);
          PERFORM public.create_waiver_claim_atomic(f.league_id,f.member_ids[2],ids[7],NULL,f.user_ids[2],1);
          UPDATE waiver_claims SET process_date='${day}', submitted_at=('${day}'::timestamp AT TIME ZONE '${zones[0]}') - interval '1 hour'
            WHERE league_id=f.league_id;
        END LOOP;
      END $$;
      COMMIT;`)
    await check(day, () => sql(`SELECT coalesce(t.status::text, CASE WHEN EXISTS (
        SELECT 1 FROM roster_players WHERE league_id=c.league_id AND is_on_ir) THEN 'on IR' ELSE 'active' END),
        c.bid_amount,c.status,r.member_id=c.member_id,b.balance,
        (SELECT count(*) FROM roster_transactions WHERE related_claim_id=c.id AND transaction_type='waiver_add')
      FROM waiver_claims c LEFT JOIN trades t ON t.league_id=c.league_id
      JOIN faab_balances b ON b.member_id=c.member_id AND b.league_season_id=c.league_season_id
      LEFT JOIN roster_players r ON r.league_id=c.league_id AND r.player_id=c.player_id
      ORDER BY c.league_id,c.bid_amount DESC`))
  } finally {
    await removeFixture(tag)
  }
}

const highBidWins = (ready: string) => `${ready}|50|succeeded|t|50|1\n${ready}|1|failed_priority|f|100|0`
const pending = (state: string) => `${state}|50|pending||100|0\n${state}|1|pending||100|0`
const statementTimeout = () => Response.json({ code: '57014', message: 'canceling statement due to statement timeout' }, { status: 500 })

for (const fault of ['503', 'statement timeout', 'dropped connection', 'lost reply after commit', 'missing RPC']) {
  Deno.test(`nightly trades: ${fault} leaves both bids pending until the next run`, () => withCompetingBids('trade', 1, async (day, awards) => {
    const fetch = globalThis.fetch
    let attempts = 0
    let batches = 0
    globalThis.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname
      if (path.endsWith('/process_waiver_batch')) batches++
      if (path.endsWith('/process_due_accepted_trades_atomic') && ++attempts === 1) {
        if (fault === 'missing RPC') return fetch(`${api}rest/v1/rpc/missing_settlement`, init)
        if (fault === '503') return new Response('Service unavailable', { status: 503 })
        if (fault === 'statement timeout') return statementTimeout()
        if (fault === 'lost reply after commit') await (await fetch(input, init)).arrayBuffer()
        throw new TypeError('fetch failed')
      }
      return fetch(input, init)
    }
    const response = await invokeWorker(zones[0], day).finally(() => { globalThis.fetch = fetch })
    const interrupted = await awards()
    await runWorker(zones[0], day)
    const recovered = await awards()
    assert.equal(await runWorker(zones[0], day), 0)
    const trade = fault === 'lost reply after commit' ? 'completed' : 'accepted'
    assert.deepEqual({ status: response.status, attempts, batches, interrupted, recovered, replay: await awards() }, {
      status: 500, attempts: 1, batches: 1,
      interrupted: pending(trade), recovered: highBidWins('completed'), replay: highBidWins('completed'),
    })
  }))
}

Deno.test('nightly trades: a rolled-back batch splits before awarding the higher bids', () => withCompetingBids('trade', 5, async (day, awards) => {
  const fetch = globalThis.fetch
  const limits: number[] = []
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    if (new URL(request.url).pathname.endsWith('/process_due_accepted_trades_atomic')) {
      const { p_limit } = await request.clone().json()
      limits.push(p_limit)
      if (p_limit > 2) return statementTimeout()
    }
    return fetch(request)
  }
  await runWorker(zones[0], day).finally(() => { globalThis.fetch = fetch })
  assert.deepEqual(limits, [50, 2, 2, 1])
  assert.equal(await awards(), Array(5).fill(highBidWins('completed')).join('\n'))
}))

// Drop a real request after Deno writes it. A close before the first byte
// can be retried by the HTTP client instead of reaching the worker.
async function failRequest(fetch: typeof globalThis.fetch, fault: 'disconnect' | 'HTTP 500') {
  using listener = Deno.listen({ hostname: '127.0.0.1', port: 0 })
  const response = fetch(`http://127.0.0.1:${listener.addr.port}/`, { method: 'POST' })
  using connection = await listener.accept()
  await connection.read(new Uint8Array(1024))
  if (fault === 'HTTP 500') {
    const reply = 'HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 5\r\n\r\nerror'
    await connection.write(new TextEncoder().encode(reply))
  }
  return response
}

for (const rpc of ['get_nightly_auto_ir_members', 'auto_manage_ir_service']) {
  for (const fault of ['disconnect', 'HTTP 500', 'missing RPC']) {
    Deno.test(`nightly Auto IR: ${rpc} ${fault} never awards the $1 bid`, () => withCompetingBids('Auto IR', 1, async (day, awards) => {
      const fetch = globalThis.fetch
      let attempts = 0
      let batches = 0
      globalThis.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname
        if (path.endsWith('/process_waiver_batch')) batches++
        if (path.endsWith(`/${rpc}`)) {
          attempts++
          if (fault === 'HTTP 500' || (fault === 'disconnect' && attempts === 1)) return failRequest(fetch, fault)
          if (fault === 'missing RPC') return fetch(`${api}rest/v1/rpc/missing_auto_ir`, init)
        }
        return fetch(input, init)
      }
      const response = await invokeWorker(zones[0], day).finally(() => { globalThis.fetch = fetch })
      const first = await awards()
      await runWorker(zones[0], day)
      const retry = await awards()
      assert.equal(await runWorker(zones[0], day), 0)
      const winner = highBidWins('on IR')
      const recoveredInRun = fault === 'disconnect'
      assert.deepEqual({ status: response.status, attempts, first, retry, replay: await awards() }, {
        status: recoveredInRun ? 200 : 500,
        attempts: recoveredInRun ? 2 : fault === 'HTTP 500' ? 5 : 1,
        first: recoveredInRun ? winner : pending('active'), retry: winner, replay: winner,
      })
      if (!recoveredInRun) assert.equal(batches, 1)
    }))
  }
}
