import assert from 'node:assert/strict'
import { priceLeaguePicks } from '../_shared/pickPredictionWork.ts'
import { slotScratchBytes } from '../_shared/projectedSlots.ts'

// A real league's get_pick_slot_inputs reading with ids replaced; tests/pick-slot-projection-work.test.ts owns its mapping.
const reading = JSON.parse(Deno.readTextFileSync(new URL('../../../tests/fixtures/pick-slot-input.json', import.meta.url)))
const league = reading.leagueId as string
const pick = reading.picks[0].id as string
const bands = { early: 700, mid: 500, late: 300 }
const middleOfThree = [0, 1, 0]
type Saved = { p_league_id: string; p_source_version: string; p_project: boolean; p_work_id: number;
  p_projection_rows?: unknown[]
  p_price_rows: { id: string; priced: boolean; value?: number; slot: number | null; slotProjectedAt: string | null }[] }
const calls: string[] = []
const saves: Saved[] = []
const outcomes: Record<string, unknown>[] = []
const continuations: Record<string, unknown>[] = []
const claims: unknown[] = []
let sourceVersion = 'fixture'
// Each read of the league's pricing inputs takes the next of these pick states; the last one repeats. The league
// projects three draft years from 2027, and last season's picks only when previousStandings says so.
type Reading = { slotOdds: number[] | null; slotProjectedAt: string | null; draftYear?: number; previousStandings?: boolean }
let readings: Reading[] = []
// Source and slot races reread before retrying; a lost lease cannot be revived by rereading and stops this league.
let saveAnswers: string[] = []
let sourceLeagues = [league]
let deletedPricing: unknown = null
let pendingUnit = false
let historyPage: unknown = { sourceVersion: 'fixture', nextCursor: null, hasMore: false, picks: [] }
let continuationAnswer: number | null = 99
let priceAnswers: string[] = []
let historyPages: unknown[] = []
const nextState = () => {
  const { previousStandings = false, ...state } = readings.length > 1 ? readings.shift()! : readings[0]
  return { previousStandings, ...state }
}
const pricing = (state: ReturnType<typeof nextState>) => ({
  leagueId: league, seasonYear: 2027, readAt: state.slotProjectedAt ?? '2026-12-17T10:06:00+00:00', sourceVersion,
  teamCount: 3, membership: 'members', futurePickYears: 3, previousStandings: state.previousStandings,
  picks: [{ id: pick, draftYear: state.draftYear ?? 2027, round: 1, slot: null, bands, ...state }],
})
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
  const path = new URL(request.url).pathname
  if (path === '/rest/v1/sync_runs') return Response.json({ id: league })
  const name = path.split('/').at(-1)!
  calls.push(name)
  if (name === 'get_pick_prediction_leagues') return Response.json(sourceLeagues)
  if (name === 'enqueue_pick_prediction_refresh') return Response.json({ queued: sourceLeagues.length, scanComplete: true })
  if (name === 'record_pick_coverage_alerts') return Response.json(0)
  if (name === 'record_pick_work_outcome') { const body = await request.json(); outcomes.push(body); if (body.p_work_id === 42 && !body.p_error) pendingUnit = false; return Response.json(0) }
  if (name === 'finish_pick_batch_item') { outcomes.push(await request.json()); return Response.json(true) }
  if (name === 'claim_pick_work_batch') return Response.json(claims.shift() ?? null)
  if (name === 'get_pick_prediction_page') {
    if (!historyPages.length) return Response.json(historyPage)
    const body = await request.json()
    return Response.json(historyPages[body.p_after === (historyPages[0] as { nextCursor?: string }).nextCursor ? 1 : 0] ?? historyPages.at(-1))
  }
  if (name === 'save_pick_price_page') { const body = await request.json(); const rows = body.p_price_rows as unknown[]; const stale = priceAnswers.shift(); return Response.json(stale ? { updated: 0, priced: 0, stale } : { updated: rows.length, priced: rows.length }) }
  if (name === 'continue_pick_history') { continuations.push(await request.json()); return Response.json(continuationAnswer) }
  if (name === 'get_pick_prediction_inputs') {
    const { p_league_id: leagueId } = await request.json()
    if (leagueId === league && deletedPricing) return Response.json(deletedPricing)
    return Response.json({ ...pricing(nextState()), leagueId })
  }
  if (name === 'get_pick_slot_inputs') {
    const { p_league_id: leagueId } = await request.json()
    if (leagueId === league && deletedPricing) return Response.json(null)
    const compact = pricing(nextState())
    return Response.json({ ...reading, pricing: { ...compact, teamCount: reading.teams.length,
      picks: compact.picks.map(pick => ({ ...pick, slotOdds: pick.slotOdds
        ? Array.from({ length: reading.teams.length }, (_, index) => Number(index === 1)) : null })) } })
  }
  if (name === 'save_pick_slot_refresh') {
    const body = await request.json() as Saved
    saves.push(body)
    const stale = saveAnswers.shift()
    const updated = body.p_price_rows.filter(row => row.priced).length
    return Response.json(stale ? { updated: 0, projected: 0, priced: 0, stale } : { updated, projected: body.p_project ? 1 : 0, priced: updated })
  }
  if (name === 'complete_pick_prediction_refresh') return Response.json(!pendingUnit)
  throw new Error(`Unexpected request: ${path}`)
})
globalThis.addEventListener('unload', () => { server.shutdown() })
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test')
const { handlePickPredictionWork } = await import('./pickPredictionWork.ts')
// These fixtures use the observed zero Edge reading rather than the CLI's varying CPU implementation.
const edgeClock = { cpuUsage: () => ({ user: 0, system: 0 }), now: () => 0 }
const handleApiRoute = (request: Request) => handlePickPredictionWork(request, edgeClock)
const request = (authorized: boolean, workId = '42') => new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': workId, ...(authorized ? { 'x-internal-function-token': 'test' } : {}) },
  body: JSON.stringify({ sourceVersion: 'fixture', leagueId: league }),
})
const reset = (states: Reading[], answers: string[] = []) => {
  sourceVersion = 'fixture'
  calls.length = 0
  saves.length = 0
  outcomes.length = 0
  continuations.length = 0
  claims.length = 0
  readings = states
  saveAnswers = answers
  sourceLeagues = [league]
  deletedPricing = null
  pendingUnit = false
  historyPage = { sourceVersion: 'fixture', nextCursor: null, hasMore: false, picks: [] }
  priceAnswers = []
  historyPages = []
  continuationAnswer = 99
}

