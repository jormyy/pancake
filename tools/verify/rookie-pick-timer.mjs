#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { requireLocal } from './run.mjs'

const OFFICIAL_LEAGUE_ID = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'
const TWO_WEEKS = 1209600
const SEASON = 2027
const CLASS = 2026
const { positionals, values } = parseArgs({ allowPositionals: true, options: { label: { type: 'string', default: 'run' } } })
const dir = path.resolve(positionals[0] ?? '')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
requireLocal(env.E2E_SUPABASE_URL)
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_DB_URL).hostname))
const credentials = JSON.parse(await readFile(path.join(run.work, 'tests/e2e-state.json'), 'utf8'))
const token = (await readFile(path.join(dir, 'functions.env'), 'utf8')).split('\n')
  .find(line => line.startsWith('PANCAKE_EDGE_INTERNAL_TOKEN='))?.slice('PANCAKE_EDGE_INTERNAL_TOKEN='.length)
assert.ok(token, 'functions.env must contain the generated internal token')
const git = args => execFileSync('git', ['-C', run.repo, ...args], { encoding: 'utf8' }).trim()
const source = { head: git(['rev-parse', 'HEAD']), stackRevision: run.sha, uncommitted: git(['status', '--porcelain']).split('\n').filter(Boolean) }
const q = value => `'${String(value).replaceAll("'", "''")}'`
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8' }).trim()
const json = statement => JSON.parse(sql(statement).split('\n').at(-1))
const dbNow = () => json(`SELECT to_json(clock_timestamp())`)
const log = []
const checks = []
const record = (event, data) => { const row = { at: new Date().toISOString(), event, ...data }; log.push(row); console.log(JSON.stringify(row)) }
const check = (name, pass, detail) => { checks.push({ name, pass: Boolean(pass), detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`) }

const sessions = new Map()
async function session(index) {
  if (sessions.has(index)) return sessions.get(index)
  const response = await fetch(`${env.E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email: credentials.users[index].email, password: credentials.password }),
  })
  const body = await response.json()
  assert.ok(body.access_token, `Sign-in failed for seeded user ${index}`)
  sessions.set(index, body.access_token)
  return body.access_token
}
async function post(url, headers, body) {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': randomUUID(), ...headers }, body: JSON.stringify(body) })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = text.slice(0, 500) }
  return { status: response.status, body: parsed }
}
const userHeaders = async index => ({ authorization: `Bearer ${await session(index)}`, apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY })
const api = async (index, route, body) => post(`${env.E2E_API_BASE_URL}${route}`, await userHeaders(index), body)
const rpc = async (index, name, args) => post(`${env.E2E_SUPABASE_URL}/rest/v1/rpc/${name}`, await userHeaders(index), args)
const edge = (name, body = {}) => post(`${env.E2E_SUPABASE_URL}/functions/v1/${name}`, { 'x-internal-function-token': token }, body)
const saveTimer = (leagueId, index, settings) => rpc(index, 'update_league_configuration_atomic', { p_league_id: leagueId, p_settings: settings, p_slots: null })
async function boundary(leagueId) {
  const response = await edge('season-boundary', { leagueId })
  return { status: response.status, report: response.body?.leagues?.find(row => row.leagueId === leagueId) ?? response.body }
}

