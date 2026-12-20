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
export type PickWorkerStart = { runtime: PickWorkerRuntime; cpu: PickCpuSample | null; startedAt: number }
export function startPickWorker(runtime: PickWorkerRuntime = nativeRuntime): PickWorkerStart {
  let cpu: PickCpuSample | null = null
  try { cpu = runtime.cpuUsage() } catch { cpu = null }
  return { runtime, cpu, startedAt: runtime.now() }
}
const emptySummary = (): RefreshSummary => ({ updated: 0, projected: 0, priced: 0, bytes: 0 })
const readCpuMs = (start: PickCpuSample, runtime: PickWorkerRuntime): number | null => {
  try {
    // process.cpuUsage(previous) already returns elapsed CPU; subtracting the baseline again undercounts reused workers.
    const used = runtime.cpuUsage(start)
    if (!used || !Number.isFinite(used.user) || !Number.isFinite(used.system)) return null
    const micros = used.user + used.system
    return micros > 0 ? micros / 1000 : null
  } catch {
    return null
  }
}

// Six is only an admission ceiling. Without a positive, supported CPU reading, admit no additional unit or page.
export async function runBoundedPickBatch(rpc: Rpc, parentWorkId: number, initial: PickWorkUnit,
  process: (unit: PickWorkUnit, budget: PickWorkBudget) => Promise<RefreshSummary>,
  runtime: PickWorkerRuntime = nativeRuntime, startedAt?: number, startedCpu?: PickCpuSample | null): Promise<Totals> {
  let latched = false
  let invocationCpu: PickCpuSample | null = startedCpu ?? null
  if (invocationCpu === null) {
    try { invocationCpu = runtime.cpuUsage() } catch { latched = true }
  }
  if (invocationCpu === null) latched = true
  if (latched) invocationCpu = null
  const invocationStarted = startedAt ?? runtime.now()
  const totals: Totals = { updated: 0, projected: 0, priced: 0, processed: 0, continued: 0, unsupported: 0, stale: 0 }
  const cumulativeCpu = (): number | null => {
    if (latched || invocationCpu === null) return null
    const measured = readCpuMs(invocationCpu, runtime)
    if (measured === null) latched = true
    return measured
  }
  const cpuAvailable = () => cumulativeCpu() !== null
  const elapsed = () => runtime.now() - invocationStarted
  const hasWallHeadroom = () => elapsed() < 9_000
  const withinLimits = () => {
    const measured = cumulativeCpu()
    return elapsed() < 15_000 && (measured === null || measured < 750)
  }
  const budget: PickWorkBudget = {
    cpuAvailable, hasWallHeadroom, withinLimits,
    canContinue: () => {
      const measured = cumulativeCpu()
      return measured !== null && measured < 400 && hasWallHeadroom()
    },
  }
  let unit: PickWorkUnit | null = initial
  while (unit) {
    const current = unit
    const started = runtime.now()
    let cpu: PickCpuSample | null = null
    if (!latched) {
      try { cpu = runtime.cpuUsage() } catch { latched = true }
    }
    let summary = emptySummary(), error: unknown = null, unsupported: string | null = null
    let unsupportedRevision: number | null = null
    try {
      summary = await process(current, budget)
    } catch (caught) {
      if (caught instanceof UnsupportedPickLeagueError) {
        unsupported = caught.message
        unsupportedRevision = caught.revision
      } else error = caught
    }
    const duration_ms = Math.max(0, Math.round(runtime.now() - started))
    const measuredCpu = latched || cpu === null ? null : readCpuMs(cpu, runtime)
    if (measuredCpu === null) latched = true
    const args = {
      p_work_id: current.id, p_updated: summary.updated, p_bytes: summary.bytes,
      p_duration_ms: duration_ms, p_cpu_ms: measuredCpu === null ? null : Math.ceil(measuredCpu),
      p_stale: summary.stale ?? null, p_unsupported: unsupported,
      p_error: error instanceof Error ? error.message : error ? String(error) : null,
      p_priced: summary.priced, p_continued: summary.continued === true,
      p_unsupported_revision: unsupportedRevision,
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