Deno.test('pick refresh route rejects public requests before reading league data', async () => {
  assert.equal((await handleApiRoute(request(false))).status, 401)
  assert.deepEqual(calls, [])
})

Deno.test('the source coordinator scans once and completes only after eligible units drain', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  pendingUnit = true
  const coordinator = () => handleApiRoute(new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '50', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ sourceVersion: 'fixture' }),
  }))
  assert.deepEqual(await (await coordinator()).json(), { ok: true, result: { updated: 0, projected: 0, queued: 1, alerts: 0, completed: false } })
  assert.deepEqual(calls, ['enqueue_pick_prediction_refresh', 'complete_pick_prediction_refresh', 'record_pick_coverage_alerts'])
  assert.equal(saves.length, 0)
  // A queued league unit runs and its terminal transition drains the barrier; only then can the coordinator complete.
  assert.equal((await handleApiRoute(request(true, '42'))).status, 200)
  assert.equal(pendingUnit, false, 'the league unit terminal outcome drains the source unit')
  calls.length = 0
  assert.deepEqual(await (await coordinator()).json(), { ok: true, result: { updated: 0, projected: 0, queued: 1, alerts: 0, completed: true } })
  assert.deepEqual(calls, ['enqueue_pick_prediction_refresh', 'complete_pick_prediction_refresh', 'record_pick_coverage_alerts'])
})

