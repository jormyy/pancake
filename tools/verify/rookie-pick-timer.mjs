#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { requireLocal } from './run.mjs'

const OFFICIAL_LEAGUE_ID = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  step: { type: 'string', default: 'all' },
  label: { type: 'string', default: 'run' },
} })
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
const statePath = path.join(dir, `rookie-pick-timer-${values.label}.json`)
const q = value => `'${String(value).replaceAll("'", "''")}'`
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8' }).trim()
const json = statement => JSON.parse(sql(statement).split('\n').at(-1))
const log = []
const record = (event, data) => { const row = { at: new Date().toISOString(), event, ...data }; log.push(row); console.log(JSON.stringify(row)) }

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
async function api(index, route, body) {
  const response = await fetch(`${env.E2E_API_BASE_URL}${route}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await session(index)}`, apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json', 'x-request-id': randomUUID() },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = text }
  return { status: response.status, body: parsed }
}
async function edge(name, body = {}) {
  const response = await fetch(`${env.E2E_SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-function-token': token, 'x-request-id': `verify-rookie-pick-timer-${randomUUID()}` },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = text.slice(0, 500) }
  return { status: response.status, body: parsed }
}

function draftState(draftId) {
  return json(`SELECT json_build_object(
    'draftId', d.id, 'leagueId', d.league_id, 'leagueName', l.name, 'leagueStatus', l.status, 'status', d.status, 'isMock', d.is_mock,
    'pickTimerSeconds', d.pick_timer_seconds, 'timerExpiryBehavior', d.timer_expiry_behavior,
    'next', (SELECT json_build_object('overall', p.overall_pick, 'memberId', p.member_id, 'team', m.team_name, 'timerExpiresAt', p.timer_expires_at)
      FROM snake_draft_picks p JOIN league_members m ON m.id = p.member_id
      WHERE p.draft_id = d.id AND p.player_id IS NULL AND p.skipped_at IS NULL ORDER BY p.overall_pick LIMIT 1),
    'board', (SELECT coalesce(json_agg(json_build_object('overall', p.overall_pick, 'memberId', p.member_id, 'playerId', p.player_id,
      'skippedAt', p.skipped_at, 'timerExpiresAt', p.timer_expires_at) ORDER BY p.overall_pick), '[]') FROM snake_draft_picks p WHERE p.draft_id = d.id),
    'rosters', (SELECT coalesce(json_object_agg(m.team_name, (SELECT coalesce(json_agg(r.player_id ORDER BY r.player_id), '[]')
      FROM roster_players r WHERE r.member_id = m.id AND r.league_id = d.league_id)), '{}') FROM league_members m WHERE m.league_id = d.league_id),
    'history', (SELECT coalesce(json_agg(json_build_object('action', a.action, 'reason', a.metadata->>'reason') ORDER BY a.created_at, a.id), '[]')
      FROM draft_audit_logs a WHERE a.draft_id = d.id),
    'transactions', (SELECT count(*) FROM roster_transactions t WHERE t.league_id = d.league_id))
    FROM drafts d JOIN leagues l ON l.id = d.league_id WHERE d.id = ${q(draftId)}`)
}
const unchangedKeys = state => JSON.stringify({ status: state.status, next: state.next, board: state.board, rosters: state.rosters, history: state.history, transactions: state.transactions })

function seedLeague(id, name) {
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
  SELECT league, ${q(name)}, ${q(`pick-timer-${values.label}-`)} || left(league::text, 8) || '-' || floor(extract(epoch FROM clock_timestamp()))::text,
    ${q(credentials.users[0].id)}::uuid, 'offseason', 10, 0, 2, 'linear', 2 FROM ids;
INSERT INTO league_members(id,league_id,user_id,role,team_name,joined_at)
  SELECT alpha, league, ${q(credentials.users[0].id)}::uuid, 'commissioner'::league_member_role, 'Alpha', now() - interval '2 minutes' FROM ids
  UNION ALL SELECT beta, league, ${q(credentials.users[1].id)}::uuid, 'manager'::league_member_role, 'Beta', now() - interval '1 minute' FROM ids;
INSERT INTO league_seasons(id,league_id,season_year,is_current) SELECT season, league, 2028, true FROM ids;
INSERT INTO draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
  SELECT ids.league, 2027, r, m, m FROM ids, generate_series(1,2) r, unnest(ARRAY[ids.alpha, ids.beta]) m;
SELECT json_build_object('leagueId', league, 'name', ${q(name)}, 'seasonId', season, 'alpha', alpha, 'beta', beta)::text FROM ids;
COMMIT;`)
}

async function rpc(index, name, args) {
  const response = await fetch(`${env.E2E_SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await session(index)}`, apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json', 'x-request-id': randomUUID() },
    body: JSON.stringify(args),
  })
  const text = await response.text()
  let parsed = null
  try { parsed = JSON.parse(text) } catch { parsed = text }
  return { status: response.status, body: parsed }
}
const leagueTimer = leagueId => json(`SELECT json_build_object('seconds', rookie_pick_timer_seconds, 'unlimited', rookie_pick_timer_unlimited,
  'resolved', private.league_rookie_pick_timer_seconds(id)) FROM leagues WHERE id = ${q(leagueId)}`)
