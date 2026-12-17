import assert from 'node:assert/strict'

// A real league's get_pick_slot_inputs reading with ids replaced; tests/pick-slot-projection-work.test.ts owns its mapping.
const reading = JSON.parse(Deno.readTextFileSync(new URL('../../../tests/fixtures/pick-slot-input.json', import.meta.url)))
const league = reading.leagueId as string
const pick = reading.picks[0].id as string
const bands = { early: 700, mid: 500, late: 300 }
const middleOfThree = [0, 1, 0]
type Saved = { p_league_id: string; p_source_version: string; p_rows: { id: string; value: number; slot: number | null; slotProjectedAt: string | null }[] }
const calls: string[] = []
const saves: Saved[] = []
let sourceVersion = 'fixture'
// Each read of the league's pricing inputs takes the next of these pick states; the last one repeats. The league
// projects three draft years from 2027, and last season's picks only when previousStandings says so.
type Reading = { slotOdds: number[] | null; slotProjectedAt: string | null; draftYear?: number; previousStandings?: boolean }
let readings: Reading[] = []
// Each save answers with the next of these counts, or the number of rows it was sent once they run out.
let saveAnswers: number[] = []
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
  const path = new URL(request.url).pathname
  if (path === '/rest/v1/sync_runs') return Response.json({ id: league })
  const name = path.split('/').at(-1)!
  calls.push(name)
  if (name === 'get_pick_prediction_leagues') return Response.json([league])
  if (name === 'get_pick_prediction_inputs') {
    const { previousStandings = false, ...state } = readings.length > 1 ? readings.shift()! : readings[0]
    return Response.json({ leagueId: league, seasonYear: 2027, sourceVersion, teamCount: 3, futurePickYears: 3, previousStandings,
      picks: [{ id: pick, draftYear: 2027, round: 1, slot: null, bands, ...state }] })
  }
  if (name === 'get_pick_slot_inputs') return Response.json(reading)
  if (name === 'save_pick_slot_projections') return Response.json((await request.json()).p_rows.length)
  if (name === 'save_pick_predictions') {
    const body = await request.json() as Saved
    saves.push(body)
    return Response.json(saveAnswers.shift() ?? body.p_rows.length)
  }
  if (name === 'complete_pick_prediction_refresh') return Response.json(sourceVersion === 'fixture')
  throw new Error(`Unexpected request: ${path}`)
})
globalThis.addEventListener('unload', () => { server.shutdown() })
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test')
const { handleApiRoute } = await import('./router.ts')
const request = (authorized: boolean) => new Request('http://localhost/functions/v1/api/trades/pick-values-work', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(authorized ? { 'x-internal-function-token': 'test' } : {}) },
  body: JSON.stringify({ sourceVersion: 'fixture' }),
})
const reset = (states: Reading[], answers: number[] = []) => {
  calls.length = 0
  saves.length = 0
  readings = states
  saveAnswers = answers
}

Deno.test('pick refresh route rejects public requests before reading league data', async () => {
  assert.equal((await handleApiRoute(request(false))).status, 401)
  assert.deepEqual(calls, [])
})

// A pick sure to land second of three sits wholly in the middle third, so it is worth the middle band.
Deno.test('pick refresh route saves league predictions before releasing trade re-analysis', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' }])
  const response = await handleApiRoute(request(true))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1 } })
  assert.deepEqual(calls, ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'save_pick_predictions', 'complete_pick_prediction_refresh'])
  assert.equal(saves[0].p_league_id, league)
  assert.equal(saves[0].p_source_version, 'fixture')
  assert.deepEqual(saves[0].p_rows.map(row => [row.id, row.value, row.slot, row.slotProjectedAt]), [[pick, 500, null, '2026-12-17T10:00:00+00:00']])
})

// The season-finish model is retired: a pick without slot odds gets its league projected first, then priced from the
// new odds, rather than priced another way.
Deno.test('pick refresh route projects a league whose pick has no slot odds, then prices it', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }, { slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00' }])
  const response = await handleApiRoute(request(true))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1 } })
  assert.deepEqual(calls, ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'get_pick_slot_inputs', 'save_pick_slot_projections',
    'get_pick_prediction_inputs', 'save_pick_predictions', 'complete_pick_prediction_refresh'])
  assert.deepEqual(saves.map(save => save.p_rows.map(row => row.slotProjectedAt)), [['2026-12-17T10:05:00+00:00']])
})

// A traded pick past the league's three draft years, or last season's pick before its standings are final, never gets
// slot odds, so it stays unpriced without projecting the league again on every publication.
Deno.test('pick refresh route does not project for a pick the projection cannot fill', async () => {
  for (const state of [{ draftYear: 2030 }, { draftYear: 2026, previousStandings: false }]) {
    reset([{ slotOdds: null, slotProjectedAt: null, ...state }])
    const response = await handleApiRoute(request(true))
    assert.deepEqual(await response.json(), { ok: true, result: { updated: 0 } })
    assert.deepEqual(calls, ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'complete_pick_prediction_refresh'])
  }
})

// Last season's pick gets odds from its final standings, and the league's last draft year is still projected.
Deno.test('pick refresh route projects for last season\'s pick once its standings are final and for the last draft year', async () => {
  for (const state of [{ draftYear: 2026, previousStandings: true }, { draftYear: 2029 }]) {
    reset([{ slotOdds: null, slotProjectedAt: null, ...state }, { slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:05:00+00:00', ...state }])
    const response = await handleApiRoute(request(true))
    assert.deepEqual(await response.json(), { ok: true, result: { updated: 1 } })
    assert.deepEqual(calls.slice(0, 4), ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'get_pick_slot_inputs', 'save_pick_slot_projections'])
  }
})

// The daily projection can replace the odds this run read before its save lands; the save then skips the pick and the
// run prices it again from the newer odds.
Deno.test('pick refresh route reprices a league whose slot odds changed before its save', async () => {
  reset([{ slotOdds: middleOfThree, slotProjectedAt: '2026-12-17T10:00:00+00:00' },
    { slotOdds: [1, 0, 0], slotProjectedAt: '2026-12-17T10:05:00+00:00' }], [0])
  const response = await handleApiRoute(request(true))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 1 } })
  assert.deepEqual(calls, ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'save_pick_predictions',
    'get_pick_prediction_inputs', 'save_pick_predictions', 'complete_pick_prediction_refresh'])
  assert.deepEqual(saves.map(save => save.p_rows.map(row => [row.value, row.slotProjectedAt])),
    [[[500, '2026-12-17T10:00:00+00:00']], [[700, '2026-12-17T10:05:00+00:00']]])
})

Deno.test('pick refresh route does not overwrite a newer source snapshot', async () => {
  reset([{ slotOdds: null, slotProjectedAt: null }])
  sourceVersion = 'newer'
  const response = await handleApiRoute(request(true))
  assert.deepEqual(await response.json(), { ok: true, result: { updated: 0 } })
  assert.deepEqual(calls, ['get_pick_prediction_leagues', 'get_pick_prediction_inputs', 'complete_pick_prediction_refresh'])
})
