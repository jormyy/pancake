import { predictedPickValue, type PickTierOdds } from './pickPredictions.ts'
import { SLOT_PROJECTION_VERSION, slotOddsToThirds } from './projectedSlots.ts'
import { buildPickSlotRows, type PickSlotInput, type PickSlotRow } from './pickSlotProjectionWork.ts'

type PickInput = { id: string; draftYear: number; round: number; slot: number | null; slotOdds: number[] | null; slotProjectedAt: string | null; bands: PickTierOdds | null }
export type PickPredictionInput = {
  leagueId: string
  seasonYear: number
  readAt: string
  sourceVersion: string | null
  eligibilityRevision?: number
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
export type RefreshSummary = { updated: number; projected: number; priced: number; bytes: number; stale?: string; continued?: boolean; historyCurrent?: boolean }
export type Rpc = (name: string, args?: Record<string, unknown>) => Promise<unknown>
export type PickWorkBudget = {
  canContinue: () => boolean
  canStart?: () => boolean
  cpuAvailable: () => boolean
  hasWallHeadroom: () => boolean
  // The absolute approved ceiling (750 ms CPU / 15 s wall) for work already admitted, distinct from the
  // earlier 400 ms / 9 s admission cutoff used before claiming another unit.
  withinLimits?: () => boolean
}
export type PickWorkUnit = {
  id: number
  kind: 'pick-slot-projections' | 'pick-predictions'
  league_id: string
  payload: { leagueId?: string; day?: string; sourceVersion?: string; generation?: string; historyAfter?: string
    historyStage?: 'current' | 'history' | string; historyRetries?: number }
}
const legacyBudget: PickWorkBudget = { canContinue: () => true, canStart: () => true, cpuAvailable: () => true, hasWallHeadroom: () => true, withinLimits: () => true }
const PICK_HISTORY_START = '00000000-0000-0000-0000-000000000000'

// A saved odds vector is usable only as probabilities: same width, finite unit range and total mass one.
function fittingOdds(pick: PickInput, teams: number): number[] | null {
  if (!Array.isArray(pick.slotOdds) || pick.slotOdds.length !== teams) return null
  let total = 0
  for (const probability of pick.slotOdds) {
    if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) return null
    total += probability
  }
  return Math.abs(total - 1) <= 0.000001 ? pick.slotOdds : null
}

export class UnsupportedPickLeagueError extends Error {
  revision: number | null
  constructor(message: string, revision?: number | null) {
    super(message)
    this.revision = revision ?? null
  }
}

