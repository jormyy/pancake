import assert from 'node:assert/strict'

const trade = '11111111-1111-4111-8111-111111111111'
const member = '22222222-2222-4222-8222-222222222222'
const other = '33333333-3333-4333-8333-333333333333'
let attached = false
let inputCalls = 0
let quoteCalls = 0
let inputFailures: string[] = []
let quoteFailures: string[] = []
const reanalysisIds = Array.from({ length: 27 }, (_, index) => `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`)
const reanalyzed = new Set<string>()
let batchCalls = 0
let lastBatchArgs: Record<string, unknown> | null = null
let lastQueueArgs: Record<string, unknown> | null = null
let lastInputTrade: string | null = null
let queueCalls = 0
let failSaveTarget: string | null = null
let withdrawnTarget: string | null = null
let queueExhausted = false
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async req => {
  const path = new URL(req.url).pathname
  if (path === '/rest/v1/trade_estimates') return Response.json({ quote_id: attached ? trade : null })
  if (path === '/rest/v1/trades') return Response.json({ proposer_member_id: member })
  if (path === '/rest/v1/league_members') return Response.json({ user_id: member })
  if (path.endsWith('/get_trade_estimate_reanalysis_batch')) { batchCalls++; lastBatchArgs = await req.json(); return Response.json(reanalysisIds.filter(id => !reanalyzed.has(id)).slice(0, 25)) }
  if (path.endsWith('/queue_trade_estimate_reanalysis')) {
    queueCalls++
    lastQueueArgs = await req.json()
    return Response.json(queueExhausted ? -1 : (reanalyzed.size < reanalysisIds.length ? 1 : 0))
  }
  if (path.endsWith('/save_trade_estimate_reanalysis')) {
    const body = await req.json()
    if (body.p_trade_id === failSaveTarget) return Response.json({ message: 'reanalysis save failed' }, { status: 500 })
    assert.equal(body.p_inputs.revaluationTradeId, body.p_trade_id)
    assert.equal(body.p_analysis.teams.length, 2)
    reanalyzed.add(body.p_trade_id)
    return Response.json(body.p_trade_id)
  }
  if (path.endsWith('/get_trade_revaluation_inputs') || path.endsWith('/get_trade_estimate_reanalysis_inputs')) {
    const body = await req.json()
    lastInputTrade = body.p_trade_id
    inputCalls++
    if (body.p_trade_id === withdrawnTarget) return Response.json(null)
    const failure = inputFailures.shift()
    if (failure) return Response.json({ code: failure, message: 'Trade inputs changed. Retry.' }, { status: 409 })
    if (reanalyzed.has(body.p_trade_id)) return Response.json(null)
    return Response.json({ leagueId: trade, seasonId: trade, seasonYear: 2027, teams: 2, rosterSize: 20,
      scoringSettings: { points: 1 }, faabBudget: 100, players: [], replacementPlayers: [], picks: [],
      balances: [{ memberId: member, balance: 100 }, { memberId: other, balance: 100 }],
      terms: [{ fromMemberId: member, toMemberId: other, faabAmount: 1 },
        { fromMemberId: other, toMemberId: member, faabAmount: 1 }],
      revaluationTradeId: body.p_trade_id ?? trade, inputVersion: 'fixture', observedAt: new Date().toISOString() })
  }
  if (path.endsWith('/save_trade_estimate_quote')) {
    quoteCalls++
    const code = quoteFailures.shift()
    if (code) return Response.json({ code, message: code === '42501' ? 'permission denied' : 'canceling statement due to lock timeout' }, { status: 409 })
    const body = await req.json()
    assert.equal(body.p_inputs.submittedTradeId, trade)
    assert.equal(body.p_inputs.revaluationTradeId, undefined)
    assert.equal(body.p_analysis.teams.length, 2)
    attached = true
    return Response.json({ id: trade })
  }
  throw new Error(`Unexpected request: ${path}`)
})
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test')
const { handleTradeEstimateWork } = await import('./tradeEstimateWork.ts')

Deno.test('estimate work rejects a public request', async () => {
  const response = await handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST' }))
  assert.equal(response.status, 401)
  assert.equal(inputCalls, 0)
})

Deno.test('estimate work runs after submission and safely replays', async () => {
  const request = () => new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json' }, body: JSON.stringify({ tradeId: trade }) })
  assert.equal((await handleTradeEstimateWork(request())).status, 200)
  assert.equal((await handleTradeEstimateWork(request())).status, 200)
  assert.equal(inputCalls, 1)
})

Deno.test('reanalysis finishes bounded batches and repeats without new snapshots', async () => {
  const request = () => new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6' }) })
  assert.deepEqual(await (await handleTradeEstimateWork(request())).json(), { ok: true, updated: 25, queued: true })
  assert.deepEqual(await (await handleTradeEstimateWork(request())).json(), { ok: true, updated: 2, queued: false })
  assert.deepEqual(await (await handleTradeEstimateWork(request())).json(), { ok: true, updated: 0, queued: false })
  assert.equal(reanalyzed.size, 27)
})