function seedLeague(id, name, status = 'offseason') {
  return json(`
BEGIN;
SET LOCAL session_replication_role = replica;
DO $purge$ DECLARE v_table record; BEGIN
  FOR v_table IN SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.column_name = 'league_id' AND c.table_schema IN ('public','private') AND t.table_type = 'BASE TABLE'
  LOOP EXECUTE format('DELETE FROM %I.%I WHERE league_id = $1', v_table.table_schema, v_table.table_name) USING ${q(id)}::uuid; END LOOP;
  DELETE FROM leagues WHERE id = ${q(id)}::uuid;
END $purge$;
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE ids ON COMMIT DROP AS SELECT ${q(id)}::uuid AS league, gen_random_uuid() AS alpha, gen_random_uuid() AS beta, gen_random_uuid() AS season;
INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,ir_slots,taxi_slots,rookie_draft_order,team_limit)
  SELECT league, ${q(name)}, 'pick-timer-' || left(league::text, 8) || '-' || floor(extract(epoch FROM clock_timestamp()) * 1000)::text,
    ${q(credentials.users[0].id)}::uuid, ${q(status)}::league_status, 10, 0, 2, 'linear', 2 FROM ids;
INSERT INTO league_members(id,league_id,user_id,role,team_name,joined_at)
  SELECT alpha, league, ${q(credentials.users[0].id)}::uuid, 'commissioner'::league_member_role, 'Alpha', now() - interval '2 minutes' FROM ids
  UNION ALL SELECT beta, league, ${q(credentials.users[1].id)}::uuid, 'manager'::league_member_role, 'Beta', now() - interval '1 minute' FROM ids;
INSERT INTO league_seasons(id,league_id,season_year,is_current) SELECT season, league, ${SEASON}, true FROM ids;
INSERT INTO draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
  SELECT ids.league, ${CLASS}, r, m, m FROM ids, generate_series(1,3) r, unnest(ARRAY[ids.alpha, ids.beta]) m;
SELECT json_build_object('leagueId', league, 'name', ${q(name)}, 'seasonId', season, 'alpha', alpha, 'beta', beta)::text FROM ids;
COMMIT;`)
}
function seedRookies() {
  sql(`INSERT INTO players(sportsdata_id,nba_id,first_name,last_name,position,eligible_positions,nba_team,status,years_exp,nba_draft_number,draft_status,draft_year,draft_round,draft_overall_pick)
    SELECT 'pick-timer-class-${CLASS}-' || n, 'PTC${CLASS}NBA' || n, 'Timer', 'Rookie ' || n, 'SG'::nba_position, ARRAY['SG'], 'BOS', 'Active', 0, 100 + n, 'drafted', ${CLASS}, 3, 100 + n
      FROM generate_series(1, 12) n
     WHERE NOT EXISTS (SELECT 1 FROM players WHERE sportsdata_id = 'pick-timer-class-${CLASS}-' || n);`)
}
const latestDraft = leagueId => json(`SELECT coalesce((SELECT to_json(id) FROM drafts WHERE league_id = ${q(leagueId)} AND NOT is_mock AND draft_type = 'snake' ORDER BY created_at DESC LIMIT 1), 'null')`)
function draftState(draftId) {
  return json(`SELECT json_build_object(
    'draftId', d.id, 'leagueStatus', l.status, 'status', d.status, 'isMock', d.is_mock, 'draftType', d.draft_type,
    'pickTimerSeconds', d.pick_timer_seconds, 'timerExpiryBehavior', d.timer_expiry_behavior, 'openingNightCompletion', d.opening_night_completion,
    'startedAt', d.started_at, 'completedAt', d.completed_at,
    'next', (SELECT json_build_object('overall', p.overall_pick, 'memberId', p.member_id, 'team', m.team_name, 'timerExpiresAt', p.timer_expires_at)
      FROM snake_draft_picks p JOIN league_members m ON m.id = p.member_id
      WHERE p.draft_id = d.id AND p.player_id IS NULL AND p.skipped_at IS NULL ORDER BY p.overall_pick LIMIT 1),
    'board', (SELECT coalesce(json_agg(json_build_object('overall', p.overall_pick, 'memberId', p.member_id, 'playerId', p.player_id,
      'skippedAt', p.skipped_at, 'timerExpiresAt', p.timer_expires_at) ORDER BY p.overall_pick), '[]') FROM snake_draft_picks p WHERE p.draft_id = d.id),
    'assets', (SELECT coalesce(json_agg(json_build_object('round', a.round, 'owner', a.current_owner_id, 'used', a.is_used) ORDER BY a.round, a.original_owner_id), '[]')
      FROM draft_picks a WHERE a.league_id = d.league_id),
    'rosters', (SELECT coalesce(json_object_agg(m.team_name, (SELECT coalesce(json_agg(r.player_id ORDER BY r.player_id), '[]')
      FROM roster_players r WHERE r.member_id = m.id AND r.league_id = d.league_id)), '{}') FROM league_members m WHERE m.league_id = d.league_id),
    'history', (SELECT coalesce(json_agg(json_build_object('action', a.action, 'reason', a.metadata->>'reason') ORDER BY a.created_at, a.id), '[]')
      FROM draft_audit_logs a WHERE a.draft_id = d.id))
    FROM drafts d JOIN leagues l ON l.id = d.league_id WHERE d.id = ${q(draftId)}`)
}
const frozen = state => JSON.stringify({ status: state.status, next: state.next, board: state.board, rosters: state.rosters, history: state.history, assets: state.assets })
const made = state => state.board.filter(pick => pick.playerId !== null).length
const between = (value, low, high) => Date.parse(value) >= Date.parse(low) && Date.parse(value) <= Date.parse(high)
const plus = (at, seconds) => new Date(Date.parse(at) + seconds * 1000).toISOString()
const sleepUntil = async at => { const wait = Date.parse(at) - Date.now(); if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait)) }

