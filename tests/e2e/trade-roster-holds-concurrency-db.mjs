import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const url = process.env.SUPABASE_DB_URL
assert(url && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname), 'Use an isolated local database')
const [league, season, p1, p2, p3, p4, ...rest] = Array.from({ length: 12 }, () => randomUUID())
const users = rest.slice(0, 3)
const members = rest.slice(3, 6)
const sharedLeague = randomUUID()
const sharedSeason = randomUUID()
const sharedUsers = Array.from({ length: 3 }, () => randomUUID())
const sharedMembers = Array.from({ length: 3 }, () => randomUUID())
const [sx, sy, sz, su, sv] = Array.from({ length: 5 }, () => randomUUID())
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`

function query(sql) {
  return new Promise((resolve, reject) => {
    const child = spawn('psql', [url, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let error = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { error += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, output: output.trim(), error }))
  })
}

const one = async (sql) => {
  const result = await query(sql)
  assert.equal(result.code, 0, result.error)
  return result.output
}

const race = (statements) => Promise.all(statements.map((statement) => query(`BEGIN; SET LOCAL statement_timeout='20s'; ${statement} SELECT pg_sleep(0.05); COMMIT;`)))

const propose = async () => {
  const tradeId = await one(`SELECT public.propose_multi_team_trade_atomic(${quote(league)},${quote(season)},${quote(members[0])},
    ARRAY[${quote(members[1])},${quote(members[2])}]::uuid[], jsonb_build_array(
      jsonb_build_object('fromMemberId',${quote(members[1])},'toMemberId',${quote(members[0])},'playerId',${quote(p2)}),
      jsonb_build_object('fromMemberId',${quote(members[0])},'toMemberId',${quote(members[2])},'playerId',${quote(p1)}),
      jsonb_build_object('fromMemberId',${quote(members[2])},'toMemberId',${quote(members[1])},'playerId',${quote(p4)})))`)
  await one(`SELECT public.accept_trade_atomic(${quote(tradeId)},${quote(members[1])})`)
  return tradeId
}

const state = async (tradeId) => {
  const row = await one(`SELECT json_build_object(
    'status', trade.status,
    'undoerAccepted', (SELECT accepted_at IS NOT NULL FROM trade_participants WHERE trade_id=trade.id AND member_id=${quote(members[1])}),
    'accepted', (SELECT count(*) FROM trade_participants WHERE trade_id=trade.id AND accepted_at IS NOT NULL),
    'teams', (SELECT count(*) FROM trade_participants WHERE trade_id=trade.id))
    FROM trades trade
    WHERE trade.id=${quote(tradeId)}`)
  return JSON.parse(row)
}

let finalWins = 0
let undoWins = 0
const assertLegal = async (tradeId, undone, label) => {
  const current = await state(tradeId)
  if (current.status === 'accepted') {
    assert.equal(current.accepted, current.teams, `${label}: accepted trade keeps every acceptance`)
    assert.ok(!undone, `${label}: an undo succeeded on a trade that became accepted`)
    finalWins++
    return
  }
  assert.equal(current.status, 'pending', `${label}: unexpected status ${current.status}`)
  assert.ok(current.accepted < current.teams, `${label}: a unanimous pending trade is illegal`)
  assert.equal(current.undoerAccepted, !undone, `${label}: the undo result disagrees with the stored acceptance`)
  if (undone) undoWins++
}

try {
  await one(`BEGIN;
    INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      SELECT id::uuid,'authenticated','authenticated',id||'@example.test','x',now(),'{}','{}',now(),now() FROM unnest(ARRAY[${users.map(quote).join(',')}]) id;
    INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,ir_slots,taxi_slots,trade_veto_mode,allow_inactive_trades)
      VALUES(${quote(league)},'Undo race',${quote(league)},${quote(users[0])},'active',2,0,0,'disabled',true);
    INSERT INTO league_seasons(id,league_id,season_year,is_current) VALUES(${quote(season)},${quote(league)},9712,true);
    ${members.map((id, index) => `INSERT INTO league_members(id,league_id,user_id,role,team_name) VALUES(${quote(id)},${quote(league)},${quote(users[index])},'${index === 0 ? 'commissioner' : 'manager'}','Hold race team ${index + 1}');`).join('\n')}
    INSERT INTO players(id,first_name,last_name,position,eligible_positions)
      VALUES(${quote(p1)},'Hold','One','PG',ARRAY['PG']),(${quote(p2)},'Hold','Two','PG',ARRAY['PG']),(${quote(p3)},'Hold','Three','PG',ARRAY['PG']),(${quote(p4)},'Hold','Four','PG',ARRAY['PG']);
    INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
      VALUES(${quote(league)},${quote(season)},${quote(members[0])},${quote(p1)},'verification'),
            (${quote(league)},${quote(season)},${quote(members[1])},${quote(p2)},'verification'),
            (${quote(league)},${quote(season)},${quote(members[1])},${quote(p3)},'verification'),
            (${quote(league)},${quote(season)},${quote(members[2])},${quote(p4)},'verification');
    COMMIT;`)

  const undo = (tradeId) => `SELECT public.retract_trade_acceptance_atomic(${quote(tradeId)},${quote(members[1])},${quote(users[1])},1);`
  const finalAccept = (tradeId) => `SELECT public.accept_trade_atomic(${quote(tradeId)},${quote(members[2])});`
  const iterations = 24
  for (let index = 0; index < iterations; index++) {
    const tradeId = await propose()
    const [accepted, undone] = await race([finalAccept(tradeId), undo(tradeId)])
    assert.ok(
      accepted.code === 0 || /league is busy|already accepted|no longer pending|Every team has accepted/i.test(accepted.error),
      `iteration ${index}: unexpected acceptance failure ${accepted.error}`,
    )
    assert.ok(
      undone.code === 0 || /league is busy|Every team has accepted|You have not accepted/i.test(undone.error),
      `iteration ${index}: unexpected undo failure ${undone.error}`,
    )
    await assertLegal(tradeId, undone.code === 0, `iteration ${index}`)
    await one(`DELETE FROM trades WHERE id=${quote(tradeId)}`)
  }

  const reverseIterations = 24
  for (let index = 0; index < reverseIterations; index++) {
    const tradeId = await propose()
    const [undone, accepted] = await race([undo(tradeId), finalAccept(tradeId)])
    assert.ok(
      undone.code === 0 || /league is busy|Every team has accepted|You have not accepted/i.test(undone.error),
      `reverse iteration ${index}: unexpected undo failure ${undone.error}`,
    )
    assert.ok(
      accepted.code === 0 || /league is busy|already accepted|no longer pending|Every team has accepted/i.test(accepted.error),
      `reverse iteration ${index}: unexpected acceptance failure ${accepted.error}`,
    )
    await assertLegal(tradeId, undone.code === 0, `reverse iteration ${index}`)
    await one(`DELETE FROM trades WHERE id=${quote(tradeId)}`)
  }

  const lateAccepts = [
    (tradeId) => `SELECT public.accept_trade_atomic(${quote(tradeId)},${quote(members[1])},1);`,
    (tradeId) => `SELECT public.accept_trade_with_plan_atomic(${quote(tradeId)},${quote(members[1])},${quote(users[1])},'{}','{}',ARRAY[${quote(p3)}]::uuid[],'[]',1);`,
  ]
  const lateIterations = 24
  let lateRejections = 0
  for (let index = 0; index < lateIterations; index++) {
    const tradeId = await propose()
    const [undone, late] = await race([undo(tradeId), lateAccepts[index % 2](tradeId)])
    assert.ok(undone.code === 0 || /league is busy/i.test(undone.error), `late iteration ${index}: unexpected undo failure ${undone.error}`)
    assert.notEqual(late.code, 0, `late iteration ${index}: an acceptance made before the undo was applied after it`)
    assert.match(late.error, /league is busy|already accepted|This offer changed/i, `late iteration ${index}`)
    if (/This offer changed/.test(late.error)) lateRejections++
    await assertLegal(tradeId, undone.code === 0, `late iteration ${index}`)
    assert.equal(await one(`SELECT cardinality(drop_player_ids) FROM trade_participants WHERE trade_id=${quote(tradeId)} AND member_id=${quote(members[1])}`), '0',
      `late iteration ${index}: a rejected acceptance changed the saved drops`)
    await one(`DELETE FROM trades WHERE id=${quote(tradeId)}`)
  }
  assert.ok(lateRejections > 0, 'no late acceptance reached the version check')

  await one(`BEGIN;
    INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      SELECT id::uuid,'authenticated','authenticated',id||'@example.test','x',now(),'{}','{}',now(),now() FROM unnest(ARRAY[${sharedUsers.map(quote).join(',')}]) id;
    INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,ir_slots,taxi_slots,trade_veto_mode,allow_inactive_trades)
      VALUES(${quote(sharedLeague)},'Shared race',${quote(sharedLeague)},${quote(sharedUsers[0])},'active',2,0,0,'disabled',true);
    INSERT INTO league_seasons(id,league_id,season_year,is_current) VALUES(${quote(sharedSeason)},${quote(sharedLeague)},9811,true);
    ${sharedMembers.map((id, index) => `INSERT INTO league_members(id,league_id,user_id,role,team_name) VALUES(${quote(id)},${quote(sharedLeague)},${quote(sharedUsers[index])},'${index === 0 ? 'commissioner' : 'manager'}','Shared race team ${index + 1}');`).join('\n')}
    INSERT INTO players(id,first_name,last_name,position,eligible_positions)
      VALUES(${quote(sx)},'Shared','X','PG',ARRAY['PG']),(${quote(sy)},'Shared','Y','PG',ARRAY['PG']),(${quote(sz)},'Shared','Z','PG',ARRAY['PG']),(${quote(su)},'Shared','U','PG',ARRAY['PG']),(${quote(sv)},'Shared','V','PG',ARRAY['PG']);
    INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
      VALUES(${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[0])},${quote(sx)},'verification'),
            (${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[1])},${quote(sy)},'verification'),
            (${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[1])},${quote(sz)},'verification'),
            (${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[2])},${quote(su)},'verification'),
            (${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[2])},${quote(sv)},'verification');
    COMMIT;`)

  const proposeShared = (to, request) => one(`SELECT public.propose_trade_atomic(${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[0])},${quote(to)},
    ARRAY[${quote(sx)}]::uuid[], ARRAY[${request.map(quote).join(',')}]::uuid[], '{}'::uuid[], '{}'::uuid[], NULL, NULL, 0, 0)`)

  const proposeSharedThree = () => one(`SELECT public.propose_multi_team_trade_atomic(${quote(sharedLeague)},${quote(sharedSeason)},${quote(sharedMembers[0])},
    ARRAY[${quote(sharedMembers[2])},${quote(sharedMembers[1])}]::uuid[], jsonb_build_array(
      jsonb_build_object('fromMemberId',${quote(sharedMembers[0])},'toMemberId',${quote(sharedMembers[2])},'playerId',${quote(sx)}),
      jsonb_build_object('fromMemberId',${quote(sharedMembers[2])},'toMemberId',${quote(sharedMembers[0])},'playerId',${quote(su)}),
      jsonb_build_object('fromMemberId',${quote(sharedMembers[2])},'toMemberId',${quote(sharedMembers[0])},'playerId',${quote(sv)}),
      jsonb_build_object('fromMemberId',${quote(sharedMembers[1])},'toMemberId',${quote(sharedMembers[2])},'faabAmount',1)))`)

  const assertSharedLegal = async (t1, t2, label) => {
    const current = JSON.parse(await one(`SELECT json_build_object(
      'accepted', (SELECT count(*) FROM trades WHERE id IN (${quote(t1)},${quote(t2)}) AND status='accepted'),
      'over', (SELECT count(*) FROM league_members m WHERE m.league_id=${quote(sharedLeague)} AND (
        (SELECT count(*) FROM roster_players r WHERE r.league_id=${quote(sharedLeague)} AND r.member_id=m.id AND NOT r.is_on_ir AND NOT r.is_on_taxi)
        + (SELECT count(*) FROM trade_items i JOIN trades t ON t.id=i.trade_id WHERE t.league_id=${quote(sharedLeague)} AND t.status='accepted' AND i.to_member_id=m.id AND i.player_id IS NOT NULL)
        - (SELECT count(*) FROM trade_items i JOIN trades t ON t.id=i.trade_id WHERE t.league_id=${quote(sharedLeague)} AND t.status='accepted' AND i.from_member_id=m.id AND i.player_id IS NOT NULL)
      ) > 2))`))
    assert.ok(current.accepted <= 1, `${label}: two accepted trades move the shared player`)
    assert.equal(current.over, 0, `${label}: an accepted trade leaves a roster over the limit`)
  }

  const sharedIterations = 12
  for (let index = 0; index < sharedIterations; index++) {
    const t1 = await proposeShared(sharedMembers[1], [sy, sz])
    const t2 = await proposeSharedThree()
    const results = await race([
      `SELECT public.accept_trade_atomic(${quote(t1)},${quote(sharedMembers[1])});`,
      `SELECT public.retract_trade_acceptance_atomic(${quote(t2)},${quote(sharedMembers[0])},${quote(sharedUsers[0])},1);`,
    ])
    assert.ok(
      results[0].code === 0 || /league is busy|already accepted|no longer pending|Every team has accepted|needs the roster spot/i.test(results[0].error),
      `shared retract iteration ${index}: unexpected acceptance failure ${results[0].error}`,
    )
    assert.ok(
      results[1].code === 0 || /league is busy|Every team has accepted|You have not accepted|no longer pending/i.test(results[1].error),
      `shared retract iteration ${index}: unexpected undo failure ${results[1].error}`,
    )
    await assertSharedLegal(t1, t2, `shared retract iteration ${index}`)
    await one(`DELETE FROM trades WHERE id IN (${quote(t1)},${quote(t2)})`)
  }

  for (let index = 0; index < sharedIterations; index++) {
    const t1 = await proposeShared(sharedMembers[1], [sy, sz])
    const t2 = await proposeShared(sharedMembers[2], [su, sv])
    const results = await race([
      `SELECT public.accept_trade_atomic(${quote(t1)},${quote(sharedMembers[1])});`,
      `SELECT public.accept_trade_atomic(${quote(t2)},${quote(sharedMembers[2])});`,
    ])
    assert.ok(
      results[0].code === 0 || /league is busy|already accepted|no longer pending|Every team has accepted|needs the roster spot/i.test(results[0].error),
      `shared accept iteration ${index}: unexpected first acceptance failure ${results[0].error}`,
    )
    assert.ok(
      results[1].code === 0 || /league is busy|already accepted|no longer pending|Every team has accepted|needs the roster spot/i.test(results[1].error),
      `shared accept iteration ${index}: unexpected second acceptance failure ${results[1].error}`,
    )
    await assertSharedLegal(t1, t2, `shared accept iteration ${index}`)
    await one(`DELETE FROM trades WHERE id IN (${quote(t1)},${quote(t2)})`)
  }

  console.log(`PASS: ${iterations + reverseIterations + lateIterations} three-team acceptance/undo races (final acceptance won ${finalWins}, undo won ${undoWins}) end only in a unanimous accepted trade with every acceptance kept or a pending trade whose undo matches the stored acceptance; ${sharedIterations * 2} shared-asset races never accept two trades moving the same player or leave a roster over the limit; none of ${lateIterations} acceptances sent before an undo applied after it (${lateRejections} refused by version)`)
} finally {
  const cleanup = await query(`DELETE FROM leagues WHERE id IN (${quote(league)},${quote(sharedLeague)}); DELETE FROM trades WHERE league_id IN (${quote(league)},${quote(sharedLeague)}); DELETE FROM players WHERE id IN (${[p1, p2, p3, p4, sx, sy, sz, su, sv].map(quote).join(',')}); DELETE FROM auth.users WHERE id IN (${[...users, ...sharedUsers].map(quote).join(',')});`)
  assert.equal(cleanup.code, 0, cleanup.error)
}
