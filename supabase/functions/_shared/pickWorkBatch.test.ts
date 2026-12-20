import assert from 'node:assert/strict'
import { repriceLeagueHistory, UnsupportedPickLeagueError,
  type PickWorkBudget, type RefreshSummary } from './pickPredictionWork.ts'
import { runBoundedPickBatch, startPickWorker, type PickWorkerRuntime, type PickWorkUnit } from './pickWorkBatch.ts'

const league = '10000000-0000-0000-0000-000000000001'
const unit = (id: number, kind: PickWorkUnit['kind'] = 'pick-slot-projections'): PickWorkUnit => ({
  id, kind, league_id: league, payload: { leagueId: league, day: '2093-01-01' },
})
const empty: RefreshSummary = { updated: 0, projected: 0, priced: 0, bytes: 0 }
// Node reports CPU microseconds. These explicit values isolate admission from variable processor load.
const measuredRuntime: PickWorkerRuntime = {
  cpuUsage: previous => previous ? { user: 500, system: 0 } : { user: 1_000, system: 500 },
  now: () => 0,
}
// The real API probe returned this same zero/zero object during 75 ms of actual CPU work.
const unavailableRuntime: PickWorkerRuntime = { cpuUsage: () => ({ user: 0, system: 0 }), now: () => 0 }
const cpuUnavailableBudget: PickWorkBudget = { canContinue: () => false, cpuAvailable: () => false, hasWallHeadroom: () => true }

// PANC-61 part 2: an already-spent invocation must persist its history cursor before reading or pricing another page.
Deno.test('history publishes a continuation before reading when its invocation has no budget', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const result = await repriceLeagueHistory(async (name, args = {}) => {
    calls.push({ name, args })
    if (name === 'continue_pick_history') return 99
    throw new Error(`No history read is affordable: ${name}`)
  }, league, 'source-a', 42, null, { ...cpuUnavailableBudget, cpuAvailable: () => true })
  assert.equal(result.continued, true)
  assert.deepEqual(calls, [{ name: 'continue_pick_history', args: { p_work_id: 42, p_after: null, p_source_version: 'source-a', p_stage: 'history', p_retries: 0 } }])
})

// PANC-61 part 2: six small units are a ceiling, and every child finishes under the parent's queue lease.
Deno.test('bounded batches stop after six units and finish every attached item', async () => {
  let next = 43
  const calls: string[] = []
  const outcomes: Record<string, unknown>[] = []
  const result = await runBoundedPickBatch(async (name, args = {}) => {
    calls.push(name)
    if (name === 'claim_pick_work_batch') return unit(next++)
    if (name === 'record_pick_work_outcome' || name === 'finish_pick_batch_item') {
      outcomes.push(args)
      return name === 'finish_pick_batch_item' ? true : null
    }
    throw new Error(`Unexpected RPC: ${name}`)
  }, 42, unit(42), async () => empty, measuredRuntime)
  assert.equal(next, 48)
  assert.equal(result.processed, 6)
  assert.equal(calls.filter(name => name === 'finish_pick_batch_item').length, 5)
  assert.equal(calls.filter(name => name === 'claim_pick_work_batch').length, 5)
  // Half a millisecond is a positive measurement; rounding must not turn it into a false zero.
  assert.ok(outcomes.every(args => args.p_cpu_ms === 1))
})

// PANC-67: native delta readings keep their nonzero process baseline and stop above 400 ms.
Deno.test('a reused CPU baseline uses the native delta and the 400 ms cutoff', async () => {
  let microseconds = 300_000
  const runtime: PickWorkerRuntime = {
    cpuUsage: previous => previous
      ? { user: microseconds - previous.user, system: -previous.system }
      : { user: microseconds, system: 0 },
    now: () => 0,
  }
  const outcomes: Record<string, unknown>[] = []
  let claims = 0
  const result = await runBoundedPickBatch(async (name, args = {}) => {
    if (name === 'record_pick_work_outcome' || name === 'finish_pick_batch_item') {
      outcomes.push(args)
      return name === 'finish_pick_batch_item' ? true : null
    }
    if (name === 'claim_pick_work_batch') { claims++; return unit(43) }
    throw new Error(`Unexpected RPC: ${name}`)
  }, 42, unit(42), async current => {
    microseconds += current.id === 42 ? 399_999 : 2
    return { ...empty, updated: 1 }
  }, runtime)
  assert.equal(result.processed, 2)
  assert.equal(claims, 1)
  assert.equal(outcomes[0].p_cpu_ms, 400)
  assert.equal(outcomes[1].p_cpu_ms, 1)
})

