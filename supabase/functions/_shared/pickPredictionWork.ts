import { PICK_PREDICTION_VERSION, predictedPickValue, predictPickFinishes, type PickPredictionGame, type PickPredictionTeam, type PickTierOdds } from './pickPredictions.ts'
import { SLOT_PROJECTION_VERSION, slotOddsToThirds } from './projectedSlots.ts'

type PickInput = { id: string; draftYear: number; round: number; originalOwnerId: string; slot: number | null; slotOdds?: number[] | null; bands: PickTierOdds | null }
export type PickPredictionInput = { leagueId: string; seasonYear: number; sourceVersion: string; seasonGames: number; teams: PickPredictionTeam[]; games: PickPredictionGame[]; picks: PickInput[] }
type PickPredictionRow = { id: string; odds: PickTierOdds; bands: PickTierOdds; value: number; details: Record<string, number | string> }

// Picks with daily slot odds take their tiers from them; a pick the slot projection has not reached yet keeps the
// older finish model, and a slot the draft order has set counts as that tier alone in either case.
export function buildPickPredictions(input: PickPredictionInput): PickPredictionRow[] {
  const n = input.teams.length
  const horizons = new Map<number, ReturnType<typeof predictPickFinishes>>()
  return input.picks.flatMap((pick): PickPredictionRow[] => {
    if (!pick.bands) return []
    const years = Math.max(0, pick.draftYear - input.seasonYear)
    const known = pick.slot != null && pick.slot >= 1 && pick.slot <= n
    const tier = !known ? null : pick.slot! <= Math.ceil(n / 3) ? 'early' : pick.slot! <= Math.ceil(n * 2 / 3) ? 'mid' : 'late'
    const oneHot = tier ? { early: Number(tier === 'early'), mid: Number(tier === 'mid'), late: Number(tier === 'late') } : null
    if (Array.isArray(pick.slotOdds) && pick.slotOdds.length === n) {
      const odds = oneHot ?? slotOddsToThirds(pick.slotOdds, n)
      const expectedSlot = pick.slotOdds.reduce((sum, p, slot) => sum + p * (slot + 1), 0)
      return [{ id: pick.id, odds, bands: pick.bands, value: predictedPickValue(odds, pick.bands),
        details: { expectedSlot, years, model: SLOT_PROJECTION_VERSION } }]
    }
    if (!horizons.has(years)) horizons.set(years, predictPickFinishes(input.teams, input.games, years, input.seasonGames || undefined))
    const team = horizons.get(years)!.find(team => team.memberId === pick.originalOwnerId)
    if (!team) throw new Error('A pick has no original league team.')
    const odds = oneHot ?? team.odds
    return [{ id: pick.id, odds, bands: pick.bands, value: predictedPickValue(odds, pick.bands),
      details: { expectedWins: team.expectedWins, variance: team.variance, strength: team.strength, years, model: PICK_PREDICTION_VERSION } }]
  })
}