// shared leasing does not turn an attached daily unit into source publication.
Deno.test('an attached daily unit keeps its projection and does not release source completion again', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  claims.push({ id: 43, kind: 'pick-slot-projections', league_id: league,
    payload: { leagueId: league, day: '2026-12-17' } })
  const response = await handlePickPredictionWork(request(true), {
    cpuUsage: previous => ({ user: (previous?.user ?? 0) + 500, system: previous?.system ?? 0 }), now: () => 0,
  })
  assert.equal(saves.length, 2)
  assert.equal(saves[1].p_work_id, 43)
  assert.equal(saves[1].p_project, true)
  assert.equal(saves[1].p_projection_rows?.length, reading.picks.length)
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 2, projected: 1, valued: 2,
    processed: 2, continued: 0, unsupported: 0, stale: 0 } })
  assert.equal(calls.filter(name => name === 'complete_pick_prediction_refresh').length, 0)
  assert.equal(calls.filter(name => name === 'get_pick_slot_inputs').length, 1)
  assert.equal(calls.filter(name => name === 'finish_pick_batch_item').length, 1)
  assert.equal(outcomes[1].p_parent_work_id, 42)
  assert.ok(outcomes.every(args => args.p_cpu_ms === 1))
})

// A sole member cannot be ordered against another team. Its actual slot uses the standard bands even when another
// future pick has no odds, and this deterministic non-simulation case cannot hold back the next league.
Deno.test('pick refresh prices a real slot without projecting a one-team league or stopping later leagues', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }])
  const missing = pricing(nextState())
  const soleMember = { ...missing, teamCount: 1, picks: [
    { ...missing.picks[0], slot: 1 },
    { ...missing.picks[0], id: reading.picks[1].id },
  ] }
  const laterLeague = reading.teams[0].id
  const later = pricing({ previousStandings: false, slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00' })
  const projected: boolean[] = []
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    calls.push(name)
    if (name === 'get_pick_prediction_inputs') return args.p_league_id === league ? soleMember : later
    if (name === 'get_pick_slot_inputs') return { ...reading, teams: reading.teams.slice(0, 1), pricing: soleMember }
    if (name === 'save_pick_slot_refresh') {
      assert.equal(args.p_league_id, projected.length === 0 ? league : laterLeague)
      projected.push(args.p_project as boolean)
      const updated = (args.p_price_rows as Saved['p_price_rows']).filter(row => row.priced).length
      return { updated, projected: 0, priced: updated }
    }
    throw new Error(`Unexpected request: ${name}`)
  }
  const updated = (await priceLeaguePicks(rpc, league, 'fixture', true, 42)).updated
    + (await priceLeaguePicks(rpc, laterLeague, 'fixture', true, 42)).updated
  assert.equal(updated, 2)
  assert.deepEqual(projected, [false, false])
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh',
    'get_pick_prediction_inputs', 'save_pick_slot_refresh'])
})

// Deleting a league excludes it from projection but leaves its historical prices until eligibility changes too.
// Its missing-odds pick must not stop price-only publication, the next league, or trade re-analysis completion.
Deno.test('pick refresh route keeps its price-only fallback and completes after a deleted league', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null },
    { slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00' }])
  const missing = pricing(nextState())
  const realSlotPick = reading.picks[1].id as string
  deletedPricing = { ...missing, picks: [
    { ...missing.picks[0], id: realSlotPick, slot: 1, slotProjectedAt: '2026-12-17T10:00:00+00:00' },
    missing.picks[0],
  ] }
  const laterLeague = reading.teams[0].id
  sourceLeagues = [league, laterLeague]
  const response = await handleApiRoute(request(true))
  assert.equal(response.status, 200)
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'get_pick_slot_inputs', 'get_pick_prediction_inputs', 'save_pick_slot_refresh',
    'get_pick_prediction_page', 'record_pick_work_outcome'])
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(saves.map(save => [save.p_league_id, save.p_project]), [[league, false]])
  assert.deepEqual(saves[0].p_price_rows.filter(row => row.priced).map(row => [row.id, row.value, row.slot]), [[realSlotPick, 700, 1]])
})

