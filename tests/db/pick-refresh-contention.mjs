import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { hold, must, quote, sql } from './worker-harness.mjs'

const support = readFileSync(new URL('./rules-support.sql', import.meta.url), 'utf8')
const barrierFunction = 'private.panc_pick_refresh_contention_hold'

function fixture() {
  const state = JSON.parse(must(`BEGIN;
${support}
WITH f AS MATERIALIZED(SELECT * FROM pg_temp.rules_fixture(2,9564)),
work AS (
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
  SELECT 'pick-slot-projections','pick-refresh-contention-'||f.league_id::text,f.league_id,
    jsonb_build_object('leagueId',f.league_id),'running',gen_random_uuid(),clock_timestamp()+interval '5 minutes'
  FROM f RETURNING id
)
SELECT jsonb_build_object('leagueId',f.league_id,'seasonId',f.season_id,'userIds',f.user_ids,'userId',f.user_ids[2],
  'memberId',f.member_ids[2],'recipientId',f.member_ids[1],'workId',work.id,
  'source',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id)) FROM f,work;
COMMIT;`).split('\n').at(-1))
  // A committed reader sees the fixture's complete roster/pick snapshot; the setup statement is not such a reader.
  state.membership = must(`SELECT private.pick_refresh_membership(${quote(state.leagueId)})`)
  return state
}

function installBarrier(leagueId) {
  assert.equal(must(`SELECT to_regprocedure('${barrierFunction}()') IS NULL`), 't')
  must(`CREATE FUNCTION ${barrierFunction}() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF current_setting('pancake.pick_refresh_contention',true)=NEW.league_id::text THEN
    PERFORM set_config('lock_timeout','0',true);
    PERFORM pg_advisory_xact_lock(742981001,88271);
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER panc_pick_refresh_contention_hold BEFORE INSERT ON private.pick_slot_refresh_marks
  FOR EACH ROW EXECUTE FUNCTION ${barrierFunction}();
DELETE FROM private.pick_slot_refresh_marks WHERE league_id=${quote(leagueId)};`)
}

function cleanFixture(state) {
  must(`SET CONSTRAINTS ALL IMMEDIATE;
DROP TRIGGER IF EXISTS panc_pick_refresh_contention_hold ON private.pick_slot_refresh_marks;
DROP FUNCTION IF EXISTS ${barrierFunction}();
DELETE FROM private.work_items WHERE id=${state.workId} OR payload->>'tradeId' IN
  (SELECT id::text FROM public.trades WHERE league_id=${quote(state.leagueId)});
DO $cleanup$ BEGIN IF to_regclass('private.trade_publications') IS NOT NULL THEN
  EXECUTE format('DELETE FROM private.work_items WHERE payload->>''publicationId'' IN (SELECT id::text FROM private.trade_publications WHERE league_id=%L)',${quote(state.leagueId)});
  EXECUTE format('DELETE FROM private.trade_publications WHERE league_id=%L',${quote(state.leagueId)});
END IF; END $cleanup$;
DELETE FROM private.league_version_pending WHERE league_id=${quote(state.leagueId)};
DELETE FROM public.leagues WHERE id=${quote(state.leagueId)};
DELETE FROM auth.users WHERE id IN (${state.userIds.map(quote).join(',')});`)
}

async function holdPublication(kind, state) {
  const source = state.source === null ? 'NULL' : quote(state.source)
  const membership = state.membership
  if (kind === 'atomic') assert.equal(membership, state.membership, 'fixture membership stays unchanged before publication')
  const rpc = kind === 'atomic'
    ? `SELECT public.save_pick_slot_refresh(${quote(state.leagueId)},false,'[]','[]','slot-sim-v1',now(),${source},${quote(membership)},${state.workId})`
    : `SELECT public.save_pick_slot_projections(${quote(state.leagueId)},'[]','slot-sim-v1',now())`
  // Observe the real transaction at its watermark barrier; stdout and NOTICE buffering are not readiness signals.
  return hold(`SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='30s';
SELECT set_config('request.jwt.claim.role','service_role',true);
SELECT set_config('pancake.pick_refresh_contention',${quote(state.leagueId)},true);
${rpc}`, {
    readyTimeout: 35000,
    ready: async () => {
      const rpcName = kind === 'atomic' ? 'save_pick_slot_refresh' : 'save_pick_slot_projections'
      const activity = `SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SELECT public.${rpcName}(%'
        AND state='active' AND wait_event_type='Lock' AND wait_event='advisory';`
      const deadline = Date.now() + 28000
      while (Date.now() < deadline) {
        if (must(activity) === '1') return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const activityState = sql(`SELECT state,wait_event_type,wait_event,left(query,500) FROM pg_stat_activity
        WHERE datname=current_database() AND query LIKE '%${rpcName}%' ORDER BY query_start;`)
      throw new Error(`The real publication did not reach its watermark barrier: ${activityState.out || activityState.err}; observations:${observations}`)
    }
  })
}

async function runKind(kind) {
  const state = fixture()
  const started = performance.now()
  const phases = []
  const mark = label => phases.push(`${label}=${Math.round(performance.now() - started)}ms`)
  let releaseGate, releasePublication
  try {
    installBarrier(state.leagueId)
    releaseGate = await hold('SELECT pg_advisory_xact_lock(742981001,88271)')
    mark('gate-held')
    releasePublication = await holdPublication(kind, state)
    mark('publication-held')
    // These are the production FAAB trade calls, not simulated row locks. Both must finish while publication is open.
    const tradeId = must(`SET statement_timeout='3s';
SELECT public.submit_trade_offer_atomic(${quote(state.userId)},gen_random_uuid(),${quote(state.memberId)},'propose',
  jsonb_build_object('leagueId',${quote(state.leagueId)},'leagueSeasonId',${quote(state.seasonId)},
    'recipientMemberId',${quote(state.recipientId)},'offerFaabAmount',1,'requestFaabAmount',2));`).split('\n').at(-1)
    mark('proposed')
    const acceptance = JSON.parse(must(`SET statement_timeout='3s'; SELECT public.accept_trade_atomic(${quote(tradeId)},${quote(state.recipientId)});`))
    mark('accepted')
    assert.equal(acceptance.expired, false)
    assert.equal(acceptance.allAccepted, true)
    assert.equal(must(`SELECT status FROM public.trades WHERE id=${quote(tradeId)}`), 'accepted')
    return { kind, ok: true, detail: 'FAAB proposal and acceptance completed while the actual publication held its transaction open.' }
  } catch (error) {
    mark('trade-failed')
    return { kind, ok: false, detail: error.message, phases }
  } finally {
    // Releasing only the fixture gate lets the actual publication finish and roll back without ending either trade.
    let releaseError
    for (const [name, release] of [['gate', releaseGate], ['publication', releasePublication]]) {
      try { await release?.(); mark(`${name}-released`) } catch (error) { releaseError ??= error; mark(`${name}-failed`) }
    }
    try { cleanFixture(state) } catch (error) { releaseError ??= error }
    if (releaseError) throw new Error(`Release or cleanup failed: ${releaseError.message}; ${phases.join(',')}`)
  }
}

export async function runPickRefreshTradeContention() {
  const results = []
  for (const kind of ['atomic', 'legacy']) results.push(await runKind(kind))
  const failures = results.filter(result => !result.ok)
  if (failures.length) throw new AggregateError(failures.map(result => new Error(`${result.kind}: ${result.detail}`)), 'A FAAB trade conflicted with pick publication.')
  return results
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await runPickRefreshTradeContention()))
}
