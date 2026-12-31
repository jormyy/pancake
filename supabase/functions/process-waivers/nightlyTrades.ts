import { retryDatabaseContention } from '../_shared/databaseRetry.ts'
import { supabase } from '../_shared/supabase.ts'
import { activateLeagueAfterTrade } from '../_shared/tradeActivation.ts'
import { renewCurrentWorkLease } from '../_shared/workContext.ts'

const TRADE_BATCH_LIMIT = 50
const MAX_TRADE_BATCHES = 100
const PAGE_SIZE = 500

// Even an empty SKIP LOCKED batch can leave a due trade behind. Match the RPC's
// eligibility on the database clock, without locks. Only the RPC chooses the
// next trades in rotation; this read just sizes the next batch.
async function nextBatchSize(held: Set<string>): Promise<number> {
  let after: string | undefined
  let remaining = 0
  // In any held.size + 50 distinct rows there must be a full batch left.
  for (let scanned = 0; scanned < held.size + TRADE_BATCH_LIMIT; scanned += PAGE_SIZE) {
    await renewCurrentWorkLease()
    const query = supabase.from('trades').select('id,league_seasons!inner(),leagues!inner()')
      .eq('status', 'accepted').lte('veto_window_expires_at', 'now')
      .eq('league_seasons.is_current', true).in('leagues.status', ['active', 'playoffs', 'offseason', 'drafting'])
      .order('id').limit(PAGE_SIZE)
    if (after) query.gt('id', after)
    const { data, error } = await query
    if (error) throw error
    if (!Array.isArray(data)) throw new Error('Missing due trade scan result.')
    for (const trade of data) {
      if (!held.has(trade.id)) remaining++
      if (remaining === TRADE_BATCH_LIMIT) return remaining
    }
    if (data.length < PAGE_SIZE) return remaining
    after = data[data.length - 1].id
  }
  throw new Error('Due trade scan made no progress.')
}

export async function prepareNightlyTrades(timezones: string[]): Promise<void> {
  const deadline = performance.now() + 30_000
  const held = new Set<string>()
  let batchCap = TRADE_BATCH_LIMIT
  let limit = batchCap
  let stalls = 0
  let rotation = 0
  for (let batch = 0; batch < MAX_TRADE_BATCHES && performance.now() < deadline; batch++) {
    await renewCurrentWorkLease()
    const { data, error, status } = await retryDatabaseContention(
      () => supabase.rpc('process_due_accepted_trades_atomic', { p_limit: limit }),
      { deadline, failures: result => result.error ? [result.error] : [] },
    )
    if (error) {
      if (status === 404 && error.code === 'PGRST202') {
        console.error('[process-waivers] nightly trades unavailable', { timezones, error: error.message })
        return
      }
      // SQLSTATE 57014 confirms rollback. A transport error can hide a
      // committed batch, so leave this run unprepared rather than replay it.
      if (error.code !== '57014') throw error
      // The first request hasn't been sized by a due scan yet. Don't retry a
      // single stuck trade, or grow back to the failing size after a split.
      const size = batch === 0 ? await nextBatchSize(held) : limit
      if (size < 2) throw error
      batchCap = Math.floor(size / 2)
      limit = batchCap
      continue
    }
    if (!Array.isArray(data)) throw new Error('Missing due trade settlement result.')

    // A deferred trade has had its turn for this preparation, not forever.
    // A retryable failure has not. Activate committed siblings before any retry.
    let progress = false
    for (const trade of data) {
      if (trade.status === 'deferred') {
        if (!held.has(trade.trade_id)) progress = true
        held.add(trade.trade_id)
        continue
      }
      held.delete(trade.trade_id)
      if (trade.status !== 'completed') continue
      progress = true
      await renewCurrentWorkLease()
      try {
        await activateLeagueAfterTrade(trade.trade_id)
      } catch (error) {
        console.error('Post-trade activation failed', { tradeId: trade.trade_id, error })
      }
    }

    limit = await nextBatchSize(held)
    if (!limit) return

    // Unlike a skipped row, a retryable trade moves behind the earlier holds.
    // Allow one trip through those holds per failure, not one retry per hold.
    const retryable = data.some(trade => trade.status === 'failed_retryable')
    if (progress) {
      stalls = 0
    } else if (retryable || !rotation || !data.length) {
      if (stalls >= 4) break
      await new Promise(resolve => setTimeout(resolve, 25 * 2 ** stalls))
      stalls++
    }
    rotation = retryable ? held.size : Math.max(0, rotation - data.length)
    limit = Math.min(batchCap, limit + rotation)
  }
  throw new Error('Due trades remain unprepared. Retry before awarding waiver claims.')
}
