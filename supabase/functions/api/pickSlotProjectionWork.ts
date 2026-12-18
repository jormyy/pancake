import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { priceLeaguePicks, projectLeagueSlots } from '../_shared/pickPredictionWork.ts'

type Result = { data: unknown; error: unknown }
type SlotWorkResult = { queued?: number; projected?: number; valued?: number }
const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const result: Result = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<Result>)(name, args)
  if (result.error) throw result.error
  return result.data
}

// The daily scheduled item carries no league and queues one item per league; each league item projects that
// league's pick slots, then reprices its picks from the new slot odds under the current trade value source.
export async function handlePickSlotProjectionWork(request: Request): Promise<Response> {
  const authError = requireInternalFunctionAuth(request)
  if (authError) return authError
  return runEdgeInvocation('api/picks/slot-projections-work', request, async () => {
    const body = await request.json()
    const result = await recordSyncRun<SlotWorkResult>('project-pick-slots', async () => {
      const leagueId = typeof body.leagueId === 'string' ? body.leagueId : null
      if (!leagueId) {
        const queued = Number(await rpc('enqueue_pick_slot_projections'))
        return { result: { queued }, rowsAffected: queued }
      }
      const projected = await projectLeagueSlots(rpc, leagueId)
      const valued = await priceLeaguePicks(rpc, leagueId, null, false)
      return { result: { projected, valued }, rowsAffected: projected }
    }, request)
    return Response.json({ ok: true, result })
  })
}