const secondsLeft = state => state.next?.timerExpiresAt ? (Date.parse(state.next.timerExpiresAt) - Date.now()) / 1000 : null
const snapshot = drafts => Object.fromEntries(Object.entries(drafts).map(([key, id]) => [key, draftState(id)]))
const leaguesOf = state => [state.official.leagueId, state.unlimited.leagueId, state.control.leagueId]

function seedRookies() {
  sql(`INSERT INTO players(sportsdata_id,nba_id,first_name,last_name,position,eligible_positions,nba_team,status,years_exp,nba_draft_number,draft_status,draft_year,draft_round,draft_overall_pick)
    SELECT 'pick-timer-rookie-' || n, 'PTNBA' || n, 'Timer', 'Rookie ' || n, 'SG'::nba_position, ARRAY['SG'], 'BOS', 'Active', 0, n, 'drafted', 2027, 1, n
      FROM generate_series(1, 12) n
     WHERE NOT EXISTS (SELECT 1 FROM players WHERE sportsdata_id = 'pick-timer-rookie-' || n);`)
}

async function save(leagueId, index, settings) {
  return rpc(index, 'update_league_configuration_atomic', { p_league_id: leagueId, p_settings: settings, p_slots: null })
}

async function start() {
  seedRookies()
  sql(`DELETE FROM nba_games WHERE nba_game_id = '0022800001';`)
  const official = seedLeague(OFFICIAL_LEAGUE_ID, `Renamed Club ${values.label}`)
  const unlimited = seedLeague(randomUUID(), `Unlimited Club ${values.label}`)
  const control = seedLeague(randomUUID(), 'OFFICIAL LEAGUE')
  record('seeded', { official, unlimited, control })
  const settings = {
    officialDefault: leagueTimer(official.leagueId),
    controlDefault: leagueTimer(control.leagueId),
    managerAttempt: await save(unlimited.leagueId, 1, { rookie_pick_timer_unlimited: true }),
    afterManagerAttempt: leagueTimer(unlimited.leagueId),
    commissionerSave: await save(unlimited.leagueId, 0, { rookie_pick_timer_unlimited: true }),
  }
  settings.afterCommissionerSave = leagueTimer(unlimited.leagueId)
  record('settings', settings)
  const started = {}
  for (const [key, league] of Object.entries({ official, unlimited, control })) {
    started[key] = await api(0, '/draft/start-rookie', { leagueId: league.leagueId, rounds: 2 })
    assert.equal(started[key].status, 200, `${key}: ${JSON.stringify(started[key].body)}`)
  }
  record('started', Object.fromEntries(Object.entries(started).map(([key, value]) => [key, { status: value.status, warning: value.body?.warning }])))
  const mockCreate = await api(0, '/draft/mock-room/create', { leagueId: control.leagueId, memberId: control.alpha, draftType: 'snake', roomName: `Mock ${values.label}`, rounds: 1 })
  assert.equal(mockCreate.status, 200, JSON.stringify(mockCreate.body))
  const mockId = mockCreate.body.draft.id ?? mockCreate.body.draft.draft_id
  const join = await api(1, `/draft/${mockId}/join-mock-room`, { memberId: control.beta })
  const mockStart = await api(0, `/draft/${mockId}/start-mock-room`, { memberId: control.alpha })
  record('mock-started', { join: join.status, start: mockStart.status })
  const drafts = { official: started.official.body.draft.id, unlimited: started.unlimited.body.draft.id, control: started.control.body.draft.id, mock: mockId }
  const initial = snapshot(drafts)
  const officialSecondsLeft = secondsLeft(initial.official)
  record('initial', { officialSecondsLeft, initial })
  const state = { label: values.label, startedAt: new Date().toISOString(), official, unlimited, control, settings, drafts, initial, officialSecondsLeft, log }
  await writeFile(statePath, JSON.stringify(state, null, 2) + '\n')
  return state
}