const DAY_MS = 86_400_000
const MAX_SCRATCH_ELEMENTS = 1_000_000
const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
// Validate shared supported dimensions and aggregate scratch-array cost before either pricing path serializes
// or traverses picks. One model array scales with teams squared times year span times rounds.
function validatePricingInput(input: PickPredictionInput) {
  const revision = Number.isInteger(input?.eligibilityRevision) ? input.eligibilityRevision : null
  if (!input || !Array.isArray(input.picks) || input.picks.length > 20_000) {
    throw new UnsupportedPickLeagueError(`Unsupported pick pricing dimensions for league ${input?.leagueId}`, revision)
  }
  if (input.picks.length === 0) return
  const seasons = input.seasonYear
  if (!Number.isInteger(input.teamCount) || input.teamCount < 1 || input.teamCount > 64
    || !Number.isInteger(seasons) || seasons < 1900 || seasons > 2200
    || !Number.isInteger(input.futurePickYears) || input.futurePickYears < 0 || input.futurePickYears > 50) {
    throw new UnsupportedPickLeagueError(`Unsupported pick pricing dimensions for league ${input.leagueId}`, revision)
  }
  if (input.picks.length * Math.max(1, input.teamCount) > MAX_SCRATCH_ELEMENTS) {
    throw new UnsupportedPickLeagueError(`Unsupported pick pricing allocation for league ${input.leagueId}`, revision)
  }
  let maxRound = 1
  for (const pick of input.picks) {
    if (!pick || typeof pick.id !== 'string' || !Number.isInteger(pick.round) || pick.round < 1 || pick.round > 64
      || !Number.isInteger(pick.draftYear) || pick.draftYear < seasons - 100 || pick.draftYear > seasons + 50
      || (pick.slot != null && (!Number.isInteger(pick.slot) || pick.slot < 1 || pick.slot > 1024))
      || (pick.slotOdds != null && (!Array.isArray(pick.slotOdds) || pick.slotOdds.length > 1024))
      || (pick.bands != null && (!finiteNumber(pick.bands.early) || !finiteNumber(pick.bands.mid) || !finiteNumber(pick.bands.late)))) {
      throw new UnsupportedPickLeagueError(`Unsupported pick pricing dimensions for league ${input.leagueId}`, revision)
    }
    maxRound = Math.max(maxRound, pick.round)
  }
  if (input.teamCount * input.teamCount * Math.max(1, input.futurePickYears + 1) * maxRound > MAX_SCRATCH_ELEMENTS) {
    throw new UnsupportedPickLeagueError(`Unsupported pick pricing allocation for league ${input.leagueId}`, revision)
  }
}
// The model stores one probability per member. Detect unsupported or malformed inputs and the derived
// projection-list and roster scratch allocations before building the snapshot or typed arrays.
function validateProjectionDimensions(input: PickSlotInput) {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const text = (value: unknown): value is string => typeof value === 'string'
  const revision = Number.isInteger(input?.pricing?.eligibilityRevision) ? input.pricing.eligibilityRevision : null
  if (!input || !isObject(input) || !isObject(input.pricing)) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection dimensions for league ${input?.leagueId}`, revision)
  }
  validatePricingInput(input.pricing as PickPredictionInput)
  const today = Date.parse(input.today)
  const validDate = (value: unknown) => {
    if (!text(value)) return false
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && Math.abs(parsed - today) <= 3 * 365 * DAY_MS
  }
  const validBirthdate = (value: unknown) => {
    if (!text(value)) return false
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && parsed <= today + DAY_MS && parsed >= today - 100 * 365 * DAY_MS
  }
  const validRound = (round: unknown, year: unknown) => Number.isInteger(round) && (round as number) >= 1 && (round as number) <= 64
    && Number.isInteger(year) && (year as number) >= input.seasonYear - 100 && (year as number) <= input.seasonYear + 50
  const validTeam = (team: unknown) => isObject(team) && text(team.id)
    && finite(team.wins) && finite(team.losses) && finite(team.ties) && finite(team.pointsFor)
  if (!Array.isArray(input.teams) || input.teams.length < 1 || input.teams.length > 64
    || input.teams.length !== input.pricing.teamCount || !input.teams.every(validTeam)
    || !(input.previousTeams == null || (Array.isArray(input.previousTeams) && input.previousTeams.length <= 64
      && input.previousTeams.every(validTeam)))
    || !Number.isInteger(input.seasonYear) || !Number.isFinite(today) || !text(input.readAt) || !Number.isFinite(Date.parse(input.readAt))
    || typeof input.snake !== 'boolean'
    || !Number.isInteger(input.starters) || input.starters < 0 || input.starters > 1000
    || !Number.isInteger(input.rosterSize) || input.rosterSize < 1 || input.rosterSize > 100
    || !Number.isInteger(input.taxiSlots) || input.taxiSlots < 0 || input.taxiSlots > 100
    || !(input.taxiMaxSeasons == null || (Number.isInteger(input.taxiMaxSeasons) && input.taxiMaxSeasons >= 0 && input.taxiMaxSeasons <= 100))
    || !Number.isInteger(input.futurePickYears) || input.futurePickYears < 0 || input.futurePickYears > 50
    || !Array.isArray(input.picks) || input.picks.length > 20_000
    || !Array.isArray(input.players) || input.players.length > 10_000
    || !Array.isArray(input.games) || input.games.length > 2_500
    || !Array.isArray(input.matchups) || input.matchups.length > 5_000
    || !Array.isArray(input.freeAgents) || input.freeAgents.length > 5_000
    || !Array.isArray(input.swaps) || input.swaps.length > 20_000
    || !isObject(input.nbaTeamGames) || Object.keys(input.nbaTeamGames).length > 1_000) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection dimensions for league ${input.leagueId}`, revision)
  }
  if (!input.picks.every(pick => isObject(pick) && text(pick.id) && validRound(pick.round, pick.year)
      && text(pick.originalOwnerId) && text(pick.currentOwnerId)
      && (pick.slot == null || (Number.isInteger(pick.slot) && (pick.slot as number) >= 1 && (pick.slot as number) <= 1024)))
    || !input.swaps.every(swap => isObject(swap) && validRound(swap.round, swap.year)
      && text(swap.holderId) && text(swap.counterpartyId))
    || !input.matchups.every(matchup => isObject(matchup) && Number.isInteger(matchup.week)
      && (matchup.week as number) >= 1 && (matchup.week as number) <= 100
      && validDate(matchup.weekStart) && validDate(matchup.weekEnd)
      && Date.parse(matchup.weekEnd as string) >= Date.parse(matchup.weekStart as string)
      && Date.parse(matchup.weekEnd as string) - Date.parse(matchup.weekStart as string) <= 45 * DAY_MS
      && text(matchup.home) && text(matchup.away) && finite(matchup.homePoints) && finite(matchup.awayPoints)
      && (matchup.homeFinal == null || finite(matchup.homeFinal))
      && (matchup.awayFinal == null || finite(matchup.awayFinal)))
    || !input.games.every(game => Array.isArray(game) && game.length === 3 && validDate(game[0])
      && text(game[1]) && text(game[2]))
    || !input.players.every(player => isObject(player) && text(player.memberId)
      && (player.location === 'active' || player.location === 'ir' || player.location === 'taxi')
      && (player.projection == null || finite(player.projection))
      && (player.perGame == null || finite(player.perGame)) && finite(player.games) && player.games >= 0
      && (player.birthdate == null || validBirthdate(player.birthdate))
      && (player.nbaTeam == null || text(player.nbaTeam))
      && (player.injuryStatus == null || text(player.injuryStatus))
      && (player.returnDate == null || validDate(player.returnDate))
      && (player.nbaDraftNumber == null || (Number.isInteger(player.nbaDraftNumber) && (player.nbaDraftNumber as number) >= 0))
      && (player.careerGames == null || (finite(player.careerGames) && player.careerGames >= 0))
      && (player.taxiStart == null || (Number.isInteger(player.taxiStart) && (player.taxiStart as number) >= 1900 && (player.taxiStart as number) <= 2200)))
    || !input.freeAgents.every(agent => isObject(agent)
      && (agent.projection == null || finite(agent.projection))
      && (agent.perGame == null || finite(agent.perGame)) && finite(agent.games) && agent.games >= 0)
    || !Object.values(input.nbaTeamGames).every(team => isObject(team) && finite(team.played) && finite(team.left)
      && team.played >= 0 && team.left >= 0)) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection dimensions for league ${input.leagueId}`, revision)
  }
  const maxRound = Math.max(1, ...input.picks.map(pick => pick.round), ...input.swaps.map(swap => swap.round))
  if (input.teams.length * input.teams.length * Math.max(1, input.futurePickYears + 1) * maxRound > MAX_SCRATCH_ELEMENTS) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection allocation for league ${input.leagueId}`, revision)
  }
  // The engine allocates the projection list (picks x teams), the planned-roster future values
  // ((years + 1) x Q) and per-season status/rank/entering arrays (years x Q), where Q is players plus the
  // round x team pending rookie slots.
  const years = Math.max(1, input.futurePickYears)
  const rosterQueue = input.players.length + maxRound * input.teams.length
  const projectionScratch = input.picks.length * input.teams.length
    + (years + 1) * rosterQueue + (years * rosterQueue * 8) + years * input.teams.length * 2
    + years * maxRound * input.teams.length * 4
  if (input.picks.length * input.teams.length > MAX_SCRATCH_ELEMENTS || projectionScratch > MAX_SCRATCH_ELEMENTS) {
    throw new UnsupportedPickLeagueError(`Unsupported pick projection allocation for league ${input.leagueId}`, revision)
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

type Simulation = { input: PickSlotInput; rows: PickSlotRow[] }

// The daily cutoff is `today`, not the read watermark. Compare only on retry, within one work unit;
// a new quote or watermark needs new prices and a new conditional save, not another season simulation.
function simulationInputs(input: PickSlotInput) {
  return JSON.stringify({ ...input, pricing: undefined, readAt: undefined })
}

export function buildDailyPickRefresh(input: PickSlotInput, previous?: Simulation): { projectionRows: PickSlotRow[]; priceRows: PriceRefreshRow[]; pricing: PickPredictionInput } {
  validateProjectionDimensions(input)
  const projectionRows = !input.picks.length ? []
    : previous && simulationInputs(input) === simulationInputs(previous.input) ? previous.rows : buildPickSlotRows(input)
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
// Returns true for a runnable successor id and false when the continuation already completed earlier, so a
// replayed predecessor finishes as success without reporting continued work.
async function continueStage(rpc: Rpc, workId: number | null, sourceVersion: string | null,
  stage: 'current' | 'history', after: string | null, retries: number): Promise<boolean> {
  if (workId == null) throw new Error('Pick work cannot continue without its work lease')
  const id = await rpc('continue_pick_history', {
    p_work_id: workId, p_after: after && after !== PICK_HISTORY_START ? after : null,
    p_source_version: sourceVersion, p_stage: stage, p_retries: Math.max(0, Math.trunc(retries)),
  })
  if (id == null) return false
  if (Number(id) === -2) return true
  if (Number(id) < 0) throw new Error('Pick continuation recovery is exhausted.')
  return true
}
const yieldCurrentStage = async (rpc: Rpc, workId: number | null, sourceVersion: string | null,
  retries: number): Promise<RefreshSummary> => {
  const continued = await continueStage(rpc, workId, sourceVersion, 'current', null, retries)
  return { updated: 0, projected: 0, priced: 0, bytes: 0, ...(continued ? { continued: true } : {}) }
}

async function saveRefresh(rpc: Rpc, leagueId: string, project: boolean, projectionRows: PickSlotRow[], pricing: PickPredictionInput,
  priceRows: PriceRefreshRow[], readAt: string, workId: number | null): Promise<RefreshSummary> {
  const result = await rpc('save_pick_slot_refresh', {
    p_league_id: leagueId, p_project: project, p_projection_rows: projectionRows, p_price_rows: priceRows,
    p_version: SLOT_PROJECTION_VERSION, p_read_at: readAt, p_source_version: pricing.sourceVersion,
    p_membership: pricing.membership, p_work_id: workId,
    ...(pricing.eligibilityRevision == null ? {} : { p_eligibility_revision: pricing.eligibilityRevision }),
  }) as RefreshSummary
  return { ...result, updated: Number(result.updated), projected: Number(result.projected), priced: Number(result.priced),
    bytes: JSON.stringify({ projectionRows, priceRows }).length, ...(result.stale ? { stale: result.stale } : {}) }
}

// History starts at its persisted cursor, or from the first page when its stage was persisted after the
// current stage committed. Each accepted page is durable; budget stops and spent retries are carried in the
// successor payload so a new queue item never resets the three-attempt bound.
export async function repriceLeagueHistory(rpc: Rpc, leagueId: string, sourceVersion: string | null,
  workId: number | null, historyAfter: string | null, budget: PickWorkBudget = legacyBudget,
  initialRetries = 0): Promise<RefreshSummary> {
  let after = historyAfter && historyAfter !== PICK_HISTORY_START ? historyAfter : PICK_HISTORY_START
  let updated = 0, priced = 0, bytes = 0, attempts = 0
  let retries = Math.max(0, Math.trunc(initialRetries))
  const stop = async (carriedRetries: number) => {
    const continued = await continueStage(rpc, workId, sourceVersion, 'history', after, carriedRetries)
    return { updated, projected: 0, priced, bytes, ...(continued ? { continued: true } : {}) }
  }
  const within = () => budget.hasWallHeadroom() && (budget.withinLimits ? budget.withinLimits() : true)
  const canStart = () => budget.canStart ? budget.canStart() : within()
  const canAttempt = () => within() && (budget.cpuAvailable() ? budget.canContinue() : attempts === 0)
  for (;;) {
    // Unavailable CPU permits at most one attempted page; wall headroom and supported CPU limits are
    // checked separately. A spent retry still yields with its count carried.
    if (!canAttempt() || !canStart()) return await stop(retries)
    attempts += 1
    const input = await rpc('get_pick_prediction_page', {
      p_league_id: leagueId, p_after: after === PICK_HISTORY_START ? null : after, p_limit: 128,
    }) as PickPredictionInput
    validatePricingInput(input)
    if (!canStart()) return await stop(retries)
    const priceRows = buildPriceRows(input)
    if (!canStart() || !within() || (budget.cpuAvailable() && !budget.canContinue())) return await stop(retries)
    bytes += JSON.stringify(input).length
    if (!currentSource(input, sourceVersion)) return { updated, projected: 0, priced, bytes, stale: 'source' }
    if (!input.nextCursor) return { updated, projected: 0, priced, bytes }
    const saved = await rpc('save_pick_price_page', {
      p_league_id: leagueId, p_price_rows: priceRows, p_read_at: input.readAt,
      p_source_version: input.sourceVersion, p_membership: input.membership, p_work_id: workId,
      ...(input.eligibilityRevision == null ? {} : { p_eligibility_revision: input.eligibilityRevision }),
    }) as { updated: number; priced?: number; stale?: string }
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (saved.stale === 'source') return { updated, projected: 0, priced, bytes, stale: 'source' }
    if (saved.stale) {
      retries += 1
      if (retries >= 3) throw new Error(`Historical pick prices stayed stale: ${saved.stale}`)
      if (!within() || !budget.canContinue()) return await stop(retries)
      continue
    }
    retries = 0
    updated += Number(saved.updated)
    priced += Number(saved.priced ?? 0)
    after = input.nextCursor
    if (!input.hasMore) return { updated, projected: 0, priced, bytes }
    if (!within() || !budget.canContinue()) return await stop(0)
  }
}

async function refreshHistory(rpc: Rpc, leagueId: string, sourceVersion: string | null, workId: number | null,
  historyAfter: string | null, budget: PickWorkBudget = legacyBudget, initialRetries = 0): Promise<RefreshSummary> {
  if (!sourceVersion) return { updated: 0, projected: 0, priced: 0, bytes: 0, stale: 'source' }
  const history = await repriceLeagueHistory(rpc, leagueId, sourceVersion, workId, historyAfter, budget, initialRetries)
  if (history.stale === 'lease') throw new Error('Work lease is no longer current')
  return history
}

async function finishCurrentIntoHistory(rpc: Rpc, leagueId: string, sourceVersion: string | null, workId: number | null,
  saved: RefreshSummary, prefixBytes: number, budget: PickWorkBudget, historyCurrent = false): Promise<RefreshSummary> {
  const currentUpdated = Number(saved.updated), currentProjected = Number(saved.projected ?? 0)
  const currentPriced = Number(saved.priced ?? 0), currentBytes = prefixBytes + Number(saved.bytes ?? 0)
  if (!sourceVersion || historyCurrent) return { updated: currentUpdated, projected: currentProjected, priced: currentPriced, bytes: currentBytes }
  const within = () => budget.hasWallHeadroom() && (budget.withinLimits ? budget.withinLimits() : true)
  // A supported reading that spent its CPU budget, or spent wall headroom, yields directly to the first
  // history page. An unavailable reading may still attempt one 128-pick page inside its one-unit fallback.
  if (!within() || (budget.cpuAvailable() && !budget.canContinue())) {
    const continued = await continueStage(rpc, workId, sourceVersion, 'history', null, 0)
    return { updated: currentUpdated, projected: currentProjected, priced: currentPriced, bytes: currentBytes,
      ...(continued ? { continued: true } : {}) }
  }
  const history = await refreshHistory(rpc, leagueId, sourceVersion, workId, null, budget, 0)
  return { updated: currentUpdated + history.updated, projected: currentProjected,
    priced: currentPriced + history.priced, bytes: currentBytes + history.bytes,
    ...(history.stale ? { stale: history.stale } : {}), ...(history.continued ? { continued: true } : {}) }
}

async function refreshLeagueSlotProjection(rpc: Rpc, leagueId: string, workId: number | null,
  paged = false, historyAfter: string | null = null, budget: PickWorkBudget = legacyBudget,
  sourceVersion: string | null = null, initialRetries = 0): Promise<RefreshSummary> {
  if (paged && historyAfter && historyAfter !== PICK_HISTORY_START) {
    return await refreshHistory(rpc, leagueId, sourceVersion, workId, historyAfter, budget, initialRetries)
  }
  let retries = Math.max(0, Math.trunc(initialRetries))
  const within = () => budget.hasWallHeadroom() && (budget.withinLimits ? budget.withinLimits() : true)
  let previous: Simulation | undefined
  // Reserve measured stage headroom before a noninterruptible build or save: a supported reading must pass the
  // earlier admission cutoff, while unavailable CPU still admits the one-unit fallback inside the absolute limits.
  const canStart = () => budget.canStart ? budget.canStart() : within()
  for (;;) {
    if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
    const input = await rpc('get_pick_slot_inputs', { p_league_id: leagueId, ...(paged ? { p_include_history: false } : {}) }) as PickSlotInput | null
    if (!input) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
    validateProjectionDimensions(input)
    if (input.teams.length < 2) return { updated: 0, projected: 0, priced: 0, bytes: 0 }
    if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, input.pricing.sourceVersion ?? sourceVersion, retries)
    const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(input, previous)
    previous = { input, rows: projectionRows }
    if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, input.pricing.sourceVersion ?? sourceVersion, retries)
    const saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, input.readAt, workId)
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (!saved.stale) {
      if (!paged) return saved
      return await finishCurrentIntoHistory(rpc, leagueId, pricing.sourceVersion ?? sourceVersion, workId,
        saved, JSON.stringify(input).length, budget, saved.historyCurrent === true)
    }
    retries += 1
    if (retries >= 3) throw new Error(`Pick slot refresh stayed stale: ${saved.stale}.`)
    if (paged && workId != null && (!((budget.withinLimits ?? budget.hasWallHeadroom)()) || !budget.canContinue())) {
      return await yieldCurrentStage(rpc, workId, pricing.sourceVersion ?? sourceVersion, retries)
    }
  }
}

