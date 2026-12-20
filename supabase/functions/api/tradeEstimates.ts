import { supabase } from '../_shared/supabase.ts'
import { throwDb } from '../_shared/apiRuntime.ts'
import { analyzeTradeEstimate, type EstimateTerm, type TradeEstimateInputs } from '../_shared/tradeEstimate.ts'
import { DYNASTY_TRADE_MODEL_VERSION, type DynastyTradeAnalysis } from '../_shared/dynastyEngine.ts'
import type { Json } from '../_shared/database.ts'
import { retryDatabaseContention } from '../_shared/databaseRetry.ts'

export type TradeEstimateQuote = {
  id: string
  analysis: DynastyTradeAnalysis
  modelVersion: string
  inputVersion: string
  createdAt: string
  expiresAt: string
  seasonYear: number
  terms: EstimateTerm[]
}

export async function createTradeEstimate(userId: string, memberId: string, items: Json): Promise<TradeEstimateQuote> {
  const { data: inputs, error } = await retryDatabaseContention(() => supabase.rpc('get_trade_estimate_inputs', {
    p_user_id: userId, p_member_id: memberId, p_items: items,
  }), { failures: result => result.error ? [result.error] : [] })
  if (error) throwDb(error)
  return saveEstimate(userId, memberId, inputs)
}

async function saveEstimate(userId: string, memberId: string, inputs: Json): Promise<TradeEstimateQuote> {
  const analysis = analyzeTradeEstimate(inputs as unknown as TradeEstimateInputs, Date.now())
  const { data: quote, error: saveError } = await retryDatabaseContention(() => supabase.rpc('save_trade_estimate_quote', {
    p_user_id: userId, p_member_id: memberId, p_inputs: inputs,
    p_analysis: analysis as unknown as Json, p_model_version: DYNASTY_TRADE_MODEL_VERSION,
  }), { failures: result => result.error ? [result.error] : [] })
  if (saveError) throwDb(saveError)
  return quote as unknown as TradeEstimateQuote
}

export async function createSubmittedTradeEstimate(tradeId: string): Promise<void> {
  const { data: snapshot, error: snapshotError } = await supabase.from('trade_estimates').select('quote_id').eq('trade_id', tradeId).single()
  if (snapshotError) throwDb(snapshotError)
  if (snapshot.quote_id) return
  const { data: trade, error: tradeError } = await supabase.from('trades').select('proposer_member_id').eq('id', tradeId).single()
  if (tradeError) throwDb(tradeError)
  const { data: member, error: memberError } = await supabase.from('league_members').select('user_id').eq('id', trade.proposer_member_id).single()
  if (memberError) throwDb(memberError)
  const { data, error } = await retryDatabaseContention(() => supabase.rpc('get_trade_revaluation_inputs', {
    p_user_id: member.user_id, p_member_id: trade.proposer_member_id, p_trade_id: tradeId,
  }), { failures: result => result.error ? [result.error] : [] })
  if (error) throwDb(error)
  if ((data as Record<string, Json>).closed) return
  const inputs = { ...(data as Record<string, Json>) }
  delete inputs.revaluationTradeId
  delete inputs.inputVersion
  delete inputs.observedAt
  delete inputs.cachedRevaluation
  inputs.submittedTradeId = tradeId
  await saveEstimate(member.user_id, trade.proposer_member_id, inputs)
}