Deno.test('reanalysis honors a target work item and excludes its running caller', async () => {
  const target = '66666666-6666-4666-8666-666666666666'
  const batches = batchCalls, inputs = inputCalls
  const response = await handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json', 'x-pancake-work-id': '77' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6', runVersion: 'target-run', targetTradeId: target }) }))
  assert.equal(response.status, 200)
  assert.equal(await response.json().then(body => body.updated), 1)
  assert.equal(batchCalls, batches)
  assert.equal(inputCalls - inputs, 1)
  assert.equal(lastInputTrade, target)
  assert.deepEqual(lastQueueArgs, { p_run: 'target-run', p_exclude_work_id: 77, p_after: target })
})

Deno.test('reanalysis batch forwards its cursor and ignores a stale single target', async () => {
  const target = '12121212-1212-4212-8212-121212121212'
  const cursor = '13131313-1313-4313-8313-131313131313'
  const calls = queueCalls, inputs = inputCalls
  const response = await handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json', 'x-pancake-work-id': '120' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6', runVersion: 'batch-cursor-run',
      targetTradeId: target, afterTradeId: cursor, reanalysisBatch: true }) }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, updated: 0, queued: false })
  assert.equal(inputCalls, inputs)
  assert.equal(queueCalls - calls, 1)
  assert.deepEqual(lastBatchArgs, { p_run: 'batch-cursor-run', p_after: cursor })
  assert.equal(lastQueueArgs?.p_run, 'batch-cursor-run')
  assert.equal(lastQueueArgs?.p_exclude_work_id, 120)
})

Deno.test('reanalysis skips withdrawn targets and still queues the next target', async () => {
  const target = '77777777-7777-4777-8777-777777777777'
  withdrawnTarget = target
  const calls = queueCalls, inputs = inputCalls
  const response = await handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json', 'x-pancake-work-id': '88' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6', runVersion: 'withdrawn-run', targetTradeId: target }) }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).updated, 0)
  assert.equal(inputCalls - inputs, 1)
  assert.equal(queueCalls - calls, 1)
  assert.deepEqual(lastQueueArgs, { p_run: 'withdrawn-run', p_exclude_work_id: 88, p_after: target })
  withdrawnTarget = null
})

Deno.test('reanalysis leaves transient failure to the original item retry owner', async () => {
  const target = '88888888-8888-4888-8888-888888888888'
  failSaveTarget = target
  const calls = queueCalls
  await assert.rejects(() => handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json', 'x-pancake-work-id': '99' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6', runVersion: 'failure-run', targetTradeId: target }) })),
    /reanalysis save failed/)
  assert.equal(queueCalls - calls, 0)
  failSaveTarget = null
})

Deno.test('reanalysis surfaces durable exhaustion when the queue returns minus one', async () => {
  const target = '99999999-9999-4999-8999-999999999999'
  queueExhausted = true
  const calls = queueCalls
  await assert.rejects(() => handleTradeEstimateWork(new Request('http://localhost/trades/estimate-work', { method: 'POST',
    headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json', 'x-pancake-work-id': '100' },
    body: JSON.stringify({ reanalysisVersion: 'onenumber-trade-curve-v6', runVersion: 'exhausted-run', targetTradeId: target }) })),
    /Trade re-analysis recovery is exhausted/)
  assert.equal(queueCalls - calls, 1)
  assert.deepEqual(lastQueueArgs, { p_run: 'exhausted-run', p_exclude_work_id: 100, p_after: target })
  queueExhausted = false
})

const estimateRequest = () => new Request('http://localhost/trades/estimate-work', { method: 'POST',
  headers: { 'x-internal-function-token': 'test', 'content-type': 'application/json' }, body: JSON.stringify({ tradeId: trade }) })

Deno.test('submitted estimate retries transient quote publication failures', async () => {
  attached = false
  quoteFailures = ['55P03', '40P01', '40001']
  const before = quoteCalls
  assert.equal((await handleTradeEstimateWork(estimateRequest())).status, 200)
  assert.equal(quoteCalls - before, 4)
  assert.equal(attached, true)
})

Deno.test('submitted estimate preserves permission failures without retrying', async () => {
  attached = false
  quoteFailures = ['42501']
  const before = quoteCalls
  await assert.rejects(() => handleTradeEstimateWork(estimateRequest()), /permission denied/)
  assert.equal(quoteCalls - before, 1)
  assert.equal(attached, false)
})

Deno.test('submitted estimate exposes contention after its retry bound', async () => {
  attached = false
  quoteFailures = Array(6).fill('55P03')
  const before = quoteCalls
  await assert.rejects(() => handleTradeEstimateWork(estimateRequest()), /lock timeout/)
  assert.equal(quoteCalls - before, 5)
  assert.equal(attached, false)
  quoteFailures = []
})

Deno.test('submitted estimate reloads inputs after a concurrent official change', async () => {
  attached = false
  inputFailures = ['40001']
  const before = inputCalls
  assert.equal((await handleTradeEstimateWork(estimateRequest())).status, 200)
  assert.equal(inputCalls - before, 2)
  assert.equal(attached, true)
})

Deno.test({ name: 'estimate worker server closes', sanitizeOps: false, sanitizeResources: false, fn: () => server.shutdown() })
