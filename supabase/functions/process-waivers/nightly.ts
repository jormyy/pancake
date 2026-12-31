import { supabase } from '../_shared/supabase.ts'
import { activateLeagueAfterTrade } from '../_shared/tradeActivation.ts'
import { renewCurrentWorkLease } from '../_shared/workContext.ts'
import { manageIrForMember } from '../lineup-optimizer/ir.ts'

const TRADE_BATCH_LIMIT = 50

// Trades drain globally too. Give every due zone its Auto IR pass before
// settling trades, not one trade pass between each pair of zones.
export async function runNightlyRosterOrder(...timezones: string[]): Promise<void> {
  for (const timezone of timezones) {
    const { data: members, error: memberError } = await supabase.rpc('get_nightly_auto_ir_members', { p_timezone: timezone })
    if (memberError) console.error('[process-waivers] nightly Auto IR teams unavailable', { timezone, error: memberError.message })
    for (const member of members ?? []) {
      await renewCurrentWorkLease()
      await manageIrForMember(member)
    }
  }

  await renewCurrentWorkLease()
  const { data: trades, error: tradeError } = await supabase.rpc('process_due_accepted_trades_atomic', {
    p_limit: TRADE_BATCH_LIMIT,
  })
  if (tradeError) console.error('[process-waivers] nightly trades failed', { timezones, error: tradeError.message })
  for (const trade of trades ?? []) {
    if (trade.status !== 'completed') continue
    try {
      await activateLeagueAfterTrade(trade.trade_id)
    } catch (error) {
      console.error('Post-trade activation failed', { tradeId: trade.trade_id, error })
    }
  }
}
