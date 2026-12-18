import assert from 'node:assert/strict'

// A real league's get_pick_slot_inputs reading with ids replaced; tests/pick-slot-projection-work.test.ts owns its mapping.
const reading = JSON.parse(Deno.readTextFileSync(new URL('../../../tests/fixtures/pick-slot-input.json', import.meta.url)))
const league = reading.leagueId as string
const calls: string[] = []
const saved: Record<string, { p_rows: { id: string; slot?: number | null; slotProjectedAt?: string | null; details?: { model: string } }[]; p_version?: string; p_read_at?: string; p_source_version?: string }> = {}
let sourceVersion: string | null = 'values-1'
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
  const path = new URL(request.url).pathname
  if (path === '/rest/v1/sync_runs') return Response.json({ id: league })
  const name = path.split('/').at(-1)!
  calls.push(name)
  if (name === 'enqueue_pick_slot_projections') return Response.json(3)
  if (name === 'get_pick_slot_inputs') return Response.json(reading)
  if (name === 'save_pick_slot_projections') {
    saved[name] = await request.json()
    return Response.json(saved[name].p_rows.length)
  }
  // The second pick is one the projection left without odds, such as a pick past the league's future pick years.
  if (name === 'get_pick_prediction_inputs') return Response.json({ leagueId: league, seasonYear: 2027, sourceVersion, teamCount: 10,
    picks: [{ id: reading.picks[0].id, draftYear: 2027, round: 1, slot: null, slotOdds: [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0],
      slotProjectedAt: '2026-12-17T10:00:00+00:00', bands: { early: 750.1, mid: 496.7, late: 391.4 } },
    { id: reading.picks[1].id, draftYear: 2027, round: 1, slot: null, slotOdds: null, slotProjectedAt: null, bands: { early: 750.1, mid: 496.7, late: 391.4 } }] })
  if (name === 'save_pick_predictions') {
    saved[name] = await request.json()
    return Response.json(saved[name].p_rows.length)
  }
  throw new Error(`Unexpected request: ${path}`)
})
globalThis.addEventListener('unload', () => { server.shutdown() })
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test')
const { handleApiRoute } = await import('./router.ts')
const request = (body: Record<string, unknown>, authorized = true) => new Request('http://localhost/functions/v1/api/picks/slot-projections-work', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(authorized ? { 'x-internal-function-token': 'test' } : {}) },
  body: JSON.stringify(body),
})

Deno.test('pick slot route rejects public requests before reading league data', async () => {
  assert.equal((await handleApiRoute(request({ leagueId: league }, false))).status, 401)
  assert.deepEqual(calls, [])
})

Deno.test('the daily pick slot item queues one item per league', async () => {
  const response = await handleApiRoute(request({ day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { queued: 3 } })
  assert.deepEqual(calls, ['enqueue_pick_slot_projections'])
})

// The item has just projected the league, so a pick still without odds has none to get: it stays unpriced, and the
// item projects nothing twice.
Deno.test('a league item saves every pick slot, then reprices the league picks from the new odds', async () => {
  calls.length = 0
  const response = await handleApiRoute(request({ leagueId: league, day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { projected: reading.picks.length, valued: 1 } })
  assert.deepEqual(calls, ['get_pick_slot_inputs', 'save_pick_slot_projections', 'get_pick_prediction_inputs', 'save_pick_predictions'])
  assert.equal(saved.save_pick_slot_projections.p_version, 'slot-sim-v1')
  // The save keeps the projection only while none read later is saved, so it names when its inputs were read.
  assert.equal(saved.save_pick_slot_projections.p_read_at, reading.readAt)
  assert.deepEqual(saved.save_pick_slot_projections.p_rows.map(row => row.id), reading.picks.map((pick: { id: string }) => pick.id))
  assert.equal(saved.save_pick_predictions.p_source_version, 'values-1')
  assert.deepEqual(saved.save_pick_predictions.p_rows.map(row => [row.id, row.details?.model, row.slotProjectedAt]),
    [[reading.picks[0].id, 'slot-sim-v1', '2026-12-17T10:00:00+00:00']])
})

Deno.test('a league item without published trade values saves slots and leaves pick values alone', async () => {
  calls.length = 0
  sourceVersion = null
  const response = await handleApiRoute(request({ leagueId: league, day: '2026-12-17' }))
  assert.deepEqual(await response.json(), { ok: true, result: { projected: reading.picks.length, valued: 0 } })
  assert.deepEqual(calls, ['get_pick_slot_inputs', 'save_pick_slot_projections', 'get_pick_prediction_inputs'])
})
