import { strict as assert } from 'node:assert'
import { registerNightlyAutoIrTests } from './nightlyAutoIrTests.ts'

Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:9')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'waiver-queue-test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'waiver-internal-test')
let handler!: (request: Request) => Promise<Response>
const descriptor = Object.getOwnPropertyDescriptor(Deno, 'serve')!
Object.defineProperty(Deno, 'serve', { value: (callback: typeof handler) => { handler = callback } })
try { await import('./index.ts') } finally { Object.defineProperty(Deno, 'serve', descriptor) }

registerNightlyAutoIrTests(handler)

Deno.test('waiver processing leaves result notifications to the database triggers', async () => {
  const nativeFetch = globalThis.fetch
  const queued: Record<string, unknown>[] = []
  let batches = 0
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.pathname.endsWith('/process_waiver_batch')) {
      assert.equal(url.searchParams.get('select'), 'processed,prepare_timezone,prepare_day')
      return Response.json(batches++ === 0 ? [
        { processed: true }, { processed: true }, { processed: true }, { processed: true }, { processed: false },
      ] : [])
    }
    if (url.pathname.endsWith('/count_due_waiver_claims')) return Response.json(0)
    if (url.pathname.endsWith('/players')) return Response.json([{ id: 'player', display_name: 'Player' }])
    if (url.pathname.endsWith('/notification_outbox')) {
      assert.equal(request.method, 'POST')
      assert.equal(url.searchParams.get('on_conflict'), 'dedupe_key')
      assert.ok(request.headers.get('prefer')?.includes('resolution=ignore-duplicates'))
      const body = await request.json()
      queued.push(...(Array.isArray(body) ? body : [body]))
    }
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ timezone: 'America/New_York', date: '2026-11-20' }),
      headers: { 'x-internal-function-token': 'waiver-internal-test', 'content-type': 'application/json' },
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 4, rosterFloor: { leagues: [] } })
    assert.deepEqual(queued, [])
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('waiver processing runs the roster floor after the drain', async () => {
  const nativeFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input)
    const table = url.pathname.split('/').at(-1)!
    calls.push(table)
    if (table === 'process_waiver_batch') {
      return Response.json(calls.filter(call => call === table).length === 1 ? [{ processed: true }] : [])
    }
    if (table === 'count_due_waiver_claims') return Response.json(0)
    if (table === 'expire_waiver_wire_logs') return Response.json(0)
    if (table === 'process_roster_floor_service') return Response.json({ leagues: [] })
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ timezone: 'America/New_York', date: '2026-11-20' }),
      headers: { 'x-internal-function-token': 'waiver-internal-test', 'content-type': 'application/json' },
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 1, rosterFloor: { leagues: [] } })
    assert.ok(calls.includes('settle_waiver_runs'), 'the drain records its settlement')
    assert.ok(calls.indexOf('settle_waiver_runs') < calls.indexOf('process_roster_floor_service'), 'settlement precedes the floor')
    assert.equal(calls.at(-1), 'process_roster_floor_service')
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('a failed roster floor league fails the work item with its result', async () => {
  const nativeFetch = globalThis.fetch
  const nativeError = console.error
  let batches = 0
  console.error = () => {}
  globalThis.fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input)
    const table = url.pathname.split('/').at(-1)!
    if (table === 'process_waiver_batch') return Response.json(batches++ === 0 ? [{ processed: true }] : [])
    if (table === 'count_due_waiver_claims') return Response.json(0)
    if (table === 'expire_waiver_wire_logs') return Response.json(0)
    if (table === 'process_roster_floor_service') return Response.json({ leagues: [
      { status: 'completed', weekNumber: 1 },
      { status: 'failed', reason: 'boom' },
    ] })
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://localhost', { headers: { 'x-internal-function-token': 'waiver-internal-test' } }))
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { ok: false, processed: 1, rosterFloor: { leagues: [
      { status: 'completed' },
      { status: 'failed', reason: 'boom' },
    ] } })
  } finally { globalThis.fetch = nativeFetch; console.error = nativeError }
})

