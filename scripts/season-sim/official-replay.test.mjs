import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { productionJobs } from './cron.mjs'
import { catalogIdentity } from './official-outcomes.mjs'
import { officialReplay, officialReplayStart } from './official-replay.mjs'

const bounds = { firstStart: '2024-10-22', firstEnd: '2025-04-13' }

test('official starts accept week boundaries and midweek dates only with late-season authorization', async () => {
  assert.equal(officialReplayStart({}, bounds), bounds.firstStart)
  for (const start of ['2025-02-10', '2025-02-12', bounds.firstStart, bounds.firstEnd]) {
    assert.equal(officialReplayStart({ 'late-season': true, start }, bounds), start)
    assert.throws(() => officialReplayStart({ start }, bounds), /--late-season or a saved checkpoint/)
    assert.throws(() => officialReplayStart({ 'late-season': 'true', start }, bounds), /--late-season or a saved checkpoint/)
  }
  await assert.rejects(officialReplay({ start: '2025-02-10' }, {}), /--late-season or a saved checkpoint/)
})

test('official starts reject invalid dates and preserve saved continuation dates', () => {
  for (const start of ['2025-02-30', '2025-01-32', '2024-10-21', '2025-04-14', 'invalid']) {
    assert.throws(() => officialReplayStart({ 'late-season': true, start }, bounds))
  }
  assert.equal(officialReplayStart({ start: '2025-02-10', resume: { date: '2025-06-01' } }, bounds), '2025-06-01')
})

const settings = { skipped_weeks: [1], playoff_start_week: 18, playoff_round_lengths: [2, 2] }