async function crossOldDeadline(league, draftId, startedAt) {
  await sleepUntil(plus(startedAt, 65))
  const before = draftState(draftId)
  const stale = await api(before.next.memberId === league.alpha ? 0 : 1, `/draft/${draftId}/process-expired-pick`, { memberId: before.next.memberId })
  sql(`SELECT private.enqueue_close_expired_nominations(now() - interval '2 minutes');`)
  const worker = await edge('close-expired-nominations')
  const again = await boundary(league.leagueId)
  const opening = json(`SELECT coalesce(json_agg(to_jsonb(r)), '[]') FROM private.draft_timer_complete_opening_night(500) r WHERE r.draft_id = ${q(draftId)}`)
  const after = draftState(draftId)
  return { stale: { status: stale.status, body: stale.body }, worker: worker.status, boundary: again, opening, before, after }
}

async function automaticDefault() {
  const league = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const window = { from: dbNow() }
  const started = await boundary(league.leagueId)
  window.to = dbNow()
  const draftId = latestDraft(league.leagueId)
  const created = draftId ? draftState(draftId) : null
  record('automatic-default', { started, window, created })
  check('Automatic season entry point starts the renamed Official League draft', started.status === 200 && started.report?.actions?.includes('rookie-draft-started') && created, started)
  if (!created) return
  check('Automatic Official draft stores the untouched two-week default', created.pickTimerSeconds === TWO_WEEKS && created.timerExpiryBehavior === 'auto_pick', created.pickTimerSeconds)
  check('Automatic Official draft is not finished by the opening-night backstop', created.status === 'in_progress' && created.openingNightCompletion === false && started.report.actions.includes('rookie-draft-clock-running'), started.report.actions)
  check('First deadline is exactly two weeks after the clock starts', between(created.next.timerExpiresAt, plus(window.from, TWO_WEEKS), plus(window.to, TWO_WEEKS)), { deadline: created.next.timerExpiresAt, window })
  check('Every automatic Official pick is untouched with one deadline', made(created) === 0 && created.board.every(pick => pick.skippedAt === null) && created.board.filter(pick => pick.timerExpiresAt).length === 1, created.board)
  const crossed = await crossOldDeadline(league, draftId, window.to)
  record('automatic-default-crossed', crossed)
  check('Old one-minute deadline, stale expiry, queued job, worker, boundary and opening night leave the two-week draft unchanged', frozen(created) === frozen(crossed.after) && crossed.opening.length === 0, { stale: crossed.stale, after: crossed.after.next })
}

async function exactDeadlineAndSkip() {
  const league = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const window = { from: dbNow() }
  const started = await api(0, '/draft/start-rookie', { leagueId: league.leagueId, rounds: 2, timerExpiryBehavior: 'skip_pick' })
  window.to = dbNow()
  const draftId = started.body?.draft?.id
  const created = draftState(draftId)
  check('Manual Official start with the timer omitted stores two weeks and skip', started.status === 200 && created.pickTimerSeconds === TWO_WEEKS && created.timerExpiryBehavior === 'skip_pick', { status: started.status, seconds: created.pickTimerSeconds })
  check('Manual Official first deadline is exactly two weeks after the clock starts', between(created.next.timerExpiresAt, plus(window.from, TWO_WEEKS), plus(window.to, TWO_WEEKS)), { deadline: created.next.timerExpiresAt, window })
  sql(`UPDATE snake_draft_picks SET timer_expires_at = clock_timestamp() - interval '1 second' WHERE draft_id = ${q(draftId)} AND overall_pick = 1;`)
  const workerWindow = { from: dbNow() }
  const worker = await edge('close-expired-nominations')
  workerWindow.to = dbNow()
  const after = draftState(draftId)
  const first = after.board[0]
  record('two-week-skip', { worker: worker.status, workerWindow, after })
  check('At the two-week deadline the skip behavior skips the pick without a player', first.playerId === null && first.skippedAt !== null && after.history.some(row => /skip/.test(row.action)), { first, history: after.history })
  check('After the skip the next manager gets a full new two-week clock', after.next.overall === 2 && between(after.next.timerExpiresAt, plus(workerWindow.from, TWO_WEEKS), plus(workerWindow.to, TWO_WEEKS)), after.next)
  check('The skip advanced exactly one turn', after.board.filter(pick => pick.skippedAt).length === 1 && made(after) === 0, after.board)
}

