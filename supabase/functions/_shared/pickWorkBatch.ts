import nodeProcess from 'node:process'
import { UnsupportedPickLeagueError, type PickWorkBudget, type PickWorkUnit, type RefreshSummary, type Rpc } from './pickPredictionWork.ts'

export type { PickWorkUnit } from './pickPredictionWork.ts'
type Totals = { updated: number; projected: number; priced: number; processed: number; continued: number; unsupported: number; stale: number }
export type PickCpuSample = { user: number; system: number }
export type PickWorkerRuntime = {
  cpuUsage: (previous?: PickCpuSample) => PickCpuSample
  now: () => number
}
const nativeRuntime: PickWorkerRuntime = {
  cpuUsage: previous => nodeProcess.cpuUsage(previous),
  now: () => performance.now(),
}
export type PickWorkerStart = { runtime: PickWorkerRuntime; cpu: PickCpuSample; startedAt: number }
export function startPickWorker(runtime: PickWorkerRuntime = nativeRuntime): PickWorkerStart {
  return { runtime, cpu: runtime.cpuUsage(), startedAt: runtime.now() }
}
const emptySummary = (): RefreshSummary => ({ updated: 0, projected: 0, priced: 0, bytes: 0 })
const cpuMs = (start: PickCpuSample, runtime: PickWorkerRuntime) => {
  // process.cpuUsage(previous) already returns elapsed CPU; subtracting the baseline again undercounts reused workers.
  const used = runtime.cpuUsage(start)
  const micros = used.user + used.system
  return Number.isFinite(micros) && micros > 0 ? micros / 1000 : null
}

// Six is only an admission ceiling. Without a positive, supported CPU reading, admit no additional unit or page.
export async function runBoundedPickBatch(rpc: Rpc, parentWorkId: number, initial: PickWorkUnit,
  process: (unit: PickWorkUnit, budget: PickWorkBudget) => Promise<RefreshSummary>,
  runtime: PickWorkerRuntime = nativeRuntime, startedAt?: number, startedCpu?: PickCpuSample): Promise<Totals> {
  const invocationCpu = startedCpu ?? runtime.cpuUsage()
  const invocationStarted = startedAt ?? runtime.now()
  const totals: Totals = { updated: 0, projected: 0, priced: 0, processed: 0, continued: 0, unsupported: 0, stale: 0 }
  const cpuAvailable = () => cpuMs(invocationCpu, runtime) !== null
  const elapsed = () => runtime.now() - invocationStarted
  const hasWallHeadroom = () => elapsed() < 9_000
  const withinLimits = () => {
    const measured = cpuMs(invocationCpu, runtime)
    return elapsed() < 15_000 && (measured === null || measured < 750)
  }
  const budget: PickWorkBudget = {
    cpuAvailable, hasWallHeadroom, withinLimits,
    canContinue: () => {
      const measured = cpuMs(invocationCpu, runtime)
      return measured !== null && measured < 400 && hasWallHeadroom()
    },
  }
  let unit: PickWorkUnit | null = initial
  while (unit) {
    const current = unit
    const started = runtime.now(), cpu = runtime.cpuUsage()
    let summary = emptySummary(), error: unknown = null, unsupported: string | null = null
    try {
      summary = await process(current, budget)
    } catch (caught) {
      if (caught instanceof UnsupportedPickLeagueError) unsupported = caught.message
      else error = caught
    }
    const duration_ms = Math.max(0, Math.round(runtime.now() - started))
    const measuredCpu = cpuMs(cpu, runtime)
    const args = {
      p_work_id: current.id, p_updated: summary.updated, p_bytes: summary.bytes,
      p_duration_ms: duration_ms, p_cpu_ms: measuredCpu === null ? null : Math.ceil(measuredCpu),
      p_stale: summary.stale ?? null, p_unsupported: unsupported,
      p_error: error instanceof Error ? error.message : error ? String(error) : null,
      p_priced: summary.priced, p_continued: summary.continued === true,
    }
    if (current.id === parentWorkId) {
      await rpc('record_pick_work_outcome', args)
    } else {
      const finished = await rpc('finish_pick_batch_item', { ...args, p_parent_work_id: parentWorkId })
      if (finished !== true) throw new Error('Pick batch lease is no longer current')
    }
    totals.updated += summary.updated
    totals.projected += summary.projected
    totals.priced += summary.priced
    totals.processed += 1
    totals.continued += Number(summary.continued === true)
    totals.unsupported += Number(unsupported !== null)
    totals.stale += Number(summary.stale != null)
    if (current.id === parentWorkId && error) throw error
    if (totals.processed >= 6 || !budget.canContinue()) break
    const claimed = await rpc('claim_pick_work_batch', { p_work_id: parentWorkId }) as PickWorkUnit | null
    if (claimed?.id && (!withinLimits() || !budget.canContinue())) {
      // A slow claim must not spend an attempt or record a failure: return the untouched child to due work.
      const deferred = await rpc('defer_pick_batch_item', { p_work_id: claimed.id, p_parent_work_id: parentWorkId })
      if (deferred !== true) throw new Error('Pick batch lease is no longer current')
      break
    }
    unit = claimed?.id ? claimed : null
  }
  return totals
}
