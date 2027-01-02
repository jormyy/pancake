import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { refreshPickWorkUnit } from '../_shared/pickPredictionWork.ts'
import { releaseSlotScratch } from '../_shared/projectedSlots.ts'
import { runBoundedPickBatch, startPickWorker, type PickWorkerRuntime, type PickWorkUnit } from '../_shared/pickWorkBatch.ts'

type Result = { data: unknown; error: unknown }
type SlotWorkResult = { queued?: number; alerts?: number; projected: number; valued: number; updated: number;
  processed?: number; continued?: number; unsupported?: number; stale?: number }
const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const result: Result = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<Result>)(name, args)
  if (result.error) throw result.error
  return result.data
}

function workId(request: Request): number | null {
  const value = request.headers.get('x-pancake-work-id')
  return value && /^[1-9]\d*$/.test(value) ? Number(value) : null
}

export async function handlePickSlotProjectionWork(request: Request, runtime?: PickWorkerRuntime): Promise<Response> {
  const workerStart = startPickWorker(runtime)
  const authError = requireInternalFunctionAuth(request)
  if (authError) return authError
  return runEdgeInvocation('api/picks/slot-projections-work', request, async () => {
    const body = await request.json()
    const result = await recordSyncRun<SlotWorkResult>('project-pick-slots', async () => {
      const leagueId = typeof body.leagueId === 'string' ? body.leagueId : null
      if (!leagueId) {
        const queued = Number(await rpc('enqueue_pick_slot_projections'))
        const alerts = Number(await rpc('record_pick_coverage_alerts'))
        return { result: { queued, alerts, projected: 0, valued: 0, updated: 0 }, rowsAffected: queued }
      }
      const id = workId(request)
      if (id == null) throw new Error('Daily pick work needs its queue lease')
      const unit: PickWorkUnit = { id, kind: 'pick-slot-projections', league_id: leagueId, payload: body }
      const totals = await runBoundedPickBatch(rpc, id, unit,
        (current, budget) => refreshPickWorkUnit(rpc, current, null, budget), workerStart.runtime, workerStart.startedAt, workerStart.cpu)
        .finally(releaseSlotScratch)
      return { result: { projected: totals.projected, valued: totals.priced, updated: totals.updated,
        processed: totals.processed, continued: totals.continued, unsupported: totals.unsupported, stale: totals.stale },
        rowsAffected: totals.updated }
    }, request)
    return Response.json({ ok: true, result })
  })
}