export async function priceLeaguePicks(rpc: Rpc, leagueId: string, sourceVersion: string | null, refreshMissingOdds: boolean,
  workId: number | null = null, paged = false, historyAfter: string | null = null,
  budget: PickWorkBudget = legacyBudget, initialRetries = 0): Promise<RefreshSummary> {
  if (paged && historyAfter && historyAfter !== PICK_HISTORY_START) {
    return await refreshHistory(rpc, leagueId, sourceVersion, workId, historyAfter, budget, initialRetries)
  }
  let retries = Math.max(0, Math.trunc(initialRetries))
  let previous: Simulation | undefined
  const within = () => budget.hasWallHeadroom() && (budget.withinLimits ? budget.withinLimits() : true)
  const canStart = () => budget.canStart ? budget.canStart() : within()
  for (;;) {
    if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
    const input = await rpc('get_pick_prediction_inputs', {
      p_league_id: leagueId, ...(paged ? { p_scope: 'current' } : {}),
    }) as PickPredictionInput | null
    if (!currentSource(input, sourceVersion)) {
      return { updated: 0, projected: 0, priced: 0, bytes: input ? JSON.stringify(input).length : 0, stale: 'source' }
    }
    validatePricingInput(input)
    if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, input.sourceVersion ?? sourceVersion, retries)
    let saved: RefreshSummary, prefixBytes = JSON.stringify(input).length
    if (refreshMissingOdds && needsSlotOdds(input)) {
      const projected = await rpc('get_pick_slot_inputs', {
        p_league_id: leagueId, ...(paged ? { p_include_history: false } : {}),
      }) as PickSlotInput | null
      let projectedUsable = false
      if (projected && currentSource(projected.pricing, sourceVersion)) {
        validateProjectionDimensions(projected)
        projectedUsable = projected.teams.length >= 2
      }
      if (projectedUsable && projected) {
        if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
        const { projectionRows, priceRows, pricing } = buildDailyPickRefresh(projected, previous)
        previous = { input: projected, rows: projectionRows }
        if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
        saved = await saveRefresh(rpc, leagueId, true, projectionRows, pricing, priceRows, projected.readAt, workId)
        prefixBytes = JSON.stringify(projected).length
      } else {
        // Reserve headroom before the fallback read itself, not only after it returns.
        if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
        const fallback = await rpc('get_pick_prediction_inputs', {
          p_league_id: leagueId, ...(paged ? { p_scope: 'current' } : {}),
        }) as PickPredictionInput | null
        if (!currentSource(fallback, sourceVersion)) {
          return { updated: 0, projected: 0, priced: 0, bytes: fallback ? JSON.stringify(fallback).length : 0, stale: 'source' }
        }
        validatePricingInput(fallback)
        if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, fallback.sourceVersion ?? sourceVersion, retries)
        const rows = buildPriceRows(fallback)
        if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, fallback.sourceVersion ?? sourceVersion, retries)
        saved = await saveRefresh(rpc, leagueId, false, [], fallback, rows, fallback.readAt, workId)
        prefixBytes = JSON.stringify(fallback).length
      }
    } else {
      if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, input.sourceVersion ?? sourceVersion, retries)
      const rows = buildPriceRows(input)
      if (paged && workId != null && !canStart()) return await yieldCurrentStage(rpc, workId, input.sourceVersion ?? sourceVersion, retries)
      saved = await saveRefresh(rpc, leagueId, false, [], input, rows, input.readAt, workId)
    }
    if (saved.stale === 'lease') throw new Error('Work lease is no longer current')
    if (!saved.stale) {
      if (!paged) return saved
      return await finishCurrentIntoHistory(rpc, leagueId, sourceVersion, workId, saved, prefixBytes, budget, saved.historyCurrent === true)
    }
    retries += 1
    if (retries >= 3) throw new Error('Pick prices kept meeting newer slot odds.')
    if (paged && workId != null && (!((budget.withinLimits ?? budget.hasWallHeadroom)()) || !budget.canContinue())) {
      return await yieldCurrentStage(rpc, workId, sourceVersion, retries)
    }
  }
}