export async function revalueTrade(userId: string, memberId: string, tradeId: string, inputFingerprint?: string, preparedInputs?: Json) {
  if (preparedInputs) {
    const ready = await supabase.rpc('view_refresh_work', {
      p_params: { operation: 'trade-ready', tradeId, inputFingerprint, modelVersion: DYNASTY_TRADE_MODEL_VERSION },
    })
    if (ready.error) throwDb(ready.error)
    if (!ready.data) return null
  }
  const { data, error } = preparedInputs ? { data: preparedInputs, error: null } : await retryDatabaseContention(() => supabase.rpc('get_trade_revaluation_inputs', {
    p_user_id: userId, p_member_id: memberId, p_trade_id: tradeId,
  }), { failures: result => result.error ? [result.error] : [] })
  if (error) throwDb(error)
  const inputs = data as unknown as TradeEstimateInputs & { inputVersion: string; observedAt: string; closed?: boolean; cachedRevaluation?: { modelVersion: string } }
  if (inputs.closed) return inputFingerprint ? null : inputs.cachedRevaluation ?? null
  if (inputFingerprint && inputs.inputVersion !== inputFingerprint) return null
  if (inputs.cachedRevaluation?.modelVersion === DYNASTY_TRADE_MODEL_VERSION) return inputFingerprint ? null : inputs.cachedRevaluation
  const revaluation = {
    tradeId,
    analysis: analyzeTradeEstimate(inputs, Date.parse(inputs.observedAt)),
    modelVersion: DYNASTY_TRADE_MODEL_VERSION,
    inputVersion: inputs.inputVersion,
    createdAt: inputs.observedAt,
    expiresAt: new Date(Date.parse(inputs.observedAt) + 600000).toISOString(),
    seasonYear: inputs.seasonYear,
    terms: inputs.terms,
  }
  const published = await supabase.rpc('view_refresh_work', {
    p_league_id: inputs.leagueId,
    p_params: { operation: 'publish-trade', seasonId: inputs.seasonId, tradeId, revaluation } as unknown as Json,
  })
  if (published.error) throwDb(published.error)
  return published.data ? revaluation : null
}

export async function reanalyzeTradeEstimates(runVersion = DYNASTY_TRADE_MODEL_VERSION,
  targetTradeId: string | null = null, excludeWorkId: number | null = null,
  afterTradeId: string | null = null, reanalysisBatch = false) {
  let updated = 0
  let queued = false
  let failure: unknown = null
  let cursor = afterTradeId
  try {
    let tradeIds: string[] = []
    if (targetTradeId && !reanalysisBatch) tradeIds = [targetTradeId]
    else {
      const batch = await supabase.rpc('get_trade_estimate_reanalysis_batch', {
        p_run: runVersion, ...(afterTradeId ? { p_after: afterTradeId } : {}),
      })
      if (batch.error) throwDb(batch.error)
      tradeIds = batch.data ?? []
    }
    for (const tradeId of tradeIds) {
      cursor = tradeId
      const result = await supabase.rpc('get_trade_estimate_reanalysis_inputs', { p_trade_id: tradeId, p_run: runVersion })
      if (result.error) throwDb(result.error)
      if (!result.data) continue
      const inputs = result.data as unknown as TradeEstimateInputs & { observedAt: string }
      const saved = await supabase.rpc('save_trade_estimate_reanalysis', {
        p_trade_id: tradeId, p_run: runVersion, p_inputs: result.data, p_analysis: analyzeTradeEstimate(inputs, Date.parse(inputs.observedAt)) as unknown as Json,
      })
      if (saved.error) throwDb(saved.error)
      if (saved.data === null) continue
      updated++
    }
  } catch (error) {
    failure = error
  } finally {
    // On a transient failure the original work item keeps the retry owner through ordinary backoff; work_finish
    // hands off to the next target only after terminal exhaustion. Only a successful run chains a successor.
    if (failure === null) {
      try {
        const response = await supabase.rpc('queue_trade_estimate_reanalysis', {
          p_run: runVersion,
          ...(excludeWorkId == null ? {} : { p_exclude_work_id: excludeWorkId }),
          ...(cursor ? { p_after: cursor } : {}),
        })
        if (response.error) throwDb(response.error)
        if (Number(response.data) < 0) {
          throw new Error('Trade re-analysis recovery is exhausted for every missing target.')
        } else queued = Number(response.data) > 0
      } catch (error) {
        failure = error
      }
    }
  }
  if (failure !== null) throw failure
  return { updated, queued }
}
