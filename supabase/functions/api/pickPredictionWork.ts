import { supabase } from '../_shared/supabase.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { recordSyncRun, runEdgeInvocation } from '../_shared/syncRuns.ts'
import { priceLeaguePicks } from '../_shared/pickPredictionWork.ts'

type Result = { data: unknown; error: unknown }

function workId(request: Request): number | null {
  const value = request.headers.get('x-pancake-work-id')
  return value && /^[1-9]\d*$/.test(value) ? Number(value) : null
}

const rpc = async (name: string, args: Record<string, unknown> = {}) => {
  const result: Result = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<Result>)(name, args)
  if (result.error) throw result.error
  return result.data
}

export async function handlePickPredictionWork(request: Request): Promise<Response> {
  const authError = requireInternalFunctionAuth(request)
  if (authError) return authError
  return runEdgeInvocation('api/trades/pick-values-work', request, async () => {
    const body = await request.json()
    const result = await recordSyncRun('refresh-pick-values', async () => {
      const sourceVersion = typeof body.sourceVersion === 'string' ? body.sourceVersion : ''
      const leagues = await rpc('get_pick_prediction_leagues') as string[]
      let updated = 0
      for (const league of leagues) updated += await priceLeaguePicks(rpc, league, sourceVersion, true, workId(request))
      await rpc('complete_pick_prediction_refresh', { p_source_version: sourceVersion })
      return { result: { updated }, rowsAffected: updated }
    }, request)
    return Response.json({ ok: true, result })
  })
}