Deno.test('waiver batches and expiry do not depend on an Edge notification write', async () => {
  const nativeFetch = globalThis.fetch
  const nativeError = console.error
  const errors: unknown[][] = []
  let batches = 0
  let queued = 0
  let expired = false
  console.error = (...args) => { errors.push(args) }
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const table = url.pathname.split('/').at(-1)
    if (table === 'process_waiver_batch') {
      batches++
      return Response.json(batches > 2 ? [] : [{ claim_id: `claim-${batches}`, member_id: 'member', player_id: 'player',
        status: 'succeeded', processed: true }])
    }
    if (table === 'count_due_waiver_claims') return Response.json(0)
    if (table === 'players') return Response.json([{ id: 'player', display_name: 'Player' }])
    if (table === 'notification_outbox') {
      queued++
      return queued === 1 ? Response.json({ message: 'Queue unavailable' }, { status: 503 }) : Response.json([])
    }
    if (table === 'expire_waiver_wire_logs') { expired = true; return Response.json(1) }
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://edge.test/process-waivers', { method: 'POST',
      headers: { 'x-internal-function-token': 'waiver-internal-test' } }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 2, rosterFloor: { leagues: [] } })
    assert.equal(batches, 4)
    assert.equal(queued, 0)
    assert.equal(expired, true)
    assert.deepEqual(errors, [])
  } finally { globalThis.fetch = nativeFetch; console.error = nativeError }
})

Deno.test('waiver batches retry transaction contention before reporting failure', async () => {
  const nativeFetch = globalThis.fetch
  const nativeError = console.error
  let calls = 0
  globalThis.fetch = async input => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname.endsWith('/process_waiver_batch')) {
      calls++
      if (calls <= 2) return Response.json({ code: '55P03', message: 'canceling statement due to lock timeout' }, { status: 409 })
      return Response.json(calls === 3 ? [{ processed: true }] : [])
    }
    return Response.json(0)
  }
  console.error = () => {}
  try {
    const response = await handler(new Request('http://localhost', { headers: { 'x-internal-function-token': 'waiver-internal-test' } }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 1, rosterFloor: { leagues: [] } })
    assert.equal(calls, 5)
  } finally { globalThis.fetch = nativeFetch; console.error = nativeError }
})

for (const [code, expectedCalls] of [['42501', 1], ['55P03', 5]] as const) {
  Deno.test(`waiver failure ${code} stays bounded and visible`, async () => {
    const nativeFetch = globalThis.fetch
    const nativeError = console.error
    let calls = 0
    globalThis.fetch = async input => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname.endsWith('/process_waiver_batch')) {
        calls++
        return Response.json({ code, message: code === '42501' ? 'permission denied' : 'canceling statement due to lock timeout' }, { status: 409 })
      }
      throw new Error('A failed batch must stop before expiry work')
    }
    console.error = () => {}
    try {
      const response = await handler(new Request('http://localhost', { headers: { 'x-internal-function-token': 'waiver-internal-test' } }))
      assert.equal(response.status, 500)
      assert.equal(calls, expectedCalls)
    } finally { globalThis.fetch = nativeFetch; console.error = nativeError }
  })
}