async function automaticSavedShorter() {
  const league = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const saved = await saveTimer(league.leagueId, 0, { rookie_pick_timer_seconds: 300 })
  const window = { from: dbNow() }
  const started = await boundary(league.leagueId)
  window.to = dbNow()
  const created = draftState(latestDraft(league.leagueId))
  record('automatic-saved-shorter', { saved: saved.status, started, created })
  check('Commissioner saves a shorter Official pick timer', saved.status < 300, saved)
  check('Automatic start uses the saved shorter timer', created.pickTimerSeconds === 300 && created.status === 'in_progress', created.pickTimerSeconds)
  check('Saved shorter first deadline is exactly five minutes after the clock starts', between(created.next.timerExpiresAt, plus(window.from, 300), plus(window.to, 300)), created.next)
  check('Saved shorter automatic draft has untouched picks', made(created) === 0 && created.board.every(pick => pick.skippedAt === null), created.board)
}

async function automaticUnlimited() {
  const league = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const manager = await saveTimer(league.leagueId, 1, { rookie_pick_timer_unlimited: true })
  const afterManager = json(`SELECT to_json(rookie_pick_timer_unlimited) FROM leagues WHERE id = ${q(league.leagueId)}`)
  const saved = await saveTimer(league.leagueId, 0, { rookie_pick_timer_unlimited: true })
  const startedAt = dbNow()
  const started = await boundary(league.leagueId)
  const draftId = latestDraft(league.leagueId)
  const created = draftState(draftId)
  record('automatic-unlimited', { manager, saved: saved.status, started, created })
  check('A manager cannot change the Official pick timer', manager.status >= 400 && afterManager !== true, { manager, afterManager })
  check('Automatic start uses saved Unlimited with no deadline', created.pickTimerSeconds === null && created.board.every(pick => pick.timerExpiresAt === null) && started.report?.actions?.includes('rookie-draft-unlimited-waiting'), started.report)
  check('Unlimited automatic draft has untouched picks', made(created) === 0 && created.status === 'in_progress', created.board)
  const crossed = await crossOldDeadline(league, draftId, startedAt)
  record('automatic-unlimited-crossed', crossed)
  check('Unlimited owner, roster, history and turn are unchanged after every expiry path', frozen(created) === frozen(crossed.after) && crossed.opening.length === 0, { stale: crossed.stale, boundary: crossed.boundary })
  const before = crossed.after
  const playerId = json(`SELECT to_json(id) FROM players WHERE sportsdata_id = 'pick-timer-class-${CLASS}-12'`)
  const body = { memberId: before.next.memberId, playerId, destination: 'active', dropRosterPlayerIds: [], expectedOverallPick: before.next.overall }
  const user = before.next.memberId === league.alpha ? 0 : 1
  const responses = await Promise.all([api(user, `/draft/${draftId}/rookie-selection`, body), api(user, `/draft/${draftId}/rookie-selection`, body)])
  const after = draftState(draftId)
  record('unlimited-confirmation', { responses: responses.map(row => ({ status: row.status, error: row.body?.error ?? null })), after: after.next })
  check('Manual Unlimited confirmation stores exactly one pick', made(after) === 1 && responses.filter(row => row.status === 200).length === 1, responses.map(row => row.status))
  check('Manual Unlimited confirmation advances exactly one turn with no countdown', after.next?.overall === before.next.overall + 1 && after.next?.timerExpiresAt === null, after.next)
}

