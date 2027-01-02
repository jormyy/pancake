import assert from 'node:assert/strict'
import { buildSlotSnapshot } from '../_shared/pickSlotProjectionWork.ts'
import { slotScratchBytes } from '../_shared/projectedSlots.ts'

// A real league's get_pick_slot_inputs reading with ids replaced; tests/pick-slot-projection-work.test.ts owns its mapping.
const source = JSON.parse(Deno.readTextFileSync(new URL('../../../tests/fixtures/pick-slot-input.json', import.meta.url)))
const league = source.leagueId as string
const calls: string[] = []
const outcomes: Record<string, unknown>[] = []
const saved: Record<string, { p_rows?: { id: string }[]; p_projection_rows: { id: string; slot: number }[];
  p_price_rows: { id: string; priced: boolean; details?: { model: string }; slotProjectedAt?: string | null }[];
  p_version?: string; p_read_at?: string; p_source_version?: string | null; p_work_id?: number }> = {}
let sourceVersion: string | null = 'values-1'
let saveStale: string | null = null
let historyPage: unknown = null
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
  const path = new URL(request.url).pathname
  if (path === '/rest/v1/sync_runs') return Response.json({ id: league })
  const name = path.split('/').at(-1)!
  calls.push(name)
  if (name === 'enqueue_pick_slot_projections') return Response.json(3)
  if (name === 'record_pick_coverage_alerts') return Response.json(0)
  if (name === 'record_pick_work_outcome') { outcomes.push(await request.json()); return Response.json(0) }
  if (name === 'claim_pick_work_batch') return Response.json(null)
  if (name === 'get_pick_prediction_page') return Response.json(historyPage ?? { sourceVersion, nextCursor: null, hasMore: false, picks: [] })
  if (name === 'save_pick_price_page') { const body = await request.json(); const rows = body.p_price_rows as unknown[]; return Response.json({ updated: rows.length, priced: rows.length }) }
  if (name === 'continue_pick_history') return Response.json(99)
  if (name === 'get_pick_slot_inputs') return Response.json({
    ...source,
    pricing: { leagueId: league, seasonYear: 2027, readAt: source.readAt, sourceVersion, teamCount: 10, membership: 'members', futurePickYears: 5,
      previousStandings: false, picks: [{ id: source.picks[0].id, draftYear: 2027, round: 1, slot: null,
        slotOdds: [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0], slotProjectedAt: '2026-12-17T10:00:00+00:00',
        bands: { early: 750.1, mid: 496.7, late: 391.4 } },
      { id: source.picks[1].id, draftYear: 2027, round: 1, slot: null, slotOdds: null, slotProjectedAt: null,
        bands: { early: 750.1, mid: 496.7, late: 391.4 } }] },
  })
  if (name === 'save_pick_slot_refresh') {
    saved[name] = await request.json()
    assert.equal(saved[name].p_work_id, 41)
    const projected = saved[name].p_projection_rows.length
    if (saveStale) return Response.json({ updated: 0, projected: 0, priced: 0, stale: saveStale })
    return Response.json({ updated: projected, projected, priced: saved[name].p_price_rows.filter(row => row.priced).length })
  }
  throw new Error(`Unexpected request: ${path}`)
})
globalThis.addEventListener('unload', () => { server.shutdown() })
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test')
const { handlePickSlotProjectionWork } = await import('./pickSlotProjectionWork.ts')
// These fixtures use the observed zero Edge reading rather than the CLI's varying CPU implementation.
const edgeClock = { cpuUsage: () => ({ user: 0, system: 0 }), now: () => 0 }
const handleApiRoute = (request: Request) => handlePickSlotProjectionWork(request, edgeClock)
const request = (body: Record<string, unknown>, authorized = true) => new Request('http://localhost/functions/v1/api/picks/slot-projections-work', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '41', ...(authorized ? { 'x-internal-function-token': 'test' } : {}) },
  body: JSON.stringify(body),
})

Deno.test('pick odds keep earned points on opening day even without a projected final', () => {
  const matchup = { ...source.matchups[0], weekStart: '2026-12-14', homePoints: 200, awayPoints: 10, homeFinal: null, awayFinal: null }
  const scores = (today: string) => {
    const snapshot = buildSlotSnapshot({ ...source, today, matchups: [matchup], games: [] })
    const points = snapshot.weeks[0].scored
    return [matchup.home, matchup.away].map(id => points?.[source.teams.findIndex((team: { id: string }) => team.id === id)])
  }
  assert.deepEqual(scores('2026-12-14'), [200, 10])
  assert.deepEqual(scores('2026-12-15'), [200, 10])
  assert.deepEqual(scores('2026-12-13'), [0, 0])
})

Deno.test('pick slot route rejects public requests before reading league data', async () => {
  assert.equal((await handleApiRoute(request({ leagueId: league }, false))).status, 401)
  assert.deepEqual(calls, [])
})

