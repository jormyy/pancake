import { supabase } from '../_shared/supabase.ts'
import { errorMessage } from '../_shared/responses.ts'

export type ListedPlayer = { espn_id: string; first_name: string; last_name: string; nba_team?: string | null }
export type HeldReleases = { unproven: number; unclaimed: number }

function releaseBlockers(listingGaps: string[], importFailures: string[], indexFailures: string[]): string[] {
  return [...listingGaps, ...importFailures.length > 0 ? [`${importFailures.length} import failure(s)`] : [],
    ...indexFailures.length > 0 ? [`${indexFailures.length} NBA index failure(s)`] : []]
}

const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string')

export async function releaseUnlistedPlayers(listed: ListedPlayer[], listingGaps: string[], importFailures: string[], indexFailures: string[]) {
  const blockers = releaseBlockers(listingGaps, importFailures, indexFailures)
  const none: HeldReleases = { unproven: 0, unclaimed: 0 }
  if (blockers.length > 0) return { released: 0, held: none, blockers, failures: [] as string[] }
  try {
    const { data, error } = await supabase.rpc('resolve_player_imports_atomic', {
      p_source: 'espn_release',
      p_records: listed.map((player) => ({ provider_id: player.espn_id, first_name: player.first_name, last_name: player.last_name })),
    })
    if (error) throw error
    const receipt = data as { released?: unknown; held?: { unproven?: unknown; unclaimed?: unknown } } | null
    if (!ids(receipt?.released) || !ids(receipt?.held?.unproven) || !ids(receipt?.held?.unclaimed)) throw new Error('Invalid release receipt')
    return { released: receipt.released.length, held: { unproven: receipt.held.unproven.length, unclaimed: receipt.held.unclaimed.length }, blockers, failures: [] as string[] }
  } catch (error) {
    return { released: 0, held: none, blockers, failures: [`release: ${errorMessage(error)}`] }
  }
}

export async function completeRosterCycle(listed: ListedPlayer[], listingGaps: string[], failures: string[], nba: { roster: { provider_id: string; nba_team: string }[]; rosterGaps: string[] }, startedAt: Date) {
  if (listingGaps.length || failures.length || nba.rosterGaps.length) return { released: 0, failure: null }
  const { data, error } = await supabase.rpc('complete_player_roster_cycle_atomic', {
    p_espn_records: listed.map(row => ({ provider_id: row.espn_id, nba_team: row.nba_team ?? null })),
    p_nba_records: nba.roster, p_started_at: startedAt.toISOString(),
  })
  if (error) return { released: 0, failure: `roster cycle: ${errorMessage(error)}` }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !ids(data.released)) return { released: 0, failure: 'Invalid roster cycle receipt' }
  return { released: data.released.length, failure: null }
}
