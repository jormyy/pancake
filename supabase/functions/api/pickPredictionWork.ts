import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { refreshPickWorkUnit } from '../_shared/pickPredictionWork.ts'
import { releaseSlotScratch } from '../_shared/projectedSlots.ts'
import { runBoundedPickBatch, startPickWorker, type PickWorkerRuntime, type PickWorkUnit } from '../_shared/pickWorkBatch.ts'

type Result = { data: unknown; error: unknown }
type PredictionWorkResult = { updated: number; projected: number; valued?: number; processed?: number; continued?: number;
  unsupported?: number; stale?: number; queued?: number; alerts?: number; completed?: boolean }

function workId(request: Request): number | null {
  const value = request.headers.get('x-pancake-work-id')
  return value && /^[1-9]\d*$/.test(value) ? Number(value) : null
}

const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const result: Result = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<Result>)(name, args)
  if (result.error) throw result.error
  return result.data
}

export async function handlePickPredictionWork(request: Request, runtime?: PickWorkerRuntime): Promise<Response> {
  const workerStart = startPickWorker(runtime)
  const authError = requireInternalFunctionAuth(request)
  if (authError) return authError
  return runEdgeInvocation('api/trades/pick-values-work', request, async () => {
    const body = await request.json()
    const result = await recordSyncRun<PredictionWorkResult>('refresh-pick-values', async () => {
      const sourceVersion = typeof body.sourceVersion === 'string' ? body.sourceVersion : ''
      const leagueId = typeof body.leagueId === 'string' ? body.leagueId : null
      const id = workId(request)
      if (id == null) throw new Error('Source pick work needs its queue lease')
      if (!leagueId) {
        const scan = await rpc('enqueue_pick_prediction_refresh', { p_source_version: sourceVersion }) as
          { queued: number; scanComplete: boolean; stale?: string }
        const completed = scan.scanComplete && !scan.stale
          ? await rpc('complete_pick_prediction_refresh', { p_source_version: sourceVersion, p_work_id: id }) as boolean : false
        const alerts = Number(await rpc('record_pick_coverage_alerts'))
        return { result: { updated: 0, projected: 0, queued: scan.queued, alerts, completed },
          rowsAffected: scan.queued }
      }
      const unit: PickWorkUnit = { id, kind: 'pick-predictions', league_id: leagueId, payload: body }
      const totals = await runBoundedPickBatch(rpc, id, unit,
        (current, budget) => refreshPickWorkUnit(rpc, current, sourceVersion, budget), workerStart.runtime, workerStart.startedAt, workerStart.cpu)
        .finally(releaseSlotScratch)
      return { result: { updated: totals.updated, projected: totals.projected, valued: totals.priced,
        processed: totals.processed, continued: totals.continued, unsupported: totals.unsupported, stale: totals.stale },
        rowsAffected: totals.updated }
    }, request)
    return Response.json({ ok: true, result })
  })
}