// A pick sure to land second of three sits wholly in the middle third, so it is worth the middle band.
Deno.test('pick refresh route publishes league predictions before releasing trade re-analysis', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  const response = await handleApiRoute(request(true))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'get_pick_prediction_page', 'record_pick_work_outcome'])
  assert.equal(saves[0].p_league_id, league)
  assert.equal(saves[0].p_source_version, 'fixture')
  assert.equal(saves[0].p_work_id, 42)
  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0].p_cpu_ms, null, 'the actual zero-returning Edge CPU API is recorded as unavailable')
  assert.equal(saves[0].p_project, false)
  assert.deepEqual(saves[0].p_price_rows.filter(row => row.priced).map(row => [row.id, row.value, row.slot, row.slotProjectedAt]),
    [[pick, 500, null, '2026-12-17T10:00:00+00:00']])
})

// The season-finish model is retired: a pick without slot odds gets its league projected and priced from one compact
// reading and one atomic publication, instead of a separate price reread and second save.
Deno.test('pick refresh route projects missing odds and publishes matching prices together', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }, { slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00' }])
  const response = await handleApiRoute(request(true))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 1, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'get_pick_slot_inputs', 'save_pick_slot_refresh', 'get_pick_prediction_page',
    'record_pick_work_outcome'])
  assert.equal(saves[0].p_project, true)
  assert.deepEqual(saves[0].p_price_rows.filter(row => row.priced).map(row => row.slotProjectedAt), [reading.readAt])
  assert.equal(slotScratchBytes(), 0, 'the shared api isolate keeps no simulation buffers after the batch')
})

// A traded pick past the league's three draft years, or last season's pick before its standings are final, never gets
// slot odds, so it is explicitly unpriced in the source publication without running the model again.
Deno.test('pick refresh route does not project for a pick the projection cannot fill', async () => {
  for (const state of [{ draftYear: 2030 }, { draftYear: 2026, previousStandings: false }]) {
    reset([{ slotOdds: null, slotProjectedAt: null, ...state }])
    const response = await handleApiRoute(request(true))
    assert.deepEqual(await response.json(), { ok: true, result: { updated: 0, projected: 0, valued: 0, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
    assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'get_pick_prediction_page', 'record_pick_work_outcome'])
  }
})

// Last season's pick gets odds from its final standings, and the league's last draft year is still projected.
Deno.test('pick refresh route projects for last season\'s pick once its standings are final and for the last draft year', async () => {
  for (const state of [{ draftYear: 2026, previousStandings: true }, { draftYear: 2029 }]) {
    reset([{ slotOdds: null, slotProjectedAt: null, ...state }, { slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00', ...state }])
    const response = await handleApiRoute(request(true))
    assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 1, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
    assert.deepEqual(calls.slice(0, 3), ['get_pick_prediction_inputs', 'get_pick_slot_inputs', 'save_pick_slot_refresh'])
    assert.equal(saves[0].p_project, true)
  }
})

Deno.test('pick refresh route rereads and republishes after a stale slot guard', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' },
    { slotOdds: [1, 0, 0], slotProjectedAt: '2026-12-17T10:05:00+00:00' }], ['slot'])
  const measured = { cpuUsage: (previous?: { user: number; system: number }) => previous
    ? { user: previous.user + 500, system: previous.system } : { user: 1_000, system: 0 }, now: () => 0 }
  const response = await handlePickPredictionWork(request(true), measured)
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'get_pick_prediction_inputs', 'save_pick_slot_refresh',
    'get_pick_prediction_page', 'record_pick_work_outcome', 'claim_pick_work_batch'])
  assert.deepEqual(saves.map(save => save.p_price_rows.filter(row => row.priced).map(row => [row.value, row.slotProjectedAt])),
    [[[500, '2026-12-17T10:00:00+00:00']], [[700, '2026-12-17T10:05:00+00:00']]])
})