async function cross(state) {
  const deadline = Date.parse(state.startedAt) + 65_000
  if (Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, deadline - Date.now()))
  record('old-deadline-crossed', { secondsSinceStart: Math.round((Date.now() - Date.parse(state.startedAt)) / 1000) })
  const alphas = [state.official.alpha, state.unlimited.alpha, state.control.alpha]
  const results = {}
  for (const key of ['official', 'unlimited', 'control']) {
    const before = draftState(state.drafts[key])
    const stale = await api(alphas.includes(before.next.memberId) ? 0 : 1, `/draft/${state.drafts[key]}/process-expired-pick`, { memberId: before.next.memberId })
    results[key] = { status: stale.status, body: stale.body }
  }
  record('stale-client-expiry', results)
  sql(`SELECT private.enqueue_close_expired_nominations(now() - interval '2 minutes');`)
  record('stale-job-queued', { queued: json(`SELECT json_build_object('pending', count(*), 'keys', json_agg(key ORDER BY id)) FROM private.work_items WHERE kind = 'close-expired-nominations' AND completed_at IS NULL`) })
  const worker = await edge('close-expired-nominations')
  const boundary = await edge('season-boundary')
  const reports = body => Array.isArray(body?.reports) ? body.reports.filter(report => leaguesOf(state).includes(report.leagueId)) : body
  record('scheduled-worker-and-season-backstop', { worker: { status: worker.status, body: worker.body }, boundary: { status: boundary.status, reports: reports(boundary.body) } })
  state.afterOldDeadline = snapshot(state.drafts)
  record('after-old-deadline', { officialSecondsLeft: secondsLeft(state.afterOldDeadline.official), after: state.afterOldDeadline })

  sql(`UPDATE snake_draft_picks SET timer_expires_at = clock_timestamp() - interval '1 second'
        WHERE draft_id = ${q(state.drafts.official)} AND overall_pick = ${state.afterOldDeadline.official.next.overall};`)
  const twoWeekWorker = await edge('close-expired-nominations')
  state.afterTwoWeeks = draftState(state.drafts.official)
  state.officialNextSecondsLeft = secondsLeft(state.afterTwoWeeks)
  record('official-two-week-deadline-reached', { worker: { status: twoWeekWorker.status, body: twoWeekWorker.body }, nextSecondsLeft: state.officialNextSecondsLeft, after: state.afterTwoWeeks })

  sql(`DELETE FROM nba_games WHERE nba_game_id = '0022800001';
       INSERT INTO nba_games(nba_game_id, season_year, game_date, week_number, game_time, home_team, away_team, status)
       VALUES ('0022800001', 2028, (now() AT TIME ZONE 'America/New_York')::date - 1, 1, now() - interval '1 day', 'BOS', 'NYK', 'Final');`)
  const cutoff = json(`SELECT to_json(private.draft_timer_opening_night_cutoff(2028))`)
  const cutoffWorker = await edge('close-expired-nominations')
  const cutoffBoundary = await edge('season-boundary')
  sql(`DELETE FROM nba_games WHERE nba_game_id = '0022800001';`)
  state.afterBackstops = snapshot(state.drafts)
  record('opening-night-backstop', { cutoff, worker: { status: cutoffWorker.status, body: cutoffWorker.body }, boundary: { status: cutoffBoundary.status, reports: reports(cutoffBoundary.body) }, after: state.afterBackstops })
  state.log = log
  await writeFile(statePath, JSON.stringify(state, null, 2) + '\n')
  return state
}

async function confirm(state) {
  const before = draftState(state.drafts.unlimited)
  const playerId = json(`SELECT to_json(id) FROM players WHERE sportsdata_id = 'pick-timer-rookie-12'`)
  const user = before.next.memberId === state.unlimited.alpha ? 0 : 1
  const body = { memberId: before.next.memberId, playerId, destination: 'active', dropRosterPlayerIds: [], expectedOverallPick: before.next.overall }
  const [first, second] = await Promise.all([
    api(user, `/draft/${state.drafts.unlimited}/rookie-selection`, body),
    api(user, `/draft/${state.drafts.unlimited}/rookie-selection`, body),
  ])
  const after = draftState(state.drafts.unlimited)
  record('manual-confirmation', { responses: [first.status, second.status], bodies: [first.body?.error ?? null, second.body?.error ?? null], before: before.next, after: after.next })
  state.confirmation = { before, after, responses: [first, second] }
  state.log = log
  await writeFile(statePath, JSON.stringify(state, null, 2) + '\n')
  return state
}