// The shared lease may attach either path. Each unit keeps its own operation and source-completion boundary.
export async function refreshPickWorkUnit(rpc: Rpc, current: PickWorkUnit, fallbackSourceVersion: string | null,
  budget: PickWorkBudget = legacyBudget): Promise<RefreshSummary> {
  // work_execute and claim_pick_work_batch overlay historyStage/historyAfter from the league progress record,
  // so retried owners and attached children never resume from a stale queued cursor.
  const stage = current.payload.historyStage
  const retries = Number.isFinite(Number(current.payload.historyRetries))
    ? Math.max(0, Math.trunc(Number(current.payload.historyRetries))) : 0
  const historyUnit = stage === 'history' || (!stage && current.payload.historyAfter && current.payload.historyAfter !== PICK_HISTORY_START)
  if (current.kind === 'pick-slot-projections') {
    if (historyUnit) return await refreshHistory(rpc, current.league_id, current.payload.sourceVersion ?? fallbackSourceVersion,
      current.id, current.payload.historyAfter ?? null, budget, stage === 'history' ? retries : 0)
    return await refreshLeagueSlotProjection(rpc, current.league_id, current.id, true,
      current.payload.historyAfter ?? null, budget, current.payload.sourceVersion ?? null, stage === 'current' ? retries : 0)
  }
  const sourceVersion = current.payload.sourceVersion ?? fallbackSourceVersion
  if (historyUnit) return await refreshHistory(rpc, current.league_id, sourceVersion,
    current.id, current.payload.historyAfter ?? null, budget, stage === 'history' ? retries : 0)
  // Source coverage and the once-only release are recorded by the queue's terminal work_finish under the
  // same lease, so a parent finishing after a child always checks the barrier after every unit is terminal.
  return await priceLeaguePicks(rpc, current.league_id, sourceVersion, true, current.id, true,
    current.payload.historyAfter ?? null, budget, stage === 'current' ? retries : 0)
}