Deno.test('projected source retries stop after three stale publications without completing re-analysis', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }], ['slot', 'slot', 'slot'])
  const measured = { cpuUsage: (previous?: { user: number; system: number }) => previous
    ? { user: previous.user + 500, system: previous.system } : { user: 1_000, system: 0 }, now: () => 0 }
  await assert.rejects(() => handlePickPredictionWork(request(true), measured), /Pick prices kept meeting newer slot odds/)
  assert.equal(saves.length, 3)
  assert.ok(saves.every(save => save.p_project))
  assert.equal(calls.filter(name => name === 'get_pick_slot_inputs').length, 3)
  assert.deepEqual(calls, [...Array.from({ length: 3 }, () =>
    ['get_pick_prediction_inputs', 'get_pick_slot_inputs', 'save_pick_slot_refresh']).flat(), 'record_pick_work_outcome'])
})

Deno.test('pick refresh route stops after losing its publication lease', async () => {
  for (const slotOdds of [middleOfThree, null]) {
    reset([{ slotOdds, slotProjectedAt: '2026-12-17T10:00:00+00:00' }], ['lease'])
    sourceLeagues = [league, reading.teams[0].id]
    // This helper propagates worker failures to the HTTP boundary; terminal lease loss must not return success.
    await assert.rejects(() => handleApiRoute(request(true)), /Work lease is no longer current/)
    assert.deepEqual(calls, ['get_pick_prediction_inputs', ...(slotOdds ? [] : ['get_pick_slot_inputs']), 'save_pick_slot_refresh',
      'record_pick_work_outcome'])
    assert.equal(saves[0].p_project, slotOdds == null)
  }
})

Deno.test('pick refresh route does not overwrite a newer source snapshot', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }])
  sourceVersion = 'newer'
  const response = await handleApiRoute(request(true))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 0, projected: 0, valued: 0, processed: 1, continued: 0, unsupported: 0, stale: 1 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'record_pick_work_outcome'])
  assert.equal(outcomes[0].p_stale, 'source')
})

// a daily history continuation keeps the source it started under and resumes the page under that guard.
Deno.test('a daily history continuation carries its source and resumes under its guard', async () => {
  const after = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  reset([])
  historyPage = { sourceVersion: 'newer', nextCursor: null, hasMore: true, picks: [] }
  const response = await handleApiRoute(new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '42', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league, historyAfter: after, sourceVersion: 'fixture' }),
  }))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 0, projected: 0, valued: 0, processed: 1, continued: 0, unsupported: 0, stale: 1 } })
  assert.deepEqual(calls, ['get_pick_prediction_page', 'record_pick_work_outcome'])
  assert.equal(outcomes[0].p_stale, 'source')
})

Deno.test('the real API router routes both pick worker URLs', async () => {
  const { handleApiRoute: route } = await import('./router.ts')
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  const source = await route(new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '42', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league }),
  }))
  assert.equal(source.status, 200)
  assert.equal((await source.json()).ok, true)
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  const daily = await route(new Request('http://localhost/functions/v1/api/picks/slot-projections-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '41', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league, day: '2026-12-17' }),
  }))
  assert.equal(daily.status, 200)
  assert.equal((await daily.json()).ok, true)
})

// a supported CPU budget is rechecked before retrying a stale slot save, yielding durable continuation.
Deno.test('a spent supported CPU budget yields before retrying a stale publication', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }], ['slot'])
  const response = await handlePickPredictionWork(request(true), {
    cpuUsage: previous => previous ? { user: 500_000, system: 0 } : { user: 0, system: 0 }, now: () => 0,
  })
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 0, projected: 0, valued: 0, processed: 1, continued: 1, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'continue_pick_history', 'record_pick_work_outcome'])
  assert.deepEqual(continuations, [{ p_work_id: 42, p_after: null, p_source_version: 'fixture', p_stage: 'current', p_retries: 1 }])
  assert.equal(outcomes[0].p_continued, true)
})