// Requested order at each league's waiver midnight: last night's lock has ended, so Auto IR
// moves Out players first, then trades that waited on the lock, then waiver claims.
Deno.test('the nightly run moves Out players to IR and completes waiting trades before any claim', async () => {
  const nativeFetch = globalThis.fetch
  const calls: { name: string; body: unknown }[] = []
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const name = new URL(request.url).pathname.split('/').at(-1)!
    calls.push({ name, body: request.method === 'POST' ? await request.json().catch(() => null) : null })
    if (name === 'get_nightly_auto_ir_members') return Response.json([
      { league_id: 'league-a', league_season_id: 'season-a', member_id: 'kyle' },
      { league_id: 'league-a', league_season_id: 'season-a', member_id: 'rival' },
    ])
    if (name === 'auto_manage_ir_service') return Response.json({ moves: [], skipped: [], notices: [] })
    if (name === 'process_due_accepted_trades_atomic') return Response.json([
      { trade_id: 'trade-1', status: 'completed', error_code: null, error_message: null },
    ])
    if (name === 'process_waiver_batch') {
      const batch = calls.filter(call => call.name === name).length
      if (batch === 1) return Response.json([{ prepare_timezone: 'America/Los_Angeles', prepare_day: '2026-12-14' }])
      return Response.json(batch === 2 ? [{ processed: true }] : [])
    }
    if (name === 'count_due_waiver_claims') return Response.json(0)
    if (name === 'process_roster_floor_service') return Response.json({ leagues: [] })
    return Response.json(name === 'trades' ? null : [])
  }
  try {
    const response = await handler(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ timezone: 'America/Los_Angeles', date: '2026-12-14' }),
      headers: { 'x-internal-function-token': 'waiver-internal-test', 'content-type': 'application/json' },
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 1, rosterFloor: { leagues: [] } })
    const names = calls.map(call => call.name)
    const firstClaim = names.indexOf('process_waiver_batch', 1)
    assert.equal(names[0], 'process_waiver_batch')
    assert.equal((calls[0].body as Record<string, unknown>).p_timezone, 'America/Los_Angeles')
    assert.deepEqual(calls.filter(call => call.name === 'get_nightly_auto_ir_members').map(call => call.body),
      [{ p_timezone: 'America/Los_Angeles' }])
    assert.deepEqual(calls.filter(call => call.name === 'auto_manage_ir_service').map(call => call.body), [
      { p_league_id: 'league-a', p_league_season_id: 'season-a', p_member_id: 'kyle' },
      { p_league_id: 'league-a', p_league_season_id: 'season-a', p_member_id: 'rival' },
    ])
    assert.ok(names.lastIndexOf('auto_manage_ir_service') < names.indexOf('process_due_accepted_trades_atomic'), 'Auto IR precedes trades')
    assert.ok(names.indexOf('trades') > names.indexOf('process_due_accepted_trades_atomic'), 'a completed trade gets its league activation check')
    assert.ok(names.lastIndexOf('trades') < firstClaim, 'trades precede claims')
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test('claims still run when nightly Auto IR and trades fail', async () => {
  const nativeFetch = globalThis.fetch
  const nativeError = console.error
  const errors: unknown[][] = []
  console.error = (...args) => { errors.push(args) }
  let claims = 0
  globalThis.fetch = async input => {
    const name = new URL(input instanceof Request ? input.url : input).pathname.split('/').at(-1)!
    if (name === 'get_nightly_auto_ir_members') {
      return Response.json({ code: 'PGRST202', message: 'Could not find the function public.get_nightly_auto_ir_members' }, { status: 404 })
    }
    if (name === 'process_due_accepted_trades_atomic') return Response.json({ code: '57014', message: 'canceling statement due to statement timeout' }, { status: 500 })
    if (name === 'process_waiver_batch') {
      if (claims++ === 0) return Response.json([{ prepare_timezone: 'America/Los_Angeles', prepare_day: '2026-12-14' }])
      return Response.json(claims === 2 ? [{ processed: true }] : [])
    }
    if (name === 'count_due_waiver_claims') return Response.json(0)
    if (name === 'process_roster_floor_service') return Response.json({ leagues: [] })
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://localhost', {
      method: 'POST',
      body: JSON.stringify({ timezone: 'America/Los_Angeles', date: '2026-12-14' }),
      headers: { 'x-internal-function-token': 'waiver-internal-test', 'content-type': 'application/json' },
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, processed: 1, rosterFloor: { leagues: [] } })
    assert.deepEqual(errors.map(args => args[0]), [
      '[process-waivers] nightly Auto IR teams unavailable',
      '[process-waivers] nightly trades failed',
    ])
  } finally { globalThis.fetch = nativeFetch; console.error = nativeError }
})

Deno.test('a roster-floor drain prepares every due midnight before trades and rechecks between batches', async () => {
  const nativeFetch = globalThis.fetch
  const order: string[] = []
  const prepared: unknown[] = []
  const pacific = 'America/Los_Angeles', tijuana = 'America/Tijuana', honolulu = 'Pacific/Honolulu'
  const day = '2026-12-14'
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const name = new URL(request.url).pathname.split('/').at(-1)
    const args = await request.json().catch(() => ({}))
    if (name === 'process_waiver_batch') {
      assert.equal(args.p_timezone, undefined)
      prepared.push(args.p_prepared)
      const zones = prepared.length === 1 ? [pacific, tijuana] : prepared.length === 3 ? [honolulu] : []
      if (zones.length) return Response.json(zones.map(prepare_timezone => ({ prepare_timezone, prepare_day: day })))
      if (prepared.length > 4) return Response.json([])
      order.push('claims')
      return Response.json([{ processed: true }])
    }
    if (name === 'get_nightly_auto_ir_members') return Response.json([
      { league_id: args.p_timezone, league_season_id: 'season', member_id: 'team' },
    ])
    if (name === 'auto_manage_ir_service') order.push(args.p_league_id)
    if (name === 'process_due_accepted_trades_atomic') order.push('trades')
    if (name === 'count_due_waiver_claims') return Response.json(0)
    if (name === 'settle_latest_waiver_runs' || name === 'process_roster_floor_service') order.push(name)
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://localhost', {
      method: 'POST', headers: { 'x-internal-function-token': 'waiver-internal-test' },
      body: JSON.stringify({ leagueId: 'floor', weekEnd: day }),
    }))
    assert.equal(response.status, 200)
    assert.equal((await response.json()).processed, 2)
    assert.deepEqual(order, [pacific, tijuana, 'trades', 'claims', honolulu, 'trades', 'claims',
      'settle_latest_waiver_runs', 'process_roster_floor_service'])
    const first = { [pacific]: day, [tijuana]: day }
    const all = { ...first, [honolulu]: day }
    assert.deepEqual(prepared, [{}, first, first, all, all, all])
  } finally { globalThis.fetch = nativeFetch }
})
