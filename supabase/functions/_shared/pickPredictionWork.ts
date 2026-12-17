import { predictedPickValue, type PickTierOdds } from './pickPredictions.ts'
import { SLOT_PROJECTION_VERSION, slotOddsToThirds } from './projectedSlots.ts'
import { buildPickSlotRows, type PickSlotInput } from './pickSlotProjectionWork.ts'

type PickInput = { id: string; draftYear: number; round: number; slot: number | null; slotOdds: number[] | null; slotProjectedAt: string | null; bands: PickTierOdds | null }
export type PickPredictionInput = {
  leagueId: string
  seasonYear: number
  sourceVersion: string | null
  teamCount: number
  futurePickYears: number
  previousStandings: boolean
  picks: PickInput[]
}
type PickPredictionRow = {
  id: string
  slot: number | null
  slotProjectedAt: string | null
  odds: PickTierOdds
  bands: PickTierOdds
  value: number
  details: { expectedSlot: number; years: number; model: typeof SLOT_PROJECTION_VERSION }
}
type Rpc = (name: string, args?: Record<string, unknown>) => Promise<unknown>

function fittingOdds(pick: PickInput, teams: number): number[] | null {
  return Array.isArray(pick.slotOdds) && pick.slotOdds.length === teams ? pick.slotOdds : null
}

// A pick is priced at its set draft slot, else from its saved slot odds. A pick with neither has no price. Each row
// names the slot and the slot odds revision it was priced from, so the save can skip a pick that has moved on since.
// Any set slot is priced, even one past a league that has since lost a team, because complete_pick_prediction_refresh
// waits on every pick with a set slot.
export function buildPickPredictions(input: PickPredictionInput): PickPredictionRow[] {
  const n = input.teamCount
  return input.picks.flatMap((pick): PickPredictionRow[] => {
    if (!pick.bands) return []
    const slot = pick.slot, slotOdds = fittingOdds(pick, n)
    let odds: PickTierOdds, expectedSlot: number
    if (slot != null) {
      const tier = slot <= Math.ceil(n / 3) ? 'early' : slot <= Math.ceil(n * 2 / 3) ? 'mid' : 'late'
      odds = { early: Number(tier === 'early'), mid: Number(tier === 'mid'), late: Number(tier === 'late') }
      expectedSlot = slot
    } else if (slotOdds) {
      odds = slotOddsToThirds(slotOdds, n)
      expectedSlot = slotOdds.reduce((sum, p, index) => sum + p * (index + 1), 0)
    } else return []
    return [{ id: pick.id, slot: pick.slot, slotProjectedAt: pick.slotProjectedAt, odds, bands: pick.bands, value: predictedPickValue(odds, pick.bands),
      details: { expectedSlot, years: Math.max(0, pick.draftYear - input.seasonYear), model: SLOT_PROJECTION_VERSION } }]
  })
}

// Only a pick the projection can fill calls for one: the league's future pick years, and last season's once every team
// has its standing. A retained pick outside them never gets odds, so projecting for it would rewrite every pick's odds
// on each publication and still leave it unpriced.
function needsSlotOdds(input: PickPredictionInput): boolean {
  const first = input.seasonYear - (input.previousStandings ? 1 : 0), last = input.seasonYear + Math.max(1, input.futurePickYears) - 1
  return input.picks.some(pick => pick.bands != null && pick.slot == null && pick.draftYear >= first && pick.draftYear <= last
    && !fittingOdds(pick, input.teamCount))
}

export async function projectLeagueSlots(rpc: Rpc, leagueId: string): Promise<number> {
  const input = await rpc('get_pick_slot_inputs', { p_league_id: leagueId }) as PickSlotInput | null
  if (!input || input.teams.length < 2) return 0
  // A save that a projection read later already superseded returns null and counts no pick.
  return Number(await rpc('save_pick_slot_projections', {
    p_league_id: leagueId, p_rows: buildPickSlotRows(input), p_version: SLOT_PROJECTION_VERSION, p_read_at: input.readAt,
  }))
}

// The daily projection can replace a league's slot odds between this read and the save. The save then skips those
// picks, and the league is read and priced again; three tries cover a projection racing each attempt.
const PRICE_ATTEMPTS = 3

// Prices one league's picks under the trade value source the caller publishes, or the current one when it names
// none. With refreshMissingOdds, a league with a pick lacking slot odds for its team count is projected first.
export async function priceLeaguePicks(rpc: Rpc, leagueId: string, sourceVersion: string | null, refreshMissingOdds: boolean): Promise<number> {
  const read = async () => await rpc('get_pick_prediction_inputs', { p_league_id: leagueId }) as PickPredictionInput | null
  const current = (input: PickPredictionInput | null): input is PickPredictionInput & { sourceVersion: string } =>
    !!input?.sourceVersion && (sourceVersion == null || input.sourceVersion === sourceVersion)
  let input = await read()
  if (!current(input)) return 0
  if (refreshMissingOdds && needsSlotOdds(input)) {
    await projectLeagueSlots(rpc, leagueId)
    input = await read()
  }
  for (let attempt = 1; ; attempt++) {
    if (!current(input)) return 0
    const rows = buildPickPredictions(input)
    const saved = rows.length ? Number(await rpc('save_pick_predictions', { p_league_id: leagueId, p_rows: rows, p_source_version: input.sourceVersion })) : 0
    if (saved === rows.length) return saved
    if (attempt === PRICE_ATTEMPTS) throw new Error('Pick prices kept meeting newer slot odds.')
    input = await read()
  }
}
