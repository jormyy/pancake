import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { refreshLeagueSlotProjection } from '../_shared/pickPredictionWork.ts'

type Result = { data: unknown; error: unknown }
type SlotWorkResult = { queued?: number; projected?: number; valued?: number; updated?: number; stale?: string }
const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const result: Result = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<Result>)(name, args)
  if (result.error) throw result.error
  return result.data
}

function workId(request: Request): number | null {
  const value = request.headers.get('x-pancake-work-id')
  return value && /^[1-9]\d*$/.test(value) ? Number(value) : null
}

// The daily coordinator still fans out as before. A league item now reads once and atomically saves only changed
// projections together with their matching prices, rather than writing odds and prices in separate RPCs.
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
      const saved = await refreshLeagueSlotProjection(rpc, leagueId, workId(request))
      return { result: { projected: saved.projected, valued: saved.priced, updated: saved.updated,
        ...(saved.stale ? { stale: saved.stale } : {}) }, rowsAffected: saved.updated }
    }, request)
    return Response.json({ ok: true, result })
  })
}