Deno.test('the daily pick slot item queues one item per league', async () => {
  const response = await handleApiRoute(request({ day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { queued: 3, alerts: 0, projected: 0, valued: 0, updated: 0 } })
  assert.deepEqual(calls, ['enqueue_pick_slot_projections', 'record_pick_coverage_alerts'])
})

// The approved optimized path reads the league once and publishes projections and matching prices in one guarded RPC.
Deno.test('a league item publishes changed pick slots and matching prices together', async () => {
  calls.length = 0
  outcomes.length = 0
  const response = await handleApiRoute(request({ leagueId: league, day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { projected: source.picks.length, valued: 2,
    updated: source.picks.length, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_slot_inputs', 'save_pick_slot_refresh', 'get_pick_prediction_page', 'record_pick_work_outcome'])
  assert.equal(saved.save_pick_slot_refresh.p_version, 'slot-sim-v1')
  assert.equal(saved.save_pick_slot_refresh.p_read_at, source.readAt)
  assert.equal(saved.save_pick_slot_refresh.p_source_version, 'values-1')
  assert.deepEqual(saved.save_pick_slot_refresh.p_projection_rows.map(row => row.id), source.picks.map((pick: { id: string }) => pick.id))
  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0].p_cpu_ms, null, 'the actual zero-returning Edge CPU API is recorded as unavailable')
  const prices = saved.save_pick_slot_refresh.p_price_rows.filter(row => row.priced)
  assert.equal(prices.length, 2)
  assert.ok(prices.every(row => row.details?.model === 'slot-sim-v1' && row.slotProjectedAt === source.readAt))
  assert.equal(slotScratchBytes(), 0, 'the shared api isolate keeps no simulation buffers after the batch')
})

Deno.test('a league item stops instead of claiming success after lease loss', async () => {
  calls.length = 0
  sourceVersion = 'values-1'
  saveStale = 'lease'
  try {
    await assert.rejects(() => handleApiRoute(request({ leagueId: league, day: '2026-12-17' })), /Work lease is no longer current/)
    assert.deepEqual(calls, ['get_pick_slot_inputs', 'save_pick_slot_refresh', 'record_pick_work_outcome'])
  } finally {
    saveStale = null
  }
})

// a daily history continuation keeps the source from its payload and resumes the page under its guard.
Deno.test('a daily history continuation resumes under its carried source', async () => {
  calls.length = 0
  outcomes.length = 0
  const after = source.picks[0].id as string
  sourceVersion = 'values-1'
  historyPage = { sourceVersion: 'values-1', readAt: source.readAt, seasonYear: 2027, futurePickYears: 5, teamCount: 10, membership: 'page-members',
    nextCursor: source.picks[1].id, hasMore: false, picks: [
      { id: source.picks[1].id, draftYear: 2027, round: 1, slot: 1, slotOdds: null, slotProjectedAt: null,
        bands: { early: 750.1, mid: 496.7, late: 391.4 } }] }
  const response = await handleApiRoute(request({ leagueId: league, day: '2026-12-17', historyAfter: after, sourceVersion: 'values-1' }))
  assert.equal(response.status, 200)
  assert.deepEqual(calls, ['get_pick_prediction_page', 'save_pick_price_page', 'record_pick_work_outcome'])
  assert.equal(outcomes[0].p_priced, 1)
  assert.equal(outcomes[0].p_continued, false)
  historyPage = { ...historyPage as object, sourceVersion: 'newer' }
  calls.length = 0
  const stale = await handleApiRoute(request({ leagueId: league, day: '2026-12-17', historyAfter: after, sourceVersion: 'values-1' }))
  assert.equal(stale.status, 200)
  assert.deepEqual((await stale.json()).result.stale, 1)
  assert.deepEqual(calls, ['get_pick_prediction_page', 'record_pick_work_outcome'])
  historyPage = null
})

Deno.test('the real API router routes the daily slot worker URL', async () => {
  const { handleApiRoute: route } = await import('./router.ts')
  calls.length = 0
  sourceVersion = 'values-1'
  const response = await route(new Request('http://localhost/functions/v1/api/picks/slot-projections-work', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-pancake-work-id': '41', 'x-internal-function-token': 'test' },
    body: JSON.stringify({ leagueId: league, day: '2026-12-17' }),
  }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ok, true)
})

Deno.test('a league item without published trade values still publishes slots under the missing-source guard', async () => {
  calls.length = 0
  sourceVersion = null
  const response = await handleApiRoute(request({ leagueId: league, day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { projected: source.picks.length, valued: 0,
    updated: source.picks.length, processed: 1, continued: 0, unsupported: 0, stale: 0 } })
  assert.deepEqual(calls, ['get_pick_slot_inputs', 'save_pick_slot_refresh', 'record_pick_work_outcome'])
  assert.equal(saved.save_pick_slot_refresh.p_source_version, null)
  assert.equal(saved.save_pick_slot_refresh.p_price_rows.length, 2)
  assert.ok(saved.save_pick_slot_refresh.p_price_rows.every(row => !row.priced))
})