function verdicts(state) {
  const checks = []
  const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail })
  const { initial, afterOldDeadline: old, afterTwoWeeks: twoWeeks, afterBackstops: after, settings } = state
  const picked = draft => draft.board.filter(pick => pick.playerId !== null).length
  check('Renamed Official League resolves two weeks by id', settings.officialDefault.resolved === 1209600 && settings.officialDefault.seconds === null, settings.officialDefault)
  check('Official omitted timer stored two weeks', initial.official.pickTimerSeconds === 1209600, initial.official.pickTimerSeconds)
  check('Official first deadline is about two weeks away', state.officialSecondsLeft > 1209600 - 120 && state.officialSecondsLeft <= 1209600, state.officialSecondsLeft)
  check('Official unchanged after the old one-minute deadline, stale expiry, queued job, worker and season backstop',
    unchangedKeys(initial.official) === unchangedKeys(old.official), { before: initial.official.next, after: old.official.next })
  check('Official two-week deadline follows its timeout behavior once', picked(twoWeeks) === 1 && twoWeeks.history.some(row => /auto/.test(row.action)), twoWeeks.history)
  check('Next Official manager gets a full new two-week clock', state.officialNextSecondsLeft > 1209600 - 120 && twoWeeks.next.overall === initial.official.next.overall + 1, { seconds: state.officialNextSecondsLeft, next: twoWeeks.next })
  check('Other leagues resolve one minute', settings.controlDefault.resolved === 60, settings.controlDefault)
  check('A manager cannot change the pick timer', settings.managerAttempt.status >= 400 && settings.afterManagerAttempt.unlimited === false, { status: settings.managerAttempt.status, after: settings.afterManagerAttempt })
  check('The commissioner saves Unlimited', settings.commissionerSave.status < 300 && settings.afterCommissionerSave.unlimited === true && settings.afterCommissionerSave.resolved === null, settings.afterCommissionerSave)
  check('Saved Unlimited is used when the timer is omitted', initial.unlimited.pickTimerSeconds === null && initial.unlimited.next.timerExpiresAt === null, initial.unlimited.pickTimerSeconds)
  check('Unlimited owner, roster, history and turn unchanged after the old deadline, stale expiry, queued job, worker, season and opening-night backstops',
    unchangedKeys(initial.unlimited) === unchangedKeys(old.unlimited) && unchangedKeys(initial.unlimited) === unchangedKeys(after.unlimited), { before: initial.unlimited.next, after: after.unlimited.next, history: after.unlimited.history })
  check('Control league named OFFICIAL LEAGUE keeps one minute and auto-picks', initial.control.pickTimerSeconds === 60 && picked(old.control) > 0, { seconds: initial.control.pickTimerSeconds, history: old.control.history })
  check('Mock room keeps one minute and auto-picks', initial.mock.pickTimerSeconds === 60 && picked(old.mock) > 0, { seconds: initial.mock.pickTimerSeconds, board: old.mock.board })
  if (state.confirmation) {
    const { before, after: confirmed, responses } = state.confirmation
    check('Unlimited state unchanged across the restart before confirmation', unchangedKeys(before) === unchangedKeys(after.unlimited), { before: after.unlimited.next, now: before.next })
    check('Manual confirmation stored exactly one pick', picked(confirmed) - picked(before) === 1, responses.map(r => r.status))
    check('Turn advanced exactly once to the next manager', confirmed.next?.overall === before.next.overall + 1 && confirmed.next?.memberId !== before.next.memberId, { before: before.next, after: confirmed.next })
    check('Next Unlimited turn has no countdown', confirmed.next?.timerExpiresAt === null, confirmed.next?.timerExpiresAt)
  }
  return checks
}

let state = values.step === 'all' || values.step === 'start' ? await start() : JSON.parse(await readFile(statePath, 'utf8'))
log.push(...(state.log ?? []).filter(row => !log.includes(row)))
if (values.step === 'all' || values.step === 'cross') state = await cross(state)
if (values.step === 'all' || values.step === 'confirm') state = await confirm(state)
if (values.step !== 'start') {
  const checks = verdicts(state)
  const receipt = { label: state.label, checks, passed: checks.every(row => row.pass) }
  await writeFile(path.join(dir, `rookie-pick-timer-${values.label}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n')
  for (const row of checks) console.log(`${row.pass ? 'PASS' : 'FAIL'} ${row.name}`)
  if (!receipt.passed) process.exitCode = 1
}
