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
  nextCursor?: string | null
  hasMore?: boolean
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
export type RefreshSummary = { updated: number; projected: number; priced: number; bytes: number; stale?: string; continued?: boolean }
export type Rpc = (name: string, args?: Record<string, unknown>) => Promise<unknown>
export type PickWorkBudget = {
  canContinue: () => boolean
  cpuAvailable: () => boolean
  hasWallHeadroom: () => boolean
}
export type PickWorkUnit = {
  id: number
  kind: 'pick-slot-projections' | 'pick-predictions'
  league_id: string
  payload: { leagueId?: string; day?: string; sourceVersion?: string; historyAfter?: string }
}
const legacyBudget: PickWorkBudget = { canContinue: () => true, cpuAvailable: () => true, hasWallHeadroom: () => true }
export const PICK_HISTORY_START = '00000000-0000-0000-0000-000000000000'

function fittingOdds(pick: PickInput, teams: number): number[] | null {
  return Array.isArray(pick.slotOdds) && pick.slotOdds.length === teams ? pick.slotOdds : null
}

export class UnsupportedPickLeagueError extends Error {}

// The model stores one probability per member. Detect dimensions it cannot represent before allocating typed arrays.
function validateProjectionDimensions(input: PickSlotInput) {
  if (input.teams.length > 64 || input.teams.length !== input.pricing.teamCount
    || !Array.isArray(input.picks) || !Array.isArray(input.players) || !Array.isArray(input.games)
    || input.picks.length > 20_000 || input.players.length > 10_000 || input.games.length > 2_500
    || input.matchups.length > 5_000 || input.freeAgents.length > 5_000) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection dimensions for league ${input.leagueId}`)
  }
}

// A pick is priced at its set draft slot, else from its saved slot odds. Each row names its real-slot and projection
// basis so the publication can reject a league revision whose inputs moved after the read.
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
  return input.picks.map(pick => {
    const price = prices.get(pick.id)
    return price ? { ...price, priced: true } : { id: pick.id, slot: pick.slot, slotProjectedAt: pick.slotProjectedAt, priced: false }
  })
}

export function buildDailyPickRefresh(input: PickSlotInput): { projectionRows: PickSlotRow[]; priceRows: PriceRefreshRow[]; pricing: PickPredictionInput } {
  validateProjectionDimensions(input)
  const projectionRows = buildPickSlotRows(input)
  const projected = new Map(projectionRows.map(row => [row.id, row]))
  const modeled = new Set(input.picks.map(pick => pick.id))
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
  return { ...result, updated: Number(result.updated), projected: Number(result.projected), priced: Number(result.priced),
    bytes: JSON.stringify({ projectionRows, priceRows }).length, ...(result.stale ? { stale: result.stale } : {}) }
}

// A history continuation starts at its saved cursor and does not repeat the current-pick projection. Every accepted
// page is durable; a budget stop creates the next queue unit before this one succeeds.
export async function repriceLeagueHistory(rpc: Rpc, leagueId: string, sourceVersion: string | null,
  workId: number | null, historyAfter: string | null, budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  let after = historyAfter ?? PICK_HISTORY_START
  let updated = 0, bytes = 0
  for (let attempt = 1; ; attempt++) {
    // Unavailable CPU permits at most one 128-pick page; it never replaces the wall-time guard.
    if (attempt === 1 && !budget.canContinue() && (budget.cpuAvailable() || !budget.hasWallHeadroom())) {
      await rpc('continue_pick_history', { p_work_id: workId, p_after: after })
      return { updated, projected: 0, priced: 0, bytes, continued: true }
    }
    const input = await rpc('get_pick_prediction_page', {
      p_league_id: leagueId, p_after: after === PICK_HISTORY_START ? null : after, p_limit: 128,
    }) as PickPredictionInput
    bytes += JSON.stringify(input).length
    if (!currentSource(input, sourceVersion)) return { updated, projected: 0, priced: 0, bytes, stale: 'source' }
    if (!input.nextCursor) return { updated, projected: 0, priced: 0, bytes }
    const saved = await rpc('save_pick_price_page', {
      p_league_id: leagueId, p_price_rows: buildPriceRows(input), p_read_at: input.readAt,
      p_source_version: input.sourceVersion, p_membership: input.membership, p_work_id: workId,
    }) as { updated: number; stale?: string }
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (saved.stale === 'source') return { updated, projected: 0, priced: 0, bytes, stale: 'source' }
    if (saved.stale) {
      if (attempt === 3) throw new Error(`Historical pick prices stayed stale: ${saved.stale}`)
      continue
    }
    updated += Number(saved.updated)
    after = input.nextCursor
    if (!input.hasMore) return { updated, projected: 0, priced: 0, bytes }
    if (!budget.canContinue()) {
      await rpc('continue_pick_history', { p_work_id: workId, p_after: after })
      return { updated, projected: 0, priced: 0, bytes, continued: true }
    }
  }
}

async function refreshHistory(rpc: Rpc, leagueId: string, sourceVersion: string | null, workId: number | null,
  historyAfter: string | null, budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  if (!sourceVersion) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
  const history = await repriceLeagueHistory(rpc, leagueId, sourceVersion, workId, historyAfter, budget)
  if (history.stale === 'lease') throw new Error('Work lease is no longer current')
  return history
}

export async function refreshLeagueSlotProjection(rpc: Rpc, leagueId: string, workId: number | null,
  paged = false, historyAfter: string | null = null, budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  if (paged && historyAfter) return await refreshHistory(rpc, leagueId, null, workId, historyAfter, budget)
  for (let attempt = 1; ; attempt++) {
    const input = await rpc('get_pick_slot_inputs', { p_league_id: leagueId, ...(paged ? { p_include_history: false } : {}) }) as PickSlotInput | null
    if (!input || input.teams.length < 2) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
    validateProjectionDimensions(input)
    const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(input)
    const saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, input.readAt, workId)
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (!saved.stale) {
      if (!paged) return saved
      const history = await refreshHistory(rpc, leagueId, pricing.sourceVersion, workId, null, budget)
      return { updated: saved.updated + history.updated, projected: saved.projected, priced: saved.priced + history.priced,
        bytes: JSON.stringify(input).length + saved.bytes + history.bytes, ...(history.stale ? { stale: history.stale } : {}),
        ...(history.continued ? { continued: true } : {}) }
    }
    if (attempt === 3) throw new Error(`Pick slot refresh stayed stale: ${saved.stale}.`)
  }
}

export async function priceLeaguePicks(rpc: Rpc, leagueId: string, sourceVersion: string | null, refreshMissingOdds: boolean,
  workId: number | null = null, paged = false, historyAfter: string | null = null,
  budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  if (paged && historyAfter) return await refreshHistory(rpc, leagueId, sourceVersion, workId, historyAfter, budget)
  for (let attempt = 1; ; attempt++) {
    const input = await rpc('get_pick_prediction_inputs', {
      p_league_id: leagueId, ...(paged ? { p_scope: 'current' } : {}),
    }) as PickPredictionInput | null
    if (!currentSource(input, sourceVersion)) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
    let saved: RefreshSummary
    if (refreshMissingOdds && needsSlotOdds(input)) {
      const projected = await rpc('get_pick_slot_inputs', {
        p_league_id: leagueId, ...(paged ? { p_include_history: false } : {}),
      }) as PickSlotInput | null
      if (projected && currentSource(projected.pricing, sourceVersion) && projected.teams.length >= 2) {
        validateProjectionDimensions(projected)
        const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(projected)
        saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, projected.readAt, workId)
      } else {
        const fallback = await rpc('get_pick_prediction_inputs', {
          p_league_id: leagueId, ...(paged ? { p_scope: 'current' } : {}),
        }) as PickPredictionInput | null
        if (!currentSource(fallback, sourceVersion)) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
        saved = await saveRefresh(rpc, leagueId, false, [], fallback, buildPriceRows(fallback), fallback.readAt, workId)
      }
    } else {
      saved = await saveRefresh(rpc, leagueId, false, [], input, buildPriceRows(input), input.readAt, workId)
    }
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (!saved.stale) {
      if (!paged) return saved
      const history = await refreshHistory(rpc, leagueId, sourceVersion, workId, null, budget)
      return { updated: saved.updated + history.updated, projected: saved.projected, priced: saved.priced + history.priced,
        bytes: JSON.stringify(input).length + saved.bytes + history.bytes, ...(history.stale ? { stale: history.stale } : {}),
        ...(history.continued ? { continued: true } : {}) }
    }
    if (attempt === 3) throw new Error('Pick prices kept meeting newer slot odds.')
  }
}

// The shared lease may attach either path. Each unit keeps its own operation and source-completion boundary.
export async function refreshPickWorkUnit(rpc: Rpc, current: PickWorkUnit, fallbackSourceVersion: string | null,
  budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  if (current.kind === 'pick-slot-projections') {
    return await refreshLeagueSlotProjection(rpc, current.league_id, current.id, true,
      current.payload.historyAfter ?? null, budget)
  }
  const sourceVersion = current.payload.sourceVersion ?? fallbackSourceVersion
  const saved = await priceLeaguePicks(rpc, current.league_id, sourceVersion, true, current.id, true,
    current.payload.historyAfter ?? null, budget)
  if (!saved.continued && !saved.stale) {
    await rpc('complete_pick_prediction_refresh', { p_source_version: sourceVersion, p_work_id: current.id })
  }
  return saved
}
