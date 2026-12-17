import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { buildPickSlotRows, type PickSlotInput } from '../_shared/pickSlotProjectionWork.ts'
import { buildPickPredictions, type PickPredictionInput } from '../_shared/pickPredictionWork.ts'
import { SLOT_PROJECTION_VERSION } from '../_shared/projectedSlots.ts'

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
      const input = await rpc('get_pick_slot_inputs', { p_league_id: leagueId }) as PickSlotInput | null
      if (!input || input.teams.length < 2) return { result: { projected: 0, valued: 0 }, rowsAffected: 0 }
      const projected = Number(await rpc('save_pick_slot_projections', {
        p_league_id: leagueId, p_rows: buildPickSlotRows(input), p_version: SLOT_PROJECTION_VERSION,
      }))
      const values = await rpc('get_pick_prediction_inputs', { p_league_id: leagueId }) as PickPredictionInput | null
      const valued = values?.sourceVersion ? Number(await rpc('save_pick_predictions', {
        p_league_id: leagueId, p_rows: buildPickPredictions(values), p_source_version: values.sourceVersion,
      })) : 0
      return { result: { projected, valued }, rowsAffected: projected }
    }, request)
    return Response.json({ ok: true, result })
  })
}
