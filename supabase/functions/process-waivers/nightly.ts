import { runNightlyAutoIr } from './nightlyAutoIr.ts'
import { prepareNightlyTrades } from './nightlyTrades.ts'

// Trades drain globally too. Give every due zone its Auto IR pass before
// settling trades, not one trade pass between each pair of zones.
export async function runNightlyRosterOrder(...timezones: string[]): Promise<void> {
  for (const timezone of timezones) await runNightlyAutoIr(timezone)
  await prepareNightlyTrades(timezones)
}
