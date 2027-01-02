import { limitCalls } from '../_shared/runBounded.ts'
import { supabase } from '../_shared/supabase.ts'
import { readForecastContext } from './wire.ts'
import type { ForecastContext } from './compute.ts'

// All claimed matchups load at once, and each can prepare a week or more of dates.
const databaseCall = limitCalls(4)

export async function loadForecastContext(matchupId: string): Promise<ForecastContext> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: dates, error: prepareError } = await databaseCall(() => supabase.rpc('prepare_matchup_forecast_inputs', { p_matchup_id: matchupId }))
    if (prepareError) throw prepareError
    const prepared = await Promise.all((dates as string[]).map(date =>
      databaseCall(() => supabase.rpc('prepare_matchup_forecast_inputs', { p_matchup_id: matchupId, p_game_date: date })),
    ))
    for (const { error } of prepared) {
      if (error) throw error
    }
    const { data, error } = await databaseCall(() => supabase.rpc('get_compact_matchup_forecast_context', { p_matchup_id: matchupId }))
    if (error?.code === 'PT409' && attempt < 2) continue
    if (error) throw error
    if (!data) throw new Error('Matchup context is unavailable.')
    return readForecastContext(data)
  }
  throw new Error('Forecast inputs keep changing.')
}