async function protectedExistingDraft() {
  const league = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  sql(`
BEGIN;
CREATE TEMP TABLE h ON COMMIT DROP AS SELECT gen_random_uuid() AS season, gen_random_uuid() AS draft;
INSERT INTO league_seasons(id,league_id,season_year,is_current) SELECT season, ${q(league.leagueId)}, ${SEASON - 1}, false FROM h;
SET LOCAL session_replication_role = replica;
INSERT INTO drafts(id,league_id,league_season_id,draft_type,status,is_mock,pick_timer_seconds,rounds,started_at,completed_at)
  SELECT draft, ${q(league.leagueId)}, season, 'snake', 'completed', false, 60, 1, now() - interval '1 year', now() - interval '1 year' + interval '5 minutes' FROM h;
INSERT INTO snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,player_id,picked_at)
  SELECT draft, n, 1, n, CASE n WHEN 1 THEN ${q(league.alpha)}::uuid ELSE ${q(league.beta)}::uuid END,
    (SELECT id FROM players WHERE sportsdata_id = 'pick-timer-class-${CLASS}-' || (10 + n)), now() - interval '1 year' FROM h, generate_series(1,2) n;
INSERT INTO draft_audit_logs(draft_id,league_id,action,metadata) SELECT draft, ${q(league.leagueId)}, 'auto_pick', '{"reason":"history"}' FROM h;
COMMIT;`)
  const historyId = json(`SELECT to_json(id) FROM drafts WHERE league_id = ${q(league.leagueId)} AND status = 'completed'`)
  const existingStart = await api(0, '/draft/start-rookie', { leagueId: league.leagueId, rounds: 1, timerSeconds: 60 })
  const existingId = existingStart.body?.draft?.id
  sql(`UPDATE drafts SET opening_night_completion = true WHERE id = ${q(existingId)};`)
  const history = draftState(historyId)
  const existing = draftState(existingId)
  const saved = await saveTimer(league.leagueId, 0, { rookie_pick_timer_seconds: 300 })
  const afterSave = draftState(existingId)
  check('Saving the Official pick timer leaves an existing draft and its deadline unchanged', saved.status < 300 && afterSave.pickTimerSeconds === 60 && JSON.stringify(afterSave.next) === JSON.stringify(existing.next), { saved: saved.status, next: afterSave.next })
  const ran = await boundary(league.leagueId)
  const after = draftState(existingId)
  const historyAfter = draftState(historyId)
  record('protected-existing', { ran, existing: existing.next, after: { status: after.status, history: after.history } })
  check('An existing timed Official draft keeps its one-minute timer and the prior opening-night finish', after.pickTimerSeconds === 60 && after.status === 'completed' && ran.report?.actions?.includes('rookie-draft-auto-completed'), ran.report)
  const kept = state => JSON.stringify({ status: state.status, seconds: state.pickTimerSeconds, completedAt: state.completedAt, board: state.board, history: state.history })
  check('Official history is unchanged', kept(history) === kept(historyAfter), historyAfter.board)
}

async function lookalikeLeague() {
  const reject = async settings => saveTimer((seedLeague(randomUUID(), 'OFFICIAL LEAGUE')).leagueId, 0, settings)
  const unlimited = await reject({ rookie_pick_timer_unlimited: true })
  const shorter = await reject({ rookie_pick_timer_seconds: 300 })
  record('lookalike-settings', { unlimited, shorter })
  check('A league named OFFICIAL LEAGUE cannot save Unlimited or a pick timer', [unlimited, shorter].every(row => row.status === 400 && /only available in the Official League/.test(JSON.stringify(row.body))), { unlimited, shorter })
  const custom = seedLeague(randomUUID(), 'OFFICIAL LEAGUE')
  const tooLong = await api(0, '/draft/start-rookie', { leagueId: custom.leagueId, rounds: 1, timerSeconds: 604801 })
  const twoWeeks = await api(0, '/draft/start-rookie', { leagueId: custom.leagueId, rounds: 1, timerSeconds: TWO_WEEKS })
  const window = { from: dbNow() }
  const started = await api(0, '/draft/start-rookie', { leagueId: custom.leagueId, rounds: 1, timerSeconds: 300 })
  window.to = dbNow()
  const draft = draftState(started.body?.draft?.id)
  record('lookalike-custom', { tooLong, twoWeeks, started: started.status, draft })
  check('OFFICIAL LEAGUE keeps the seven-day limit', tooLong.status === 400 && twoWeeks.status === 400, { tooLong, twoWeeks })
  check('OFFICIAL LEAGUE keeps its per-start custom timer and opening-night finish', draft.pickTimerSeconds === 300 && draft.openingNightCompletion === true && between(draft.next.timerExpiresAt, plus(window.from, 300), plus(window.to, 300)), draft.next)
  const auto = seedLeague(randomUUID(), 'OFFICIAL LEAGUE')
  const ran = await boundary(auto.leagueId)
  const autoDraft = draftState(latestDraft(auto.leagueId))
  record('lookalike-automatic', { ran, autoDraft: { seconds: autoDraft.pickTimerSeconds, status: autoDraft.status, history: autoDraft.history } })
  check('OFFICIAL LEAGUE automatic start keeps the old one-minute draft and immediate opening-night finish', autoDraft.pickTimerSeconds === 60 && autoDraft.status === 'completed' && ran.report?.actions?.includes('rookie-draft-auto-completed'), ran.report)
}

