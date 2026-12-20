import { supabase } from '../_shared/supabase.ts'
import { throwDb } from '../_shared/apiRuntime.ts'
import { requireInternalFunctionAuth } from '../_shared/auth.ts'
import { runEdgeInvocation } from '../_shared/syncRuns.ts'
import { json, readJsonObject, uuidField } from '../_shared/apiRuntime.ts'
import { createSubmittedTradeEstimate, reanalyzeTradeEstimates } from './tradeEstimates.ts'
import { TRADE_FORMULA_VERSION } from '../_shared/dynastyEngineTradeValues.ts'
import { activateLeagueAfterTrade } from '../_shared/tradeActivation.ts'

export async function handleTradeEstimateWork(req: Request): Promise<Response> {
  const authError = requireInternalFunctionAuth(req)
  if (authError) return authError
  return runEdgeInvocation('api/trades/estimate-work', req, async () => {
    const body = await readJsonObject(req)
    if (body.reanalysisVersion === TRADE_FORMULA_VERSION) {
      const workKey = req.headers.get('x-pancake-work-id')
      const workId = workKey && /^[1-9]\d*$/.test(workKey) ? Number(workKey) : null
      const runVersion = typeof body.runVersion === 'string' ? body.runVersion : undefined
      if (typeof body.seekAfterTrade === 'string') {
        const { data, error } = await supabase.rpc('queue_trade_estimate_reanalysis', {
          p_run: runVersion ?? 'onenumber-trade-curve-v6', p_exclude_work_id: workId, p_after: body.seekAfterTrade,
        })
        if (error) throwDb(error)
        if (Number(data) < 0) throw new Error('Trade re-analysis recovery is exhausted for every missing target.')
        return json({ ok: true, queued: Number(data) > 0 })
      }
      return json({ ok: true, ...await reanalyzeTradeEstimates(runVersion,
        typeof body.targetTradeId === 'string' ? body.targetTradeId : null, workId) })
    }
    await createSubmittedTradeEstimate(uuidField(body, 'tradeId'))
    return json({ ok: true })
  })
}

export async function handleTradeActivationWork(req: Request): Promise<Response> {
  return handleTradeWork(req, 'activation', activateLeagueAfterTrade)
}

async function handleTradeWork(req: Request, kind: string, run: (tradeId: string) => Promise<unknown>): Promise<Response> {
  const authError = requireInternalFunctionAuth(req)
  if (authError) return authError
  return runEdgeInvocation(`api/trades/${kind}-work`, req, async () => {
    const body = await readJsonObject(req)
    await run(uuidField(body, 'tradeId'))
    return json({ ok: true })
  })
}