// PANC-67's approved fallback: the known zero-returning clock cannot budget another league or measure CPU.
Deno.test('unavailable CPU records null and stops before claiming another league', async () => {
  const outcomes: Record<string, unknown>[] = []
  let claims = 0
  const result = await runBoundedPickBatch(async (name, args = {}) => {
    if (name === 'record_pick_work_outcome' || name === 'finish_pick_batch_item') {
      outcomes.push(args)
      return name === 'finish_pick_batch_item' ? true : null
    }
    if (name === 'claim_pick_work_batch') { claims++; return unit(43) }
    throw new Error(`Unexpected RPC: ${name}`)
  }, 42, unit(42), async () => ({ ...empty, updated: 1 }), unavailableRuntime)
  assert.equal(result.processed, 1)
  assert.equal(result.updated, 1)
  assert.equal(claims, 0)
  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0].p_cpu_ms, null)
})

// PANC-61 part 2: an unsupported dimension is recorded against only its own unit; ordinary failures still propagate.
Deno.test('an unsupported unit does not prevent the next queued unit or get reported as a lease failure', async () => {
  const outcomes: Record<string, unknown>[] = []
  let claimed = false
  const result = await runBoundedPickBatch(async (name, args = {}) => {
    if (name === 'record_pick_work_outcome' || name === 'finish_pick_batch_item') {
      outcomes.push(args)
      return name === 'finish_pick_batch_item' ? true : null
    }
    if (name === 'claim_pick_work_batch') {
      if (claimed) return null
      claimed = true
      return unit(43, 'pick-predictions')
    }
    throw new Error(`Unexpected RPC: ${name}`)
  }, 42, unit(42), async current => {
    if (current.id === 42) throw new UnsupportedPickLeagueError('Unsupported fixture dimensions')
    return { ...empty, updated: 1 }
  }, measuredRuntime)
  assert.equal(result.processed, 2)
  assert.equal(result.unsupported, 1)
  assert.equal(result.updated, 1)
  assert.equal(outcomes[0].p_unsupported, 'Unsupported fixture dimensions')
  assert.equal(outcomes[0].p_error, null)
  assert.equal(outcomes[1].p_unsupported, null)
})

// PANC-67's fallback prices one existing history page, then durably stops instead of trusting the zero clock.
Deno.test('unavailable CPU allows one 128-pick history stage before continuation', async () => {
  const source = JSON.parse(Deno.readTextFileSync(new URL('../../../tests/fixtures/pick-slot-input.json', import.meta.url)))
  const after = source.picks[0].id as string
  const pick = { ...source.picks[1], draftYear: source.picks[1].year, slot: 1, slotOdds: null, slotProjectedAt: source.readAt,
    bands: { early: 750.1, mid: 496.7, late: 391.4 } }
  const page = { ...source, sourceVersion: 'fixture', teamCount: source.teams.length, picks: [pick], nextCursor: pick.id as string, hasMore: true }
  const calls: string[] = []
  const result = await repriceLeagueHistory(async (name, args = {}) => {
    calls.push(name)
    if (name === 'get_pick_prediction_page') {
      assert.deepEqual(args, { p_league_id: league, p_after: after, p_limit: 128 })
      return page
    }
    if (name === 'save_pick_price_page') {
      assert.equal(args.p_work_id, 42)
      assert.equal(args.p_source_version, 'fixture')
      assert.equal((args.p_price_rows as unknown[]).length, 1)
      return { updated: 1 }
    }
    if (name === 'continue_pick_history') {
      assert.deepEqual(args, { p_work_id: 42, p_after: pick.id, p_source_version: 'fixture', p_stage: 'history', p_retries: 0 })
      return 99
    }
    throw new Error(`A second history page is not permitted: ${name}`)
  }, league, 'fixture', 42, after, cpuUnavailableBudget)
  assert.equal(result.continued, true)
  assert.deepEqual(calls, ['get_pick_prediction_page', 'save_pick_price_page', 'continue_pick_history'])
})

// A history page replay whose successor already completed returns no runnable handoff and must finish as success,
// not as continued work, so the verified source coverage stands.
Deno.test('a completed history replay finishes without reporting continued work', async () => {
  const calls: string[] = []
  const result = await repriceLeagueHistory(async (name) => {
    calls.push(name)
    if (name === 'continue_pick_history') return null
    throw new Error(`Unexpected RPC: ${name}`)
  }, league, 'fixture', 42, null, { ...cpuUnavailableBudget, hasWallHeadroom: () => false })
  assert.equal(result.continued, undefined)
  assert.deepEqual(calls, ['continue_pick_history'])
})

// The one-page exception does not let an unavailable CPU reading bypass the separate wall-time limit.
Deno.test('unavailable CPU cannot read history after the wall headroom is spent', async () => {
  const calls: string[] = []
  const result = await repriceLeagueHistory(async (name, args = {}) => {
    calls.push(name)
    if (name === 'continue_pick_history') {
      assert.deepEqual(args, { p_work_id: 42, p_after: null, p_source_version: 'fixture', p_stage: 'history', p_retries: 0 })
      return 99
    }
    throw new Error(`Spent wall time must not read another page: ${name}`)
  }, league, 'fixture', 42, null, { ...cpuUnavailableBudget, hasWallHeadroom: () => false })
  assert.equal(result.continued, true)
  assert.deepEqual(calls, ['continue_pick_history'])
})