async function mocksAndAuctions() {
  const official = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const tooLong = await api(0, '/draft/mock-room/create', { leagueId: official.leagueId, memberId: official.alpha, draftType: 'snake', roomName: `Long ${values.label}`, rounds: 1, timerSeconds: TWO_WEEKS })
  const created = await api(0, '/draft/mock-room/create', { leagueId: official.leagueId, memberId: official.alpha, draftType: 'snake', roomName: `Mock ${values.label}`, rounds: 1 })
  const mockId = created.body?.draft?.id ?? created.body?.draft?.draft_id
  await api(1, `/draft/${mockId}/join-mock-room`, { memberId: official.beta })
  const startedMock = await api(0, `/draft/${mockId}/start-mock-room`, { memberId: official.alpha })
  const mock = draftState(mockId)
  record('official-mock', { tooLong: tooLong.status, created: created.status, started: startedMock.status, mock: { seconds: mock.pickTimerSeconds, onc: mock.openingNightCompletion, next: mock.next } })
  check('Official League mock rejects two weeks and keeps one minute', tooLong.status === 400 && mock.pickTimerSeconds === 60 && mock.openingNightCompletion === true && mock.next?.timerExpiresAt, { tooLong: tooLong.status, seconds: mock.pickTimerSeconds })
  const setup = seedLeague(randomUUID(), `Auction Club ${values.label}`, 'setup')
  const auction = await api(0, '/draft/start', { leagueId: setup.leagueId })
  const auctionRow = json(`SELECT coalesce((SELECT json_build_object('type', draft_type, 'seconds', pick_timer_seconds, 'onc', opening_night_completion, 'status', status) FROM drafts WHERE league_id = ${q(setup.leagueId)} ORDER BY created_at DESC LIMIT 1), 'null')`)
  const officialAuction = await api(0, '/draft/start', { leagueId: official.leagueId, timerSeconds: 3601 })
  record('auction', { auction: { status: auction.status, error: auction.body?.error ?? null }, auctionRow, officialAuction: officialAuction.status })
  check('Auction start keeps its default timer and range', auction.status === 200 && auctionRow?.type === 'auction' && auctionRow.seconds === 30 && officialAuction.status === 400, { auction: auction.status, auctionRow, officialAuction: officialAuction.status })
}

seedRookies()
record('source', source)
await automaticDefault()
await exactDeadlineAndSkip()
await automaticSavedShorter()
await automaticUnlimited()
await protectedExistingDraft()
await lookalikeLeague()
await mocksAndAuctions()
const receipt = { label: values.label, source, exactHead: source.head === source.stackRevision && source.uncommitted.length === 0, checks, passed: checks.every(row => row.pass), log }
await writeFile(path.join(dir, `rookie-pick-timer-${values.label}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n')
console.log(`${receipt.passed ? 'ALL PASSED' : 'FAILED'} ${checks.filter(row => row.pass).length}/${checks.length} head ${source.head.slice(0, 8)} stack ${source.stackRevision.slice(0, 8)} uncommitted ${source.uncommitted.length}`)
if (!receipt.passed) process.exitCode = 1