// A predecessor replaying after its continuation already completed must finish as success, preserving verified
// coverage instead of reporting continued work and letting finish replace it.
Deno.test('a completed continuation replay finishes a source predecessor without reporting continued work', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  continuationAnswer = null
  const response = await handlePickPredictionWork(request(true), {
    cpuUsage: previous => previous ? { user: 500_000, system: 0 } : { user: 0, system: 0 }, now: () => 0,
  })
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'continue_pick_history', 'record_pick_work_outcome'])
  assert.equal(outcomes[0].p_continued, false)
})

// a successful current save with exhausted CPU persists history-from-start instead of repeating current work.
Deno.test('a committed current save with spent CPU persists a distinct history-first stage and resumes through it', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  historyPage = { sourceVersion: 'fixture', seasonYear: 2027, teamCount: 3, futurePickYears: 3, nextCursor: pick, hasMore: true, readAt: '2026-12-17T10:05:00+00:00',
    membership: 'members', picks: [{ id: pick, draftYear: 2027, round: 1, slot: null, slotOdds: middleOfThree,
      slotProjectedAt: '2026-12-17T10:00:00+00:00', bands }] }
  const runtime = {
    cpuUsage: (previous?: { user: number; system: number }) => previous
      ? { user: 500_000, system: 0 } : { user: 1_000, system: 0 },
    now: () => 0,
  }
  const first = await handlePickPredictionWork(request(true), runtime)
  assert.deepEqual(await first.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 1, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_inputs', 'save_pick_slot_refresh', 'continue_pick_history', 'record_pick_work_outcome'])
  assert.deepEqual(continuations, [{ p_work_id: 42, p_after: null, p_source_version: 'fixture', p_stage: 'history', p_retries: 0 }])
  assert.equal(outcomes[0].p_continued, true)
  reset([])
  historyPage = { sourceVersion: 'fixture', seasonYear: 2027, teamCount: 3, futurePickYears: 3, nextCursor: pick, hasMore: false, readAt: '2026-12-17T10:05:00+00:00',
    membership: 'members', picks: [{ id: pick, draftYear: 2027, round: 1, slot: null, slotOdds: middleOfThree,
      slotProjectedAt: '2026-12-17T10:00:00+00:00', bands }] }
  const second = await handleApiRoute(new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '42', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league, sourceVersion: 'fixture', historyStage: 'history' }),
  }))
  assert.deepEqual(await second.json(), { ok: true, result: { updated: 1, projected: 0, valued: 1, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_page', 'save_pick_price_page', 'record_pick_work_outcome'])
})

// each historical page cursor gets its own bounded retry budget; successes reset earlier stale retries.
Deno.test('history page retries reset after each saved page', async () => {
  const after = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  reset([])
  historyPages = [
    { sourceVersion: 'fixture', nextCursor: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', hasMore: true, readAt: '2026-12-17T10:00:00+00:00', membership: 'm', picks: [] },
    { sourceVersion: 'fixture', nextCursor: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', hasMore: false, readAt: '2026-12-17T10:05:00+00:00', membership: 'm', picks: [] },
  ]
  priceAnswers = ['membership', 'membership', '', 'membership', 'membership', '']
  const response = await handlePickPredictionWork(new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '42', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league, historyAfter: after, sourceVersion: 'fixture' }),
  }), { cpuUsage: previous => ({ user: (previous?.user ?? 0) + 100, system: 0 }), now: () => 0 })
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 0, projected: 0, valued: 0, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.equal(outcomes[0].p_error, null)
  assert.equal(calls.filter(name => name === 'save_pick_price_page').length, 6)
  assert.equal(calls.filter(name => name === 'get_pick_prediction_page').length, 6)
})