function replayDay(options) {
  const replacements = {
    'node:fs/promises': `export const chmod = async () => {}; export const readFile = async () => { throw new Error('Unexpected file read') }`,
    './official-inputs.mjs': `export const officialInputs = async () => ({ bounds: { firstStart: '2024-10-22', firstEnd: '2025-04-13', checkpoint: '2025-02-10', secondThrough: '2025-11-03' }, seasons: [{ year: 2025, calendar: { weeks: [{ week_number: 17, week_start: '2025-02-10', week_end: '2025-02-23' }] } }], games: [], draft: {} })`,
    './official-runtime.mjs': `export const officialRuntime = async (at, report, input, sample) => { events.push({ kind: 'runtime', at }); let clock = Date.parse(at); return { keys: {}, origin: {}, now: () => clock, move: async at => { clock = typeof at === 'number' ? at : Date.parse(at); await sample(clock, [{ jobname: 'nba-live-poll' }]) }, verifyFidelity: async () => {}, close: async () => {} } }`,
    './actions.mjs': `export const actionClient = () => ({ rest: async () => Array.from({ length: 10 }, () => ({ enabled: true })) }); export const createLeagueActions = async (_, date, count, options) => { events.push({ kind: 'league', date, count, skipPastWeeks: options.skipPastWeeks, settings: options.scenario.settings }); return { leagueId: 'league', leagueSeasonId: 'season', seasonYear: 2025, users: Array.from({ length: count }, (_, memberId) => ({ memberId })), skippedWeeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], ...actionClient() } }`,
    './common.mjs': `export const originUrl = () => 'http://127.0.0.1'; export const season = { year: 2025 }; export const miniRoot = '/scratch'; export const dates = start => [start]; export const etDate = value => value.slice(0, 10); export const laneDirectory = async () => {}; export const writeJson = async () => {}`,
    './local-stack.mjs': `export const sql = async () => '5'; export const sqlJson = async (_, label) => label === 'Official fresh database' ? { leagues: ${options.resume ? 1 : 0}, rosters: 0 } : label === 'Official current season' ? { id: 'season' } : {}`,
    './live-checks.mjs': `export const assertClientScores = async () => ({ observations: {}, matchups: [1, 2, 3, 4, 5] }); export const assertClosedWeeks = async () => []`,
    './assertions.mjs': `export const assertFinals = async () => ({})`,
    './checkpoints.mjs': `export const saveSnapshot = async () => { throw new Error('Unexpected snapshot') }; export const waitForSnapshotWorkers = async () => {}`,
    './source-manifest.mjs': `export const sourceEvidence = async () => ({ harness: { sha256: 'fixed' }, application: { commit: 'current' } })`,
    './official-forecast.mjs': `export const captureOfficialForecasts = async () => {}; export const scoreOfficialForecasts = async () => {}`,
    './official-trades.mjs': `export const advanceOfficialTrades = async (_, date) => events.push({ kind: 'trade', date }); export const auditOfficialTradeValues = async () => {}; export const recordPostTradeScoring = async () => {}`,
    './official-lifecycle.mjs': `export const observeOfficialChampion = async () => {}; export const verifyOfficialRollover = async () => {}; export const runOfficialRookieDraft = async () => {}`,
    './official-waivers.mjs': `export const beginOfficialWaivers = async () => events.push({ kind: 'waivers' }); export const verifyOfficialWaivers = async () => {}`,
    './calendar-oracle.mjs': `export const checkCalendar = () => ({ passed: true })`,
    './realtime-probe.mjs': `export const startRealtimeProbe = async () => { events.push({ kind: 'realtime' }); return { events: [], close: async () => events.push({ kind: 'close-realtime' }) } }`,
  }
  const program = `
    import { registerHooks } from 'node:module';
    globalThis.events = [];
    const replacements = ${JSON.stringify(replacements)};
    registerHooks({ resolve(specifier, context, next) {
      return replacements[specifier] ? { url: 'data:text/javascript,' + encodeURIComponent(replacements[specifier]), shortCircuit: true } : next(specifier, context);
    } });
    const { officialReplay } = await import(${JSON.stringify(new URL('./official-replay.mjs', import.meta.url).href)});
    const report = await officialReplay(${JSON.stringify(options)}, { sha256: 'profile', profile: { firstYear: 2025, teamCount: 10, settings: ${JSON.stringify(settings)} } });
    console.log(JSON.stringify({ events, report }));
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8', env: { ...process.env, SEASON_SIM_MODE: 'two-season', SEASON_SIM_BOUNDED_RESUME: options.resume ? '1' : '0' } })
  assert.equal(child.status, 0, child.stderr)
  return JSON.parse(child.stdout)
}

test('official replay wires late starts into the runtime, league, waivers, and deadline actions', () => {
  for (const start of [null, '2025-02-10', '2025-02-12']) {
    const { events, report } = replayDay(start ? { start, 'late-season': true } : {})
    const date = start ?? '2024-10-22'
    assert.deepEqual(events[0], { kind: 'runtime', at: `${date}T09:59:00Z` })
    assert.deepEqual(events[1], { kind: 'league', date, count: 10, skipPastWeeks: Boolean(start), settings })
    assert.ok(events.some(event => event.kind === 'trade' && event.date === date))
    assert.equal(events.some(event => event.kind === 'waivers'), Boolean(start))
    assert.equal(events.some(event => event.kind === 'realtime'), Boolean(start))
    assert.equal(events.some(event => event.kind === 'close-realtime'), Boolean(start))
    assert.equal(report.lateStart?.start ?? null, start)
    assert.deepEqual(report.snapshots, [])
    assert.equal(report.complete, true)
  }
})

test('a bounded final day cannot certify passing evidence from an earlier build', () => {
  const source = { harness: { sha256: 'fixed' }, application: { commit: 'earlier' } }
  const invocation = { id: 1, invocation_key: 'worker-1', function_name: 'sync-schedule' }
  const counts = { 'work-dispatcher': 1 }
  const weeks = [10, 13, 16, 17]
  const evidence = {
    source, auction: { players: 200 }, snapshots: [{ name: 'pre-playoffs' }],
    days: [
      { seasonYear: 2025, closedWeeks: Array.from({ length: 16 }, (_, i) => ({ week: i + 2 })) },
      { seasonYear: 2026, closedWeeks: [{ week: 2 }] },
    ],
    triggerFidelity: {
      version: 2, catalog: productionJobs, catalogVerified: true, verified: true, reconciled: true,
      counts, coverage: { invoked: counts }, unexpected: [],
      phases: [{ phase: 'initial', catalogHash: catalogIdentity(productionJobs), before: 0, through: 1, nativeCount: 1, invocations: [invocation], counts }],
      outcomes: [{ phase: 'initial', outcome: { ...invocation, status_code: 200, worker_status: 'success', sync_status: 'success' }, classification: { kind: 'supported-success', gaps: [] } }],
    },
    champion: { passed: true }, rollover: { passed: true }, rookieDraft: { passed: true, picks: 30 },
    waivers: { checked: true }, corruptionControls: Array.from({ length: 4 }, () => ({ detected: true })),
    trades: {
      completed: { checked: true, playerSettlement: { passed: true }, postTradeScoring: { passed: true }, quoteReceipts: ['received', 'accepted', 'executed'].map(phase => ({ phase })) },
      playerCycle: { checked: true, postTradeScoring: { passed: true } }, vetoed: { checked: true }, deadline: { checked: true },
    },
    tradeValueAudits: weeks.map(week => ({ week, receipts: [1, 2, 3], anchors: { passed: true } })),
    forecasts: weeks.map(week => ({ week, split: week === 17 ? 'final-held-out' : 'calibration-held-out', outcome: { brier: 0.2 } })),
  }
  const context = { leagueSeasonId: 'season', seasonYear: 2026, users: Array.from({ length: 10 }, (_, memberId) => ({ memberId })) }
  const { report } = replayDay({ resume: { date: '2025-11-03', profileSha256: 'profile', context, evidence } })
  assert.equal(report.fullRangeComplete, true)
  assert.equal(report.freshDatabase, false)
  assert.deepEqual(report.boundedResume.savedSource, source)
  assert.deepEqual({ fullAcceptance: report.fullAcceptance, gaps: report.gaps }, { fullAcceptance: false, gaps: ['verifiedPrefix'] })
})
