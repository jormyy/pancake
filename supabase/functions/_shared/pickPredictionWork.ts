import { predictedPickValue, type PickTierOdds } from './pickPredictions.ts'
import { SLOT_PROJECTION_VERSION, slotOddsToThirds } from './projectedSlots.ts'
import { buildPickSlotRows, type PickSlotInput, type PickSlotRow } from './pickSlotProjectionWork.ts'

type PickInput = { id: string; draftYear: number; round: number; slot: number | null; slotOdds: number[] | null; slotProjectedAt: string | null; bands: PickTierOdds | null }
export type PickPredictionInput = {
  leagueId: string
  seasonYear: number
  readAt: string
  sourceVersion: string | null
  teamCount: number
  membership: string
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
type RefreshSummary = { updated: number; projected: number; priced: number; stale?: string }
type Rpc = (name: string, args?: Record<string, unknown>) => Promise<unknown>

function fittingOdds(pick: PickInput, teams: number): number[] | null {
  return Array.isArray(pick.slotOdds) && pick.slotOdds.length === teams ? pick.slotOdds : null
}

// A pick is priced at its set draft slot, else from its saved slot odds. A pick with neither has no price. Each row
// names its real-slot and projection basis. The publication rejects the whole league batch if either basis moved,
// so a retry publishes neither stale prices nor prices mixed with staler odds. Any set slot is priced, even one
// past a league that has since lost a team, because complete_pick_prediction_refresh waits on every pick with a set slot.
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
  if (input.teamCount < 2) return false
  const seasonYear = Number(input.seasonYear)
  const first = seasonYear - (input.previousStandings ? 1 : 0), last = seasonYear + Math.max(1, input.futurePickYears) - 1
  return input.picks.some(pick => pick.bands != null && pick.slot == null && pick.draftYear >= first && pick.draftYear <= last
    && !fittingOdds(pick, input.teamCount))
}

type PriceRefreshRow = { id: string; slot: number | null; slotProjectedAt: string | null; priced: boolean } & Partial<PickPredictionRow>

function buildPriceRows(input: PickPredictionInput): PriceRefreshRow[] {
  const prices = new Map((input.sourceVersion ? buildPickPredictions(input) : []).map(row => [row.id, row]))
  // An unpriced row explicitly clears a former value, so missing bands or source data use the round-band fallback
  // rather than leaving a price based on inputs that are no longer present.
  return input.picks.map(pick => {
    const price = prices.get(pick.id)
    return price ? { ...price, priced: true } : { id: pick.id, slot: pick.slot, slotProjectedAt: pick.slotProjectedAt, priced: false }
  })
}

export function buildDailyPickRefresh(input: PickSlotInput): { projectionRows: PickSlotRow[]; priceRows: PriceRefreshRow[]; pricing: PickPredictionInput } {
  const projectionRows = buildPickSlotRows(input)
  const projected = new Map(projectionRows.map(row => [row.id, row]))
  const modeled = new Set(input.picks.map(pick => pick.id))
  // Pricing reads the same compact snapshot as the simulation, replacing stored odds with the just-computed revision.
  // Used historical picks are absent from the model but retain their real slots and bands in this read.
  const pricing = {
    ...input.pricing,
    picks: input.pricing.picks.map(pick => {
      const projection = projected.get(pick.id)
      const isModeled = modeled.has(pick.id)
      return {
        ...pick,
        slotOdds: isModeled ? projection?.odds ?? null : pick.slotOdds,
        slotProjectedAt: isModeled ? projection ? input.readAt : null : pick.slotProjectedAt,
      }
    }),
  }
  const pricedPickIds = new Set(projected.keys())
  for (const pick of pricing.picks) if (pick.slot != null) pricedPickIds.add(pick.id)
  // Removing an unmodeled pick's old odds and price in this same call must not let its stored odds recreate a price.
  // Historical and other real-slot picks keep their actual-order price even though the model does not project them.
  return { projectionRows, priceRows: buildPriceRows(pricing).filter(row => pricedPickIds.has(row.id)), pricing }
}