// PANC-67: a stale history page under an unavailable reading yields with its retry count carried, and the
// three-attempt bound holds across the new queue unit instead of resetting.
Deno.test('unavailable history retries carry their spent count across yields', async () => {
  const page = { sourceVersion: 'fixture', nextCursor: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', hasMore: true,
    readAt: '2026-12-17T10:00:00+00:00', membership: 'm', picks: [] }
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const result = await repriceLeagueHistory(async (name, args = {}) => {
    calls.push({ name, args })
    if (name === 'get_pick_prediction_page') return page
    if (name === 'save_pick_price_page') return { updated: 0, priced: 0, stale: 'membership' }
    if (name === 'continue_pick_history') return 99
    throw new Error(`Unexpected RPC: ${name}`)
  }, league, 'fixture', 42, null, cpuUnavailableBudget, 1)
  assert.equal(result.continued, true)
  assert.deepEqual(calls.map(call => call.name), ['get_pick_prediction_page', 'save_pick_price_page', 'continue_pick_history'])
  assert.deepEqual(calls[2].args, { p_work_id: 42, p_after: null, p_source_version: 'fixture',
    p_stage: 'history', p_retries: 2 })
  await assert.rejects(() => repriceLeagueHistory(async (name) => {
    if (name === 'get_pick_prediction_page') return page
    if (name === 'save_pick_price_page') return { updated: 0, priced: 0, stale: 'membership' }
    throw new Error(`Unexpected RPC: ${name}`)
  }, league, 'fixture', 42, null, cpuUnavailableBudget, 2), /Historical pick prices stayed stale/)
})

// PANC-67 approved fallback: cold and reused daily/source invocations both stop after one unit with NULL CPU.
Deno.test('unavailable CPU fallback covers cold and reused daily and source invocations', async () => {
  for (const kind of ['pick-slot-projections', 'pick-predictions'] as const) {
    for (let invocation = 0; invocation < 2; invocation++) {
      const outcomes: Record<string, unknown>[] = []
      let claims = 0
      // A reused worker begins with nonzero accumulated process CPU; zero delta still means unavailable.
      let total = invocation === 0 ? 0 : 250_000
      const runtime: PickWorkerRuntime = {
        cpuUsage: previous => previous ? { user: total - previous.user, system: 0 } : { user: total, system: 0 },
        now: () => 0,
      }
      const start = startPickWorker(runtime)
      const result = await runBoundedPickBatch(async (name, args = {}) => {
        if (name === 'record_pick_work_outcome' || name === 'finish_pick_batch_item') { outcomes.push(args); return true }
        if (name === 'claim_pick_work_batch') { claims++; return unit(43, kind) }
        throw new Error(`Unexpected RPC: ${name}`)
      }, 42, unit(42, kind), async () => ({ updated: 1, projected: 0, priced: 1, bytes: 4 }),
        start.runtime, start.startedAt, start.cpu)
      assert.equal(result.processed, 1)
      assert.equal(result.updated, 1)
      assert.equal(claims, 0)
      assert.equal(outcomes.length, 1)
      assert.equal(outcomes[0].p_cpu_ms, null)
      assert.equal(outcomes[0].p_error, null)
    }
  }
})

// PANC-67: work admitted before the ceiling is rechecked after a slow claim; the untouched child returns to
// due work without spending an attempt or recording a failure.
Deno.test('a slow claim past the approved wall ceiling defers the claimed child without charging failure', async () => {
  let calls = 0
  let now = 0
  const runtime: PickWorkerRuntime = { cpuUsage: previous => previous ? { user: 500, system: 0 } : { user: 1_000, system: 0 }, now: () => now }
  const callsLog: { name: string; args: Record<string, unknown> }[] = []
  const result = await runBoundedPickBatch(async (name, args = {}) => {
    callsLog.push({ name, args })
    if (name === 'record_pick_work_outcome') return null
    if (name === 'claim_pick_work_batch') { now = 16_000; return unit(43) }
    if (name === 'defer_pick_batch_item') return true
    throw new Error(`Unexpected RPC: ${name}`)
  }, 42, unit(42), async () => { calls++; return empty }, runtime)
  assert.equal(calls, 1)
  assert.equal(result.processed, 1)
  assert.deepEqual(callsLog.map(call => call.name), ['record_pick_work_outcome', 'claim_pick_work_batch', 'defer_pick_batch_item'])
  assert.deepEqual(callsLog[2].args, { p_work_id: 43, p_parent_work_id: 42 })
})