function currentSource(input: PickPredictionInput | null, sourceVersion: string | null): input is PickPredictionInput & { sourceVersion: string } {
  return !!input?.sourceVersion && (sourceVersion == null || input.sourceVersion === sourceVersion)
}

async function saveRefresh(rpc: Rpc, leagueId: string, project: boolean, projectionRows: PickSlotRow[], pricing: PickPredictionInput,
  priceRows: PriceRefreshRow[], readAt: string, workId: number | null): Promise<RefreshSummary> {
  const result = await rpc('save_pick_slot_refresh', {
    p_league_id: leagueId, p_project: project, p_projection_rows: projectionRows, p_price_rows: priceRows,
    p_version: SLOT_PROJECTION_VERSION, p_read_at: readAt, p_source_version: pricing.sourceVersion,
    p_membership: pricing.membership, p_work_id: workId,
  }) as RefreshSummary
  return { updated: Number(result.updated), projected: Number(result.projected), priced: Number(result.priced), ...(result.stale ? { stale: result.stale } : {}) }
}

// The daily path makes one compact read and one atomic publication. A missing value source still permits odds and
// explicit price clearing; an unavailable league or a one-team league retains its previous safe values.
export async function refreshLeagueSlotProjection(rpc: Rpc, leagueId: string, workId: number | null): Promise<RefreshSummary> {
  for (let attempt = 1; ; attempt++) {
    const input = await rpc('get_pick_slot_inputs', { p_league_id: leagueId }) as PickSlotInput | null
    if (!input || input.teams.length < 2) return { updated: 0, projected: 0, priced: 0 }
    const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(input)
    const saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, input.readAt, workId)
    // A lost lease for this work item cannot be recovered by another identical read; other revisions reread everything.
    if (!saved.stale || saved.stale === 'lease') return saved
    if (attempt === 3) throw new Error(`Pick slot refresh stayed stale: ${saved.stale}.`)
  }
}

// A source publication reuses existing odds unless a projection-eligible pick lacks them. Both choices finish in the
// same guarded, atomic publication RPC; a stale race is retried as a whole rather than publishing a mixed revision.
export async function priceLeaguePicks(rpc: Rpc, leagueId: string, sourceVersion: string | null, refreshMissingOdds: boolean,
  workId: number | null = null): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const input = await rpc('get_pick_prediction_inputs', { p_league_id: leagueId }) as PickPredictionInput | null
    if (!currentSource(input, sourceVersion)) return 0
    if (refreshMissingOdds && needsSlotOdds(input)) {
      const projected = await rpc('get_pick_slot_inputs', { p_league_id: leagueId }) as PickSlotInput | null
      if (projected && currentSource(projected.pricing, sourceVersion) && projected.teams.length >= 2) {
        const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(projected)
        const saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, projected.readAt, workId)
        if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
        if (!saved.stale) return saved.updated
        if (attempt === 3) throw new Error('Pick prices kept meeting newer slot odds.')
        continue
      }
      // The projection reader excludes deleted leagues, but their retained picks still need pricing before completion.
      // Reread the source and bands as the legacy worker did, rather than publishing from the older price snapshot.
      const fallback = await rpc('get_pick_prediction_inputs', { p_league_id: leagueId }) as PickPredictionInput | null
      if (!currentSource(fallback, sourceVersion)) return 0
      const saved = await saveRefresh(rpc, leagueId, false, [], fallback, buildPriceRows(fallback), fallback.readAt, workId)
      if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
      if (!saved.stale) return saved.updated
    } else {
      const saved = await saveRefresh(rpc, leagueId, false, [], input, buildPriceRows(input), input.readAt, workId)
      if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
      if (!saved.stale) return saved.updated
    }
    if (attempt === 3) throw new Error('Pick prices kept meeting newer slot odds.')
  }
}
