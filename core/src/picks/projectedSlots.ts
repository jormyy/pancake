// Projected draft slots (model slot-sim-v1): one league snapshot in, slot odds for every pick out.
// This season plays the remaining head-to-head weeks many times from each roster's daily best lineup.
// Later seasons give each team its best legal roster a year at a time, carry each earlier pick's rookie, last
// season's unused picks included, through its drafter's taxi and roster, and rank teams by shrunk roster strength
// plus noise. The fitted constants come from a backtest of simulated leagues replaying the 2021-22 to 2025-26 NBA seasons under Pancake's rules.
// The module is self-contained so scripts/generate-edge-shared.mjs can copy it into Edge unchanged.

export const SLOT_PROJECTION_VERSION = 'slot-sim-v1'

const SLOT_PROJECTION_RULES = {
    sims: 2000,
    // Player value per game: (season points + projection x blend) / (games + blend). The weekly mean is
    // scaled by the measured bias of that expectation; spreads and later-season strength use the raw value.
    projectionBlendGames: 12,
    projectionBias: 0.955,
    // Share of NBA games a healthy rostered player plays.
    healthyAvailability: 0.86,
    dayToDayAvailability: 0.5,
    dayToDayDays: 3,
    outDaysWithoutReturn: 14,
    // Weekly score spread: kappa x sqrt(0.16 x sum over starts of value^2).
    weekSpreadScale: 2.2,
    weekSpreadVariance: 0.16,
    // Lasting rest-of-season team error, points a week.
    teamOffsetSpread: 125,
    // Lineup efficiency, points scored over the bias-scaled expectation, when a league has no finished week:
    // the first live league measured 0.83 of the raw expectation, which is 0.87 of the bias-scaled one.
    defaultEfficiency: 0.87,
    minEfficiency: 0.5,
    maxEfficiency: 1.2,
    // Later seasons, indexed by years out (0 = this season).
    shrink: [1, 1, 0.8, 0.65, 0.5],
    teamSpread: [0, 180, 180, 180, 320],
    weekScoreSpread: 210,
    seasonWeeks: 16,
    gamesPerWeek: 3.45,
    // Start weight by roster rank, used for later-season strength (ranks past 20 add nothing).
    startWeights: [0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.72, 0.70, 0.67, 0.66, 0.64, 0.59, 0.54, 0.51, 0.46, 0.42],
    // Yearly change in log points per game by age, linear between knots.
    aging: [[19, 0.2], [21, 0.15], [22, 0.11], [23, 0.04], [26, 0.03], [27, -0.05], [30, -0.08], [32, -0.13], [35, -0.15], [38, -0.22]],
    unknownAgeYearlyFactor: 0.97,
    // Share of rostered-quality players (top 250 by fantasy points a game, 20 or more games) who play no NBA game
    // the next season, by age at the start of the season: 2021-22 to 2025-26, 1,250 player seasons.
    yearlyExit: [[30, 0.023], [36, 0.08]],
    yearlyExitLater: 0.11,
    // The tenth-best free agent by value sets the waiver floor: each of ten teams could claim one at that level,
    // so a good bench player is not counted as waiver-level.
    waiverFloorRank: 10,
    // Pancake's taxi rule: past his rookie season, a player with this many career regular-season games leaves taxi.
    taxiCareerGames: 65,
    // Taxi seats per team when a snapshot names none.
    taxiSlots: 3,
    // Seasons a projected rookie may stay on taxi under the games rule: one who plays half his NBA team's 82 games
    // reaches 65 career games in his second season.
    rookieTaxiSeasons: 2,
    // Rookie points per game in year one by overall rookie pick, then growth by years since the draft.
    rookieYearOne: [[3, 27], [6, 23], [10, 17.5], [20, 14.5]],
    rookieYearOneLater: 11.5,
    rookieGrowth: [1, 1.2, 1.3, 1.37, 1.42],
    // Prior for a player with no projection and no games, by NBA draft number.
    noDataPrior: [[3, 27], [6, 23], [10, 17.5], [20, 14.5], [30, 12]],
    noDataPriorLater: 8.5,
    noDataPriorUnknown: 10,
} as const

type SlotPlayerLocation = 'active' | 'ir' | 'taxi'
export type SlotPlayerInjury = 'out' | 'day-to-day' | null

export type SlotSnapshotPlayer = {
    team: number
    location: SlotPlayerLocation
    projection: number | null
    seasonPoints: number
    seasonGames: number
    age: number | null
    nbaTeam: number | null
    injury: SlotPlayerInjury
    returnDay: number | null
    nbaDraftNumber?: number | null
    // Last season year this player may stay on taxi, from lastTaxiYear; absent or null when nothing limits it.
    taxiLastYear?: number | null
}

// A healthy unrostered player; the tenth best of them, or the last when fewer, sets the waiver floor.
export type SlotSnapshotFreeAgent = Pick<SlotSnapshotPlayer, 'projection' | 'seasonPoints' | 'seasonGames'>

type SlotSnapshotRecord = { wins: number; losses: number; ties: number; pointsFor: number }

export type SlotSnapshotWeek = {
    firstDay: number
    lastDay: number
    pairs: number[]
    scored?: number[] | null
    expected?: (number | null)[] | null
}

// slot: the pick's place in its round, 1 first, once the league's draft order sets it; absent or null before that.
type SlotSnapshotPick = { year: number; round: number; original: number; owner: number; slot?: number | null }

// An open swap: at that year's draft, holder takes counterparty's pick in the round when it comes earlier than
// his own, which then goes to the counterparty pick's owner.
type SlotSnapshotSwap = { year: number; round: number; holder: number; counterparty: number }

export type SlotProjectionSnapshot = {
    seasonYear: number
    lastYear: number
    rounds: number
    snake: boolean
    starters: number
    teams: SlotSnapshotRecord[]
    previousTeams?: SlotSnapshotRecord[] | null
    nbaTeamsByDay: number[]
    weeks: SlotSnapshotWeek[]
    players: SlotSnapshotPlayer[]
    picks: SlotSnapshotPick[]
    efficiency?: number | null
    // Active players a team may hold, IR and taxi aside; ranks past the start weights' 20 add nothing either way.
    rosterSize?: number | null
    freeAgents?: SlotSnapshotFreeAgent[] | null
    // Taxi seats per team, and the most seasons a drafted rookie may spend there: null or absent when only the
    // games rule ends his taxi time.
    taxiSlots?: number | null
    taxiSeasons?: number | null
    swaps?: SlotSnapshotSwap[] | null
}

export type SlotProjectionOptions = { sims?: number; seed?: number }

export type SlotProjectionResult = {
    version: typeof SLOT_PROJECTION_VERSION
    teams: number
    efficiency: number
    // Points a game of the tenth-best free agent: in later seasons nobody below it stays active.
    waiverFloor: number
    // Row i holds pick i's chance of each slot 1..teams; a row of zeros means no projection.
    odds: Float64Array
    expected: Float64Array
    // One team per slot in each year and round; 0 when the pick has no projection.
    projectedSlot: Int16Array
}

const NORMAL_TABLE_SIZE = 65536

function inverseNormal(p: number): number {
    const a0 = -39.69683028665376, a1 = 220.9460984245205, a2 = -275.9285104469687, a3 = 138.357751867269, a4 = -30.66479806614716, a5 = 2.506628274631
    const b0 = -54.47609879822406, b1 = 161.5858368580409, b2 = -155.6989798598866, b3 = 66.80131188771972, b4 = -13.28068155288572
    const c0 = -0.007784894002430293, c1 = -0.3223964580411365, c2 = -2.400758277161838, c3 = -2.549732539343734, c4 = 4.374664141464968, c5 = 2.938163982698783
    const d0 = 0.007784695709041462, d1 = 0.3224671290700398, d2 = 2.445134137142996, d3 = 3.754408661907416
    const q = Math.min(p, 1 - p)
    if (q > 0.02425) {
        const r = p - 0.5, s = r * r
        return (((((a0 * s + a1) * s + a2) * s + a3) * s + a4) * s + a5) * r / (((((b0 * s + b1) * s + b2) * s + b3) * s + b4) * s + 1)
    }
    const r = Math.sqrt(-2 * Math.log(q))
    const x = (((((c0 * r + c1) * r + c2) * r + c3) * r + c4) * r + c5) / ((((d0 * r + d1) * r + d2) * r + d3) * r + 1)
    return p < 0.5 ? x : -x
}

// Normal draws are table lookups: the top 16 bits of a xorshift word pick one of 65,536 equal-probability
// quantiles, which keeps a draw to a shift and a load.
let normalTable: Float64Array | null = null
function normals(): Float64Array {
    if (normalTable) return normalTable
    const table = new Float64Array(NORMAL_TABLE_SIZE)
    // The quantiles are dyadic, so 1 - p is exact and the upper half is the lower half negated bit for bit.
    for (let i = 0; i < NORMAL_TABLE_SIZE / 2; i++) {
        table[i] = inverseNormal((i + 0.5) / NORMAL_TABLE_SIZE)
        table[NORMAL_TABLE_SIZE - 1 - i] = -table[i]
    }
    normalTable = table
    return table
}

function lookup(knots: readonly (readonly [number, number])[], key: number, later: number): number {
    for (let i = 0; i < knots.length; i++) if (key <= knots[i][0]) return knots[i][1]
    return later
}

function agingStep(age: number): number {
    const knots = SLOT_PROJECTION_RULES.aging
    if (age <= knots[0][0]) return knots[0][1]
    for (let i = 1; i < knots.length; i++) {
        if (age <= knots[i][0]) {
            const a0 = knots[i - 1][0], v0 = knots[i - 1][1]
            return v0 + (knots[i][1] - v0) * (age - a0) / (knots[i][0] - a0)
        }
    }
    return knots[knots.length - 1][1]
}

function rookiePointsPerGame(overallPick: number, yearsSinceDraft: number): number {
    const growth = SLOT_PROJECTION_RULES.rookieGrowth
    return lookup(SLOT_PROJECTION_RULES.rookieYearOne, overallPick, SLOT_PROJECTION_RULES.rookieYearOneLater)
        * growth[Math.min(growth.length - 1, Math.max(0, yearsSinceDraft - 1))]
}

export function playerValue(player: SlotSnapshotFreeAgent & Partial<Pick<SlotSnapshotPlayer, 'nbaDraftNumber' | 'injury'>>): number {
    const rules = SLOT_PROJECTION_RULES
    const games = Math.max(0, player.seasonGames || 0)
    const points = games > 0 ? player.seasonPoints || 0 : 0
    let prior = player.projection
    // An injured player's projection reads 0 while he sits out; his availability already counts the missed games.
    if (prior == null || !Number.isFinite(prior) || (prior <= 0 && player.injury)) {
        if (games > 0) prior = points / games
        else prior = player.nbaDraftNumber == null ? rules.noDataPriorUnknown : lookup(rules.noDataPrior, player.nbaDraftNumber, rules.noDataPriorLater)
    }
    return Math.max(0, (points + prior * rules.projectionBlendGames) / (games + rules.projectionBlendGames))
}

export type TaxiTenure = {
    seasonYear: number
    // Season year the player's taxi time started; null counts it from this season.
    taxiStart: number | null
    taxiMaxSeasons: number | null
    careerGames: number | null
    seasonGames: number
    // His NBA team's regular-season games played so far and still to play this season.
    teamGamesPlayed: number
    teamGamesLeft: number
}

// The last season year a taxi player may stay there under Pancake's rules: no more than the league's maximum
// seasons on taxi, and only while a rookie or short of 65 career games. Null when neither rule will end it.
export function lastTaxiYear(tenure: TaxiTenure): number | null {
    let last = Infinity
    if (tenure.taxiMaxSeasons != null) last = (tenure.taxiStart ?? tenure.seasonYear) + tenure.taxiMaxSeasons - 1
    if (tenure.careerGames != null) {
        // His share of his team's games, shrunk toward half over five games so a new season's first nights do not
        // decide it, carries the rest of this season and each full season after it. Every later season starts past
        // his rookie season, so the career count he carries into it decides whether he may stay.
        const pace = Math.min(1, (tenure.seasonGames + 2.5) / (tenure.teamGamesPlayed + 5))
        const short = SLOT_PROJECTION_RULES.taxiCareerGames - tenure.careerGames - pace * tenure.teamGamesLeft
        const perSeason = pace * (tenure.teamGamesPlayed + tenure.teamGamesLeft)
        const seasons = short <= 0 ? 0 : perSeason > 0 ? Math.ceil(short / perSeason) : Infinity
        last = Math.min(last, tenure.seasonYear + seasons)
    }
    return Number.isFinite(last) ? last : null
}

// Splits slot odds into early, middle and late thirds of the draft by how much of each slot falls in each third:
// in a 10-team draft, slot 4 spans 3 to 4 and counts one third early and two thirds middle.
export function slotOddsToThirds(odds: ArrayLike<number>, teams = odds.length): { early: number; mid: number; late: number } {
    const lower = teams / 3, upper = teams * 2 / 3
    let early = 0, mid = 0, late = 0
    for (let s = 0; s < teams; s++) {
        const p = odds[s]
        if (!p) continue
        const e = Math.max(0, Math.min(s + 1, lower) - s)
        const l = Math.max(0, s + 1 - Math.max(s, upper))
        early += p * e
        late += p * l
        mid += p * (1 - e - l)
    }
    const total = early + mid + late
    return total > 0 ? { early: early / total, mid: mid / total, late: late / total } : { early: 0, mid: 1, late: 0 }
}

// A player's share of his NBA team's games: early before day until, healthy from then on.
function injuredUntil(player: SlotSnapshotPlayer): number {
    const rules = SLOT_PROJECTION_RULES
    if (player.injury === 'out') return player.returnDay == null || !Number.isFinite(player.returnDay) ? rules.outDaysWithoutReturn : player.returnDay
    return player.injury === 'day-to-day' ? rules.dayToDayDays : 0
}
function injuredShare(player: SlotSnapshotPlayer): number {
    const rules = SLOT_PROJECTION_RULES
    return player.injury === 'out' ? 0 : player.injury === 'day-to-day' ? rules.dayToDayAvailability : rules.healthyAvailability
}

// Grow-only typed-array pools shared across calls, so a daily run over many leagues allocates no new simulation
// memory after the first league and hot functions pass only scalar args instead of 80+ typed-array parameters.
let scratch: Map<string, Float64Array | Int32Array> | null = null
function f64(name: string, length: number): Float64Array {
    scratch ??= new Map()
    let buffer = scratch.get(name) as Float64Array | undefined
    if (!buffer || buffer.length < length) { buffer = new Float64Array(Math.max(length, 16)); scratch.set(name, buffer) }
    return buffer
}
function i32(name: string, length: number): Int32Array {
    scratch ??= new Map()
    let buffer = scratch.get(name) as Int32Array | undefined
    if (!buffer || buffer.length < length) { buffer = new Int32Array(Math.max(length, 16)); scratch.set(name, buffer) }
    return buffer
}
function growF64(buf: Float64Array, length: number): Float64Array {
    return buf.length > 0 && buf.length >= length ? buf : new Float64Array(Math.max(length, 16))
}
function growI32(buf: Int32Array, length: number): Int32Array {
    return buf.length > 0 && buf.length >= length ? buf : new Int32Array(Math.max(length, 16))
}

const E_F64: Float64Array = new Float64Array(0)
const E_I32: Int32Array = new Int32Array(0)
let sPairIdx = E_I32, sPairData = E_F64
let sWins0 = E_F64, sFinalGames = E_F64, sPoints0 = E_F64
let sBaseStrength = E_F64, sShrink = E_F64, sNoise = E_F64, sCounts = E_I32
let sOwner = E_I32, sSwapFirst = E_I32, sSwapSecond = E_I32, sSwapHolder = E_I32
let sFlatStart = E_I32, sFlatSlot = E_I32, sFlatBase = E_I32, sFlatDigit = E_I32
let sFlatAt = E_I32, sFlatLast = E_I32, sFlatReversed = E_I32, sDraftHolder = E_I32
let sRookieValue = E_F64, sWeightAt = E_F64
let sMemberStart = E_I32, sMembers = E_I32, sLater = E_F64, sTaxiEnd = E_I32, sStatus = E_I32
let sEnteringId = E_I32, sEnteringNow = E_F64, sEnteringNext = E_F64, sEnteringState = E_I32
let sEnteringEnded = E_I32, sEnteringCount = E_I32
let sRookieAt = E_I32, sRookieLast = E_I32, sRookieState = E_I32, sTeamRookies = E_I32, sTeamCount = E_I32
let sDrawState = E_I32, sDiverged = E_I32
let sCId = E_I32, sCNow = E_F64, sCNext = E_F64, sCState = E_I32, sCEnded = E_I32
let sKeep = E_F64, sAct = E_I32, sActKeep = E_F64, sTax = E_I32, sVal = E_F64
let sNodeKey = E_I32, sNodeStrength = E_F64, sNodeDigit = E_I32, sNodeDigitBase = E_I32
let sNodeChild = E_I32, sNodeNext = E_I32, sNodeCount = new Int32Array(4)
let sNode = E_I32, sLive = E_I32, sEdge = E_I32, sDrafted = E_I32
let sSnapStart = E_I32, sSnapRookies = E_I32, sSnapDiffs = E_I32, sSnapDiverged = E_I32
let sSnapPool = E_I32
let sWins = E_F64, sPoints = E_F64, sOffset = E_F64, sKey = E_F64, sKey2 = E_F64
let sStrength = E_F64, sOrder = E_I32, sSlotOf = E_I32, sTeamAt = E_I32

// Interleaved L1-resident open-addressed hash table (32 KB = 2048 x 4 Int32s: [epoch, parent, key, child])
// for multi-rookie trie edges, reset in O(1) via generation stamp. Overflow falls back to linked list.
const HT_SIZE = 2048
const HT_MASK = HT_SIZE - 1
const HT_LOAD_LIMIT = 1400
let htEpoch = 0
let sHt = new Int32Array(HT_SIZE * 4)

function nextHashEpoch(): number {
    htEpoch += 1
    if (htEpoch >= 0x7fffffff) {
        sHt.fill(0)
        htEpoch = 1
    }
    return htEpoch
}

// A long-lived isolate that also serves requests drops every buffer that grew once its batch is done.
/** @public Imported through the generated edge copy. */
export function releaseSlotScratch(): void {
    scratch = null
    normalTable = null
    sPairIdx = sCounts = sOwner = sSwapFirst = sSwapSecond = sSwapHolder = sFlatStart = sFlatSlot = sFlatBase =
        sFlatDigit = sFlatAt = sFlatLast = sFlatReversed = sDraftHolder = sMemberStart = sMembers = sTaxiEnd =
        sStatus = sEnteringId = sEnteringState = sEnteringEnded = sEnteringCount = sRookieAt = sRookieLast =
        sRookieState = sTeamRookies = sTeamCount = sDrawState = sDiverged = sCId = sCState = sCEnded = sAct = sTax =
        sNodeKey = sNodeDigit = sNodeDigitBase = sNodeChild = sNodeNext = sNode = sLive = sEdge = sDrafted =
        sSnapStart = sSnapRookies = sSnapDiffs = sSnapDiverged = sSnapPool = sOrder = sSlotOf = sTeamAt = E_I32
    sPairData = sWins0 = sFinalGames = sPoints0 = sBaseStrength = sShrink = sNoise = sRookieValue = sWeightAt =
        sLater = sEnteringNow = sEnteringNext = sCNow = sCNext = sKeep = sActKeep = sVal = sNodeStrength = sWins =
        sPoints = sOffset = sKey = sKey2 = sStrength = E_F64
}

/** @public Read by the edge batch tests; core/tests/projectedSlotsMemory.test.ts holds it to the memory really kept. */
export const slotScratchBytes = (): number => [
    ...(scratch?.values() ?? []), normalTable,
    sPairIdx, sCounts, sOwner, sSwapFirst, sSwapSecond, sSwapHolder, sFlatStart, sFlatSlot, sFlatBase, sFlatDigit,
    sFlatAt, sFlatLast, sFlatReversed, sDraftHolder, sMemberStart, sMembers, sTaxiEnd, sStatus, sEnteringId,
    sEnteringState, sEnteringEnded, sEnteringCount, sRookieAt, sRookieLast, sRookieState, sTeamRookies, sTeamCount,
    sDrawState, sDiverged, sCId, sCState, sCEnded, sAct, sTax, sNodeKey, sNodeDigit, sNodeDigitBase, sNodeChild,
    sNodeNext, sNode, sLive, sEdge, sDrafted, sSnapStart, sSnapRookies, sSnapDiffs, sSnapDiverged, sSnapPool, sOrder,
    sSlotOf, sTeamAt, sPairData, sWins0, sFinalGames, sPoints0, sBaseStrength, sShrink, sNoise, sRookieValue,
    sWeightAt, sLater, sEnteringNow, sEnteringNext, sCNow, sCNext, sKeep, sActKeep, sVal, sNodeStrength, sWins,
    sPoints, sOffset, sKey, sKey2, sStrength,
].reduce((sum, buffer) => sum + (buffer?.byteLength ?? 0), 0)

function rankDraftOrder(order: Int32Array, n: number, winRate: Float64Array, perGame: Float64Array): void {
    for (let i = 0; i < n; i++) order[i] = i
    for (let i = 1; i < n; i++) {
        const v = order[i]
        let j = i - 1
        while (j >= 0 && (winRate[order[j]] > winRate[v] || (winRate[order[j]] === winRate[v] && perGame[order[j]] < perGame[v]))) {
            order[j + 1] = order[j]
            j--
        }
        order[j + 1] = v
    }
}

// Player values and rosters: each team's player indices sit in one slice of roster, best value first.
function orderRosters(snapshot: SlotProjectionSnapshot, n: number) {
    const players = snapshot.players
    const P = players.length
    const value = f64('value', P)
    const rosterStart = i32('rosterStart', n + 1), rosterFill = i32('rosterFill', n), roster = i32('roster', P)
    rosterStart.fill(0, 0, n + 1)
    for (let i = 0; i < P; i++) {
        value[i] = playerValue(players[i])
        const t = players[i].team
        if (t >= 0 && t < n) rosterStart[t + 1]++
    }
    for (let t = 0; t < n; t++) { rosterStart[t + 1] += rosterStart[t]; rosterFill[t] = rosterStart[t] }
    for (let i = 0; i < P; i++) {
        const t = players[i].team
        if (t >= 0 && t < n) roster[rosterFill[t]++] = i
    }
    for (let t = 0; t < n; t++) {
        for (let k = rosterStart[t] + 1; k < rosterStart[t + 1]; k++) {
            const v = roster[k]
            let j = k - 1
            while (j >= rosterStart[t] && value[roster[j]] < value[v]) { roster[j + 1] = roster[j]; j-- }
            roster[j + 1] = v
        }
    }
    return { value, rosterStart, roster }
}

const GONE = 0, ON_ROSTER = 1, ON_TAXI = 2
// A taxi season no player reaches: nothing limits his taxi time.
const NO_TAXI_LIMIT = 0x3fffffff

// Each team's slot in last season's draft order, 1 first, from its final standings by the draft rule; false when
// the snapshot has no final standings.
function previousDraftOrder(snapshot: SlotProjectionSnapshot, n: number, previousSlot: Int32Array): boolean {
    const previous = snapshot.previousTeams && snapshot.previousTeams.length === n ? snapshot.previousTeams : null
    if (!previous) return false
    const rate = f64('previousRate', n), perGame = f64('previousPerGame', n), order = i32('previousOrder', n)
    for (let t = 0; t < n; t++) {
        const team = previous[t]
        const g = Math.max(1, team.wins + team.losses + team.ties)
        rate[t] = (team.wins + 0.5 * team.ties) / g
        perGame[t] = team.pointsFor / g
    }
    rankDraftOrder(order, n, rate, perGame)
    for (let s = 0; s < n; s++) previousSlot[order[s]] = s + 1
    return true
}

// The slot in its round, 1 first, of one of last season's picks: its place in the draft order once the order is set,
// as a tie the draft broke by its own rule may leave it, else the one last season's final standings give it; 0 when
// neither is known.
function previousPickSlot(pick: SlotSnapshotPick, n: number, snake: boolean, hasPrevious: boolean, previousSlot: Int32Array): number {
    if (pick.slot != null && pick.slot >= 1 && pick.slot <= n) return pick.slot
    if (!hasPrevious) return 0
    return snake && pick.round % 2 === 0 ? n + 1 - previousSlot[pick.original] : previousSlot[pick.original]
}

// Last season's picks not yet used: the draft at this season's start makes each a rookie on its drafter's taxi, in
// the slot previousPickSlot gives it, and runs each open swap as projectPickSlots does. A used pick's rookie is
// already a rostered player, so only unused picks count. Fills each rookie's drafter and overall pick, 0 first,
// and returns how many there are.
function pendingRookies(
    snapshot: SlotProjectionSnapshot, n: number, rounds: number, hasPrevious: boolean, previousSlot: Int32Array, pendingTeam: Int32Array,
    pendingPick: Int32Array,
): number {
    const year = snapshot.seasonYear - 1
    const owner = i32('pendingOwner', rounds * n), drafter = i32('pendingDrafter', rounds * n), swapped = i32('pendingSwapped', rounds * n)
    const slot = i32('pendingSlot', rounds * n)
    owner.fill(-1, 0, rounds * n)
    swapped.fill(0, 0, rounds * n)
    for (const pick of snapshot.picks) {
        if (pick.year !== year || pick.round < 1 || pick.round > rounds) continue
        if (pick.original < 0 || pick.original >= n || pick.owner < 0 || pick.owner >= n) continue
        const p = (pick.round - 1) * n + pick.original
        slot[p] = previousPickSlot(pick, n, snapshot.snake, hasPrevious, previousSlot)
        if (slot[p] > 0) owner[p] = pick.owner
    }
    for (let p = 0; p < rounds * n; p++) drafter[p] = owner[p]
    for (const swap of snapshot.swaps ?? []) {
        const h = swap.holder, c = swap.counterparty
        if (swap.year !== year || swap.round < 1 || swap.round > rounds || h < 0 || h >= n || c < 0 || c >= n || h === c) continue
        const first = (swap.round - 1) * n
        if (owner[first + h] !== h || owner[first + c] < 0 || swapped[first + h] === 1 || swapped[first + c] === 1) continue
        swapped[first + h] = 1
        swapped[first + c] = 1
        if (slot[first + c] < slot[first + h]) {
            drafter[first + h] = owner[first + c]
            drafter[first + c] = h
        }
    }
    let count = 0
    for (let p = 0; p < rounds * n; p++) {
        if (owner[p] < 0) continue
        pendingTeam[count] = drafter[p]
        pendingPick[count++] = p - p % n + slot[p] - 1
    }
    return count
}

// One team's season: each of its m players' value this season (now) and next (next), place (state) and whether
// his taxi time has ended (ended). Keep-or-drop calls take the better of this season's value and next, the leeway a
// developing rookie earns: an active player is dropped for a waiver-level one when neither beats the floor, and the
// best rosterSize by it stay active. A taxi player moves up when he beats the waiver floor and, on a full roster,
// beats the active player with the lowest keep value both this season and by keep value, who is then dropped; once
// his taxi time ends he must move up on his keep value or go. The taxi seats go to the best prospects by keep value, the
// rest dropped. This season (settle 0) the roster stands as it is: only last season's picks, which join the taxi,
// are placed, moving up only when they may not stay on taxi. Returns the strength of the active players before
// scaling, waiver-level players filling the open spots.
function seasonStep(m: number, settle: number, rosterSize: number, seats: number, depth: number, floor: number): number {
    const now = sCNow, next = sCNext, state = sCState, ended = sCEnded
    const weightAt = sWeightAt, keep = sKeep, act = sAct, actKeep = sActKeep, tax = sTax, val = sVal
    let a = 0, x = 0
    for (let k = 0; k < m; k++) {
        const s = state[k]
        if (s === GONE) continue
        const v = now[k] > next[k] ? now[k] : next[k]
        keep[k] = v
        if (s === ON_ROSTER) {
            if (settle === 1 && v <= floor) { state[k] = GONE; continue }
            let j = a++
            while (j > 0 && actKeep[j - 1] < v) { act[j] = act[j - 1]; actKeep[j] = actKeep[j - 1]; j-- }
            act[j] = k
            actKeep[j] = v
        } else {
            let j = x++
            while (j > 0 && keep[tax[j - 1]] < v) { tax[j] = tax[j - 1]; j-- }
            tax[j] = k
        }
    }
    if (settle === 1 && a > rosterSize) {
        for (let j = rosterSize; j < a; j++) state[act[j]] = GONE
        a = rosterSize
    }
    let seated = 0
    for (let j = 0; j < x; j++) {
        const k = tax[j], v = now[k], kv = keep[k], end = ended[k]
        let up = false
        if (a < rosterSize) up = (settle === 1 && v > floor) || (end === 1 && kv > floor)
        else {
            const w = act[a - 1]
            up = kv > actKeep[a - 1] && ((settle === 1 && v > now[w] && v > floor) || (end === 1 && kv > floor))
            if (up) { state[w] = GONE; a-- }
        }
        if (up) {
            state[k] = ON_ROSTER
            let i = a++
            while (i > 0 && actKeep[i - 1] < kv) { act[i] = act[i - 1]; actKeep[i] = actKeep[i - 1]; i-- }
            act[i] = k
            actKeep[i] = kv
        } else if (end === 1 || seated === seats) state[k] = GONE
        else seated++
    }
    for (let j = 0; j < a; j++) {
        const v = now[act[j]]
        let i = j
        while (i > 0 && val[i - 1] < v) { val[i] = val[i - 1]; i-- }
        val[i] = v
    }
    let sum = 0, i = 0, open = rosterSize - a
    for (let k = 0; k < depth; k++) {
        if (open > 0 && (i >= a || floor >= val[i])) { sum += weightAt[k] * floor; open-- }
        else sum += weightAt[k] * val[i++]
    }
    return sum
}

// Later seasons: each team fields its best legal roster, as a manager would (see seasonStep). A player's value ages a
// year at a time and is discounted by the chance he has left the NBA, a waiver-level player taking his place. Last
// season's unused picks join their drafters' taxi this season as rookies (see pendingRookies), players P and up.
// Each team's players are listed from memberStart[t] in members; taxiEnd[i] is the last season, 0 this one, player i
// may stay on taxi. status[y * Q + i] is player i's place after season y and strength[y * n + t] team t's strength
// before scaling, which a draw reads until its rookies make a team differ (see teamSeason).
function planSeasons(
    snapshot: SlotProjectionSnapshot, n: number, years: number, value: Float64Array, rosterStart: Int32Array, roster: Int32Array,
    taxiTime: number, pending: number, pendingTeam: Int32Array, pendingPick: Int32Array, cap: number,
) {
    const rules = SLOT_PROJECTION_RULES
    const players = snapshot.players
    const P = players.length, Q = P + pending
    const rank = rules.waiverFloorRank, best = f64('bestFreeAgents', rank)
    let found = 0
    for (const agent of snapshot.freeAgents ?? []) {
        const v = playerValue(agent)
        if (found === rank && v <= best[rank - 1]) continue
        let j = found < rank ? found++ : rank - 1
        while (j > 0 && best[j - 1] < v) { best[j] = best[j - 1]; j-- }
        best[j] = v
    }
    const waiverFloor = found > 0 ? best[found - 1] : 0
    const rosterSize = Math.max(1, Math.floor(snapshot.rosterSize ?? rules.startWeights.length))
    const depth = Math.min(rosterSize, rules.startWeights.length)
    const weightAt = sWeightAt = growF64(sWeightAt, depth)
    for (let k = 0; k < depth; k++) weightAt[k] = rules.startWeights[k]
    const seats = Math.max(0, Math.floor(snapshot.taxiSlots ?? rules.taxiSlots))
    // Values run one season past the last projected one, for that season's look-ahead.
    const later = sLater = growF64(sLater, (years + 1) * Q)
    ageValues(players, years, value, waiverFloor, later, Q)
    for (let k = 0; k < pending; k++) for (let y = 0; y <= years; y++) later[y * Q + P + k] = rookiePointsPerGame(pendingPick[k] + 1, y + 1)
    const memberStart = sMemberStart = growI32(sMemberStart, n + 1), memberFill = i32('memberFill', n), members = i32('members', Q)
    memberStart.fill(0, 0, n + 1)
    for (let t = 0; t < n; t++) memberStart[t + 1] = rosterStart[t + 1] - rosterStart[t]
    for (let k = 0; k < pending; k++) memberStart[pendingTeam[k] + 1]++
    for (let t = 0; t < n; t++) { memberStart[t + 1] += memberStart[t]; memberFill[t] = memberStart[t] }
    for (let t = 0; t < n; t++) for (let k = rosterStart[t]; k < rosterStart[t + 1]; k++) members[memberFill[t]++] = roster[k]
    for (let k = 0; k < pending; k++) members[memberFill[pendingTeam[k]]++] = P + k
    const state = i32('rosterState', Q), taxiEnd = sTaxiEnd = growI32(sTaxiEnd, Q)
    for (let i = 0; i < P; i++) {
        const t = players[i].team, last = players[i].taxiLastYear
        state[i] = t < 0 || t >= n ? GONE : players[i].location === 'taxi' ? ON_TAXI : ON_ROSTER
        taxiEnd[i] = last != null && Number.isFinite(last) ? Math.max(-1, Math.min(NO_TAXI_LIMIT, last - snapshot.seasonYear)) : NO_TAXI_LIMIT
    }
    // With no taxi seats a pending rookie must move up or go this season.
    for (let k = 0; k < pending; k++) {
        state[P + k] = ON_TAXI
        taxiEnd[P + k] = (seats > 0 ? taxiTime : 0) - 1
    }
    // Scratch for seasonStep, sized for a team's players and every rookie a draw can give it.
    let longest = 0
    for (let t = 0; t < n; t++) longest = Math.max(longest, memberStart[t + 1] - memberStart[t])
    const size = longest + cap + 1
    const cId = sCId = growI32(sCId, size), cNow = sCNow = growF64(sCNow, size), cNext = sCNext = growF64(sCNext, size)
    const cState = sCState = growI32(sCState, size), cEnded = sCEnded = growI32(sCEnded, size)
    sKeep = growF64(sKeep, size); sAct = growI32(sAct, size); sActKeep = growF64(sActKeep, size)
    sTax = growI32(sTax, size); sVal = growF64(sVal, size)
    // ranked lists each team's players from memberStart[t] by keep value in season y, from y x Q, best first. A step
    // reads them in that order, so its sorts find them nearly sorted, and the plan and every draw break ties alike.
    // The players entering each team-season, as its step reads them, are kept from y x Q + memberStart[t] in the
    // entering arrays, enteringCount[y * n + t] of them, for a draw whose players still stand as planned.
    const status = sStatus = growI32(sStatus, years * Q), strength = f64('planStrength', years * n), ranked = sMembers = growI32(sMembers, years * Q)
    const enteringId = sEnteringId = growI32(sEnteringId, years * Q), enteringNow = sEnteringNow = growF64(sEnteringNow, years * Q)
    const enteringNext = sEnteringNext = growF64(sEnteringNext, years * Q), enteringState = sEnteringState = growI32(sEnteringState, years * Q)
    const enteringEnded = sEnteringEnded = growI32(sEnteringEnded, years * Q), enteringCount = sEnteringCount = growI32(sEnteringCount, years * n)
    for (let y = 0; y < years; y++) {
        const now = y * Q, next = now + Q
        for (let t = 0; t < n; t++) {
            for (let k = memberStart[t]; k < memberStart[t + 1]; k++) {
                const i = members[k], v = Math.max(later[now + i], later[next + i])
                let j = k
                while (j > memberStart[t] && Math.max(later[now + ranked[now + j - 1]], later[next + ranked[now + j - 1]]) < v) {
                    ranked[now + j] = ranked[now + j - 1]
                    j--
                }
                ranked[now + j] = i
            }
        }
        for (let t = 0; t < n; t++) {
            let m = 0
            for (let k = memberStart[t]; k < memberStart[t + 1]; k++) {
                const i = ranked[now + k]
                if (state[i] === GONE) continue
                cId[m] = i; cNow[m] = later[now + i]; cNext[m] = later[next + i]; cState[m] = state[i]
                cEnded[m] = (y > 0 || i >= P) && y > taxiEnd[i] ? 1 : 0
                m++
            }
            const at = now + memberStart[t]
            for (let k = 0; k < m; k++) {
                enteringId[at + k] = cId[k]; enteringNow[at + k] = cNow[k]; enteringNext[at + k] = cNext[k]
                enteringState[at + k] = cState[k]; enteringEnded[at + k] = cEnded[k]
            }
            enteringCount[y * n + t] = m
            strength[y * n + t] = seasonStep(m, y > 0 ? 1 : 0, rosterSize, seats, depth, waiverFloor)
            for (let k = 0; k < m; k++) state[cId[k]] = cState[k]
        }
        for (let i = 0; i < Q; i++) status[now + i] = state[i]
    }
    return { waiverFloor, depth, rosterSize, seats, players: Q, status, strength }
}

// Each player's value by season, aged and discounted by his chance of leaving the NBA, in later[y * stride + i].
function ageValues(players: SlotSnapshotPlayer[], years: number, value: Float64Array, waiverFloor: number, later: Float64Array, stride: number): void {
    const rules = SLOT_PROJECTION_RULES
    for (let i = 0; i < players.length; i++) {
        const age = players[i].age
        const known = age != null && Number.isFinite(age)
        let log = Math.log(Math.max(1, value[i])), stay = 1
        for (let y = 1; y <= years; y++) {
            let aged: number
            if (known) {
                log += agingStep(age + y - 1)
                aged = Math.exp(log)
                stay *= 1 - lookup(rules.yearlyExit, age + y - 1, rules.yearlyExitLater)
            } else aged = value[i] * Math.pow(rules.unknownAgeYearlyFactor, y)
            later[y * stride + i] = stay * aged + (1 - stay) * waiverFloor
        }
        later[i] = value[i]
    }
}

export type RosterPlan = {
    waiverFloor: number
    // Row y - 1 holds every player's place y seasons out, through the last projected season: 1 active, 2 taxi, 0 gone.
    status: Uint8Array
}

// The rosters the projection plays in later seasons, for checking its roster calls on a real league.
export function planRosters(snapshot: SlotProjectionSnapshot): RosterPlan {
    const n = snapshot.teams.length
    const years = Math.max(1, snapshot.lastYear - snapshot.seasonYear + 1)
    const rounds = Math.max(1, snapshot.rounds)
    const { value, rosterStart, roster } = orderRosters(snapshot, n)
    const previousSlot = i32('previousSlot', n)
    const pendingTeam = i32('pendingTeam', rounds * n), pendingPick = i32('pendingPick', rounds * n)
    const pending = pendingRookies(snapshot, n, rounds, previousDraftOrder(snapshot, n, previousSlot), previousSlot, pendingTeam, pendingPick)
    const taxiTime = Math.max(1, Math.min(SLOT_PROJECTION_RULES.rookieTaxiSeasons, Math.floor(snapshot.taxiSeasons ?? Infinity)))
    const plan = planSeasons(snapshot, n, years, value, rosterStart, roster, taxiTime, pending, pendingTeam, pendingPick, 0)
    const P = snapshot.players.length, Q = plan.players
    const status = new Uint8Array(Math.max(0, years - 1) * P)
    for (let y = 1; y < years; y++) for (let i = 0; i < P; i++) status[(y - 1) * P + i] = plan.status[y * Q + i]
    return { waiverFloor: plan.waiverFloor, status }
}

export function projectPickSlots(snapshot: SlotProjectionSnapshot, options: SlotProjectionOptions = {}): SlotProjectionResult {
    const rules = SLOT_PROJECTION_RULES
    const n = snapshot.teams.length
    if (n < 2) throw new Error('A slot projection needs at least two teams.')
    const sims = Math.max(1, Math.floor(options.sims ?? rules.sims))
    const years = Math.max(1, snapshot.lastYear - snapshot.seasonYear + 1)
    const rounds = Math.max(1, snapshot.rounds)
    const starters = Math.max(1, snapshot.starters)
    const snake = snapshot.snake ? 1 : 0

    const players = snapshot.players
    const { value, rosterStart, roster } = orderRosters(snapshot, n)

    // Expected points and spread for each remaining week from a greedy daily best lineup. Each roster place's NBA
    // team, availability and value go into flat arrays first, so the day loop reads no player object: it runs
    // before V8 optimizes it, where a property read costs far more than an array read.
    const weeks = snapshot.weeks
    const W = weeks.length
    const healthy = rules.healthyAvailability
    const lineTeam = i32('lineTeam', players.length), lineUntil = f64('lineUntil', players.length)
    const lineShare = f64('lineShare', players.length), lineValue = f64('lineValue', players.length)
    for (let k = 0; k < rosterStart[n]; k++) {
        const player = players[roster[k]]
        // Taxi players cannot start this season; IR players start once their injury lets them.
        lineTeam[k] = player.location === 'taxi' || player.nbaTeam == null || player.nbaTeam < 0 ? -1 : player.nbaTeam
        lineUntil[k] = injuredUntil(player)
        lineShare[k] = injuredShare(player)
        lineValue[k] = value[roster[k]]
    }
    const rawMu = f64('rawMu', W * n), rawVar = f64('rawVar', W * n)
    weeklyLineups(weeks, snapshot.nbaTeamsByDay, n, starters, healthy, rosterStart, lineTeam, lineUntil, lineShare, lineValue, rawMu, rawVar)

    // Lineup efficiency: points scored so far per team-week over the bias-scaled expectation of a full week ahead.
    let efficiency = snapshot.efficiency ?? NaN
    if (!Number.isFinite(efficiency)) {
        let scored = 0, played = 0, expected = 0, full = 0
        for (const team of snapshot.teams) { scored += team.pointsFor; played += team.wins + team.losses + team.ties }
        for (let w = 0; w < W; w++) {
            if (weeks[w].firstDay < 0) continue
            for (let t = 0; t < n; t++) expected += rawMu[w * n + t] * rules.projectionBias
            full += n
        }
        efficiency = played > 0 && full > 0 && expected > 0 ? (scored / played) / (expected / full) : rules.defaultEfficiency
    }
    efficiency = Math.min(rules.maxEfficiency, Math.max(rules.minEfficiency, efficiency))

    const MU = f64('mu', W * n), SD = f64('sd', W * n)
    let pairCount = 0
    for (let w = 0; w < W; w++) {
        const week = weeks[w]
        for (let t = 0; t < n; t++) {
            const so = week.scored?.[t] ?? 0
            const forecast = week.expected?.[t]
            MU[w * n + t] = forecast != null && Number.isFinite(forecast) ? forecast : so + rawMu[w * n + t] * rules.projectionBias * efficiency
            SD[w * n + t] = rules.weekSpreadScale * Math.sqrt(rules.weekSpreadVariance * rawVar[w * n + t]) * efficiency
        }
        pairCount += week.pairs.length >> 1
    }
    const pairIdx = sPairIdx = growI32(sPairIdx, pairCount * 2)
    const pairData = sPairData = growF64(sPairData, pairCount * 4)
    const remGames = i32('remGames', n)
    remGames.fill(0, 0, n)
    {
        let k = 0
        for (let w = 0; w < W; w++) {
            const pairs = weeks[w].pairs
            const wn = w * n
            for (let i = 0; i + 1 < pairs.length; i += 2) {
                const a = pairs[i], b = pairs[i + 1]
                if (a < 0 || a >= n || b < 0 || b >= n) continue
                pairIdx[k * 2] = a; pairIdx[k * 2 + 1] = b
                const d = k * 4
                pairData[d] = MU[wn + a]; pairData[d + 1] = SD[wn + a]
                pairData[d + 2] = MU[wn + b]; pairData[d + 3] = SD[wn + b]
                remGames[a]++; remGames[b]++
                k++
            }
        }
        pairCount = k
    }

    // Later seasons: each team's planned roster, weighted by how often each rank starts, makes its strength, and
    // each draw adds the rookies its earlier drafts give the teams (see teamSeason).
    const scale = rules.gamesPerWeek * efficiency
    const previousSlot = i32('previousSlot', n)
    const hasPrevious = previousDraftOrder(snapshot, n, previousSlot)
    const pendingTeam = i32('pendingTeam', rounds * n), pendingPick = i32('pendingPick', rounds * n)
    const pending = pendingRookies(snapshot, n, rounds, hasPrevious, previousSlot, pendingTeam, pendingPick)
    const taxiTime = Math.max(1, Math.min(rules.rookieTaxiSeasons, Math.floor(snapshot.taxiSeasons ?? Infinity)))
    // A draw numbers team t's rookies t x cap on, in draft order.
    const cap = Math.max(1, (years - 1) * rounds * n)
    const plan = planSeasons(snapshot, n, years, value, rosterStart, roster, taxiTime, pending, pendingTeam, pendingPick, cap)
    const { waiverFloor, seats } = plan
    const baseStrength = sBaseStrength = growF64(sBaseStrength, years * n)
    for (let c = 0; c < years * n; c++) baseStrength[c] = scale * plan.strength[c]
    // Rookie points per game by overall pick and years since the draft, to one season past the last projected one
    // for the look-ahead, so the loops below call no function: a double returned from a call V8 does not inline is
    // boxed, which cost about 100 KB of garbage a league.
    const span = years + 1
    const rookieValue = sRookieValue = growF64(sRookieValue, rounds * n * span)
    // His draft year, before he plays, is worth 0. It is set each call, as the buffer is shared with calls of other
    // shapes and classOf below compares whole rows: a stale value would split a class and cost cache hits.
    for (let o = 0; o < rounds * n; o++) {
        rookieValue[o * span] = 0
        for (let k = 1; k < span; k++) rookieValue[o * span + k] = rookiePointsPerGame(o + 1, k)
    }
    // Picks whose rookies are worth the same every season share a class: such rookies are interchangeable on a
    // roster, so a team's later seasons depend only on the classes of the rookies it drafted (see rankLaterSeasons).
    const classOf = i32('classOf', rounds * n)
    let classes = 0
    for (let o = 0; o < rounds * n; o++) {
        classOf[o] = classes
        for (let e = 0; e < o; e++) {
            let same = true
            for (let k = 0; k < span && same; k++) same = rookieValue[e * span + k] === rookieValue[o * span + k]
            if (same) { classOf[o] = classOf[e]; break }
        }
        if (classOf[o] === classes) classes++
    }

    // Owner of each pick by draft year, round and original team.
    const picksTotal = years * rounds * n
    const owner = sOwner = growI32(sOwner, picksTotal)
    for (let i = 0; i < picksTotal; i++) owner[i] = i % n
    for (const pick of snapshot.picks) {
        const y = pick.year - snapshot.seasonYear
        if (y < 0 || y >= years || pick.round < 1 || pick.round > rounds) continue
        if (pick.original < 0 || pick.original >= n || pick.owner < 0 || pick.owner >= n) continue
        owner[(y * rounds + pick.round - 1) * n + pick.original] = pick.owner
    }
    // Who drafts each pick's rookie: owner[p] as the picks stand, swapHolder[p] when an open swap runs. As
    // private.resolve_rookie_pick_swaps does at the draft, it runs when the counterparty's pick (swapFirst names
    // its original team) comes before the holder's own (swapSecond) in that round, and only while the holder
    // still owns his own pick. Neither pick's slot moves.
    let hasSwaps = 0
    const swaps = snapshot.swaps
    if (swaps && swaps.length > 0) {
        const swapFirst = sSwapFirst = growI32(sSwapFirst, picksTotal)
        const swapSecond = sSwapSecond = growI32(sSwapSecond, picksTotal)
        const swapHolder = sSwapHolder = growI32(sSwapHolder, picksTotal)
        swapFirst.fill(-1, 0, picksTotal)
        for (const swap of swaps) {
            const y = swap.year - snapshot.seasonYear, h = swap.holder, c = swap.counterparty
            if (y < 0 || y >= years || swap.round < 1 || swap.round > rounds || h < 0 || h >= n || c < 0 || c >= n || h === c) continue
            const first = (y * rounds + swap.round - 1) * n
            if (owner[first + h] !== h || swapFirst[first + h] >= 0 || swapFirst[first + c] >= 0) continue
            swapFirst[first + h] = c; swapSecond[first + h] = h; swapHolder[first + h] = owner[first + c]
            swapFirst[first + c] = c; swapSecond[first + c] = h; swapHolder[first + c] = h
            hasSwaps = 1
        }
    }

    // A projected rookie joins his drafter's taxi the season after his draft year; one who could never beat the
    // waiver floor before his taxi time ends takes no seat, as his drafter would keep any prospect who could.
    // Flattened by draft year: flatStart[py]..flatStart[py + 1] lists each pick's slot index in teamAt, pick-table
    // base, encoded class digit, rookieValue offset, and taxi limit, with draftHolder recording each draw's drafter.
    const flatCap = Math.max(1, years * rounds * n)
    const flatStart = sFlatStart = growI32(sFlatStart, years + 1)
    const flatSlot = sFlatSlot = growI32(sFlatSlot, flatCap), flatBase = sFlatBase = growI32(sFlatBase, flatCap)
    const flatDigit = sFlatDigit = growI32(sFlatDigit, flatCap), flatAt = sFlatAt = growI32(sFlatAt, flatCap)
    const flatLast = sFlatLast = growI32(sFlatLast, flatCap), flatReversed = sFlatReversed = growI32(sFlatReversed, flatCap)
    sDraftHolder = growI32(sDraftHolder, flatCap)
    let flatCount = 0
    for (let py = 0; py < years; py++) {
        flatStart[py] = flatCount
        if (py + 1 >= years) continue
        const last = seats > 0 ? py + taxiTime : py
        for (let r = 0; r < rounds; r++) {
            const reversed = snake === 1 && (r & 1) === 1
            const base = (py * rounds + r) * n
            for (let q = 0; q < n; q++) {
                const o = r * n + q
                const at = o * span - py
                let matters = false
                for (let y = py + 1; y < years; y++) {
                    if (y <= last) { if (rookieValue[at + y] > waiverFloor) { matters = true; break } }
                    else { matters = Math.max(rookieValue[at + y], rookieValue[at + y + 1]) > waiverFloor; break }
                }
                if (matters) {
                    flatSlot[flatCount] = reversed ? n - 1 - q : q
                    flatBase[flatCount] = base
                    flatDigit[flatCount] = classOf[o] + 1
                    flatAt[flatCount] = at
                    flatLast[flatCount] = last
                    flatReversed[flatCount] = reversed ? 1 : 0
                    flatCount++
                }
            }
        }
    }
    flatStart[years] = flatCount
    sRookieAt = growI32(sRookieAt, n * cap); sRookieLast = growI32(sRookieLast, n * cap); sRookieState = growI32(sRookieState, n * cap)
    sTeamRookies = growI32(sTeamRookies, n * cap); sTeamCount = growI32(sTeamCount, n)
    sDrawState = growI32(sDrawState, plan.players); sDiverged = growI32(sDiverged, n)

    const wins0 = sWins0 = growF64(sWins0, n), games0 = f64('games0', n)
    const points0 = sPoints0 = growF64(sPoints0, n), finalGames = sFinalGames = growF64(sFinalGames, n)
    for (let t = 0; t < n; t++) {
        const team = snapshot.teams[t]
        wins0[t] = team.wins + 0.5 * team.ties
        games0[t] = team.wins + team.losses + team.ties
        points0[t] = team.pointsFor
        const fg = games0[t] + remGames[t]
        finalGames[t] = fg > 1 ? fg : 1
    }
    const luck = Math.SQRT2 * rules.weekScoreSpread * efficiency * 1.2533141373155 / Math.sqrt(rules.seasonWeeks)
    const shrink = sShrink = growF64(sShrink, years), noise = sNoise = growF64(sNoise, years)
    for (let y = 0; y < years; y++) {
        const h = Math.min(y, rules.shrink.length - 1)
        shrink[y] = rules.shrink[h]
        noise[y] = Math.sqrt(rules.teamSpread[h] * rules.teamSpread[h] + luck * luck)
    }
    const teamOffset = pairCount > 0 ? rules.teamOffsetSpread : 0
    // A season with no matchups played or left has no schedule yet; it ranks by roster strength like a later
    // season, with this season's lasting team error, rather than by its all-zero records.
    let played = 0
    for (let t = 0; t < n; t++) played += games0[t]
    const firstYear = pairCount === 0 && played === 0 ? 0 : 1
    if (firstYear === 0) noise[0] = Math.sqrt(rules.teamOffsetSpread * rules.teamOffsetSpread + luck * luck)

    // The strength cache: a tree per team whose node at depth y holds one history of drafted classes through season
    // y and that season's strength. A one-digit edge indexes nodeDigit (dense over internal nodes only); a longer
    // edge uses the L1-resident generation-stamped hash table with linked-list overflow. Leaf nodes store only strength.
    const digits = classes + 1
    const nodeCap = Math.min(n + sims * n * Math.max(0, years - firstYear), 1 << 16)
    sNodeKey = growI32(sNodeKey, nodeCap); sNodeStrength = growF64(sNodeStrength, nodeCap)
    const nodeDigit = sNodeDigit = growI32(sNodeDigit, nodeCap * digits)
    const nodeDigitBase = sNodeDigitBase = growI32(sNodeDigitBase, nodeCap)
    const nodeChild = sNodeChild = growI32(sNodeChild, nodeCap); sNodeNext = growI32(sNodeNext, nodeCap)
    nodeDigit.fill(-1, 0, n * digits)
    for (let t = 0; t < n; t++) { nodeChild[t] = -1; nodeDigitBase[t] = t * digits }
    const epoch = nextHashEpoch()
    // A node's snapshot, the team's state after its season, lets a draw that leaves the cache there play on without
    // replaying: from snapStart in snapPool, snapRookies entries of 4 x a kept rookie's number among the team's
    // rookies this draw + his state, then snapDiffs entries of 4 x a player's id + his place where it differs from
    // the plan's; snapDiverged copies diverged.
    sSnapStart = growI32(sSnapStart, nodeCap)
    const snapRookies = sSnapRookies = growI32(sSnapRookies, nodeCap)
    const snapDiffs = sSnapDiffs = growI32(sSnapDiffs, nodeCap)
    const snapDiverged = sSnapDiverged = growI32(sSnapDiverged, nodeCap)
    sSnapPool = growI32(sSnapPool, 1 << 19)
    snapRookies.fill(0, 0, n); snapDiffs.fill(0, 0, n); snapDiverged.fill(0, 0, n)
    sNode = growI32(sNode, n); sLive = growI32(sLive, n); sEdge = growI32(sEdge, n); sDrafted = growI32(sDrafted, n)
    sWins = growF64(sWins, n); sPoints = growF64(sPoints, n); sOffset = growF64(sOffset, n)
    sKey = growF64(sKey, n); sKey2 = growF64(sKey2, n); sStrength = growF64(sStrength, n)
    sOrder = growI32(sOrder, n); sSlotOf = growI32(sSlotOf, years * n); sTeamAt = growI32(sTeamAt, n)
    // sNodeCount[0] = total nodes, [1] = snapPool used, [2] = next nodeDigit offset, [3] = ht entries used
    sNodeCount[0] = n; sNodeCount[1] = 0; sNodeCount[2] = n * digits; sNodeCount[3] = 0
    const counts = sCounts = growI32(sCounts, years * n * n)
    counts.fill(0, 0, years * n * n)
    simulate(sims, Math.floor(options.seed ?? 20261217), n, years, firstYear, pairCount, teamOffset, hasSwaps,
        plan.rosterSize, plan.depth, seats, waiverFloor, scale, plan.players, cap, digits, nodeCap, epoch)

    // Each year gives every slot to one team: rank by expected slot, ties by the draft rule on current standings.
    const uniqueSlot = assignUniqueSlots(n, years, counts, wins0, games0, points0)
    // Last season's picks not yet used land in the slot previousPickSlot gives them.
    const picks = snapshot.picks
    const odds = new Float64Array(picks.length * n)
    const expected = new Float64Array(picks.length)
    const projectedSlot = new Int16Array(picks.length)
    for (let i = 0; i < picks.length; i++) {
        const pick = picks[i]
        if (pick.original < 0 || pick.original >= n || pick.round < 1) continue
        const reversed = snapshot.snake && pick.round % 2 === 0
        const y = pick.year - snapshot.seasonYear
        if (y === -1) {
            const slot = previousPickSlot(pick, n, snapshot.snake, hasPrevious, previousSlot)
            if (slot > 0) {
                odds[i * n + slot - 1] = 1
                expected[i] = slot
                projectedSlot[i] = slot
            }
            continue
        }
        if (y < 0 || y >= years) continue
        let e = 0
        for (let s = 0; s < n; s++) {
            const slot = reversed ? n - 1 - s : s
            const p = counts[(y * n + pick.original) * n + s] / sims
            odds[i * n + slot] = p
            e += p * (slot + 1)
        }
        expected[i] = e
        const unique = uniqueSlot[y * n + pick.original]
        projectedSlot[i] = reversed ? n + 1 - unique : unique
    }

    return { version: SLOT_PROJECTION_VERSION, teams: n, efficiency, waiverFloor, odds, expected, projectedSlot }
}

// Expected points and the sum of squared points of each team's greedy daily best lineup, week by week. Each setup
// step runs in a function of its own: V8 optimizes a function by how much of its own code has run, so a small
// one is compiled within the first league while one large function stays unoptimized for several leagues.
function weeklyLineups(
    weeks: SlotSnapshotWeek[], nbaTeamsByDay: number[], n: number, starters: number, healthy: number, rosterStart: Int32Array,
    lineTeam: Int32Array, lineUntil: Float64Array, lineShare: Float64Array, lineValue: Float64Array, rawMu: Float64Array, rawVar: Float64Array,
): void {
    for (let w = 0; w < weeks.length; w++) {
        const week = weeks[w]
        for (let t = 0; t < n; t++) {
            let mu = 0, variance = 0
            for (let d = Math.max(0, week.firstDay); d <= week.lastDay; d++) {
                const playing = nbaTeamsByDay[d] ?? 0
                let open = starters
                for (let k = rosterStart[t]; k < rosterStart[t + 1] && open > 0; k++) {
                    const team = lineTeam[k]
                    if (team < 0 || ((playing >>> team) & 1) === 0) continue
                    const share = Math.min(d < lineUntil[k] ? lineShare[k] : healthy, open)
                    if (share <= 0) continue
                    const v = lineValue[k]
                    open -= share
                    mu += share * v
                    variance += share * v * v
                }
            }
            rawMu[w * n + t] = mu
            rawVar[w * n + t] = variance
        }
    }
}

// The draws run in two compact functions called once per draw: one plays this season's matchups, one ranks the
// later seasons. Typed arrays live in non-null module-level grow-only pools rather than fresh objects or 85-arg
// parameter lists, so V8 optimizes both quickly without polymorphic field deopts or stack-spill register pressure.
function simulate(
    sims: number, seed: number, n: number, years: number, firstYear: number, pairCount: number, teamOffset: number,
    hasSwaps: number, rosterSize: number, depth: number, seats: number, floor: number, scale: number, Q: number,
    cap: number, digits: number, nodeCap: number, epoch: number,
): void {
    const table = normals()
    // A signed 32-bit start keeps the state a small integer V8 can pass between calls without deoptimizing;
    // the shifts read the same 32 bits either way.
    let x = (seed * 2654435761) | 0 || 1
    for (let sim = 0; sim < sims; sim++) {
        if (firstYear === 1) x = playSeason(x, n, pairCount, teamOffset, table)
        x = rankLaterSeasons(x, n, years, firstYear, hasSwaps, rosterSize, depth, seats, floor, scale, Q, cap, digits, nodeCap, epoch, table)
    }
}

// This season once: the remaining matchups from each team's weekly mean and spread plus a lasting team error.
function playSeason(seed: number, n: number, pairCount: number, teamOffset: number, table: Float64Array): number {
    const pairIdx = sPairIdx, pairData = sPairData, wins0 = sWins0, finalGames = sFinalGames, points0 = sPoints0
    const counts = sCounts, wins = sWins, points = sPoints, offset = sOffset, key = sKey, key2 = sKey2
    const order = sOrder, slotOf = sSlotOf
    let x = seed
    for (let t = 0; t < n; t++) {
        wins[t] = wins0[t]; points[t] = points0[t]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5
        offset[t] = teamOffset * table[x >>> 16]
    }
    let i = 0
    for (; i + 1 < pairCount; i += 2) {
        const a0 = pairIdx[i * 2], b0 = pairIdx[i * 2 + 1]
        const a1 = pairIdx[i * 2 + 2], b1 = pairIdx[i * 2 + 3]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const i0 = x >>> 16
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const i1 = x >>> 16
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const i2 = x >>> 16
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const i3 = x >>> 16
        const z0 = table[i0], z1 = table[i1], z2 = table[i2], z3 = table[i3]
        const d0 = i * 4
        const sa0 = pairData[d0] + offset[a0] + pairData[d0 + 1] * z0
        const sb0 = pairData[d0 + 2] + offset[b0] + pairData[d0 + 3] * z1
        points[a0] += sa0; points[b0] += sb0
        const w0 = +(sa0 > sb0)
        wins[a0] += w0; wins[b0] += 1 - w0
        const sa1 = pairData[d0 + 4] + offset[a1] + pairData[d0 + 5] * z2
        const sb1 = pairData[d0 + 6] + offset[b1] + pairData[d0 + 7] * z3
        points[a1] += sa1; points[b1] += sb1
        const w1 = +(sa1 > sb1)
        wins[a1] += w1; wins[b1] += 1 - w1
    }
    for (; i < pairCount; i++) {
        const a = pairIdx[i * 2], b = pairIdx[i * 2 + 1]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const za = table[x >>> 16]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5; const zb = table[x >>> 16]
        const d = i * 4
        const sa = pairData[d] + offset[a] + pairData[d + 1] * za
        const sb = pairData[d + 2] + offset[b] + pairData[d + 3] * zb
        points[a] += sa; points[b] += sb
        const aWon = +(sa > sb)
        wins[a] += aWon; wins[b] += 1 - aWon
    }
    for (let t = 0; t < n; t++) {
        const g = finalGames[t]
        key[t] = wins[t] / g
        key2[t] = points[t] / g
        order[t] = t
    }
    for (let t = 0; t < n; t++) {
        const wt = key[t], pt = key2[t]
        let st = order[t]
        for (let u = t + 1; u < n; u++) {
            const wu = key[u]
            const uAhead = +(wu < wt) | (+(wu === wt) & +(key2[u] > pt))
            st += uAhead
            order[u] -= uAhead
        }
        slotOf[t] = st
        counts[t * n + st]++
    }
    return x
}

// The later seasons once: each team's roster strength with the rookies this draw's earlier drafts gave it, shrunk
// and with noise. Each draft logs the drafter of every rookie who matters (see projectPickSlots) and adds his class
// to the drafter's edge, by which the team reads its strength from the cache. A team that leaves the cache (see
// playTeam) lists its rookies in teamRookies, cap places a team.
function rankLaterSeasons(
    seed: number, n: number, years: number, firstYear: number, hasSwaps: number, rosterSize: number, depth: number,
    seats: number, floor: number, scale: number, Q: number, cap: number, digits: number, nodeCap: number, epoch: number,
    table: Float64Array,
): number {
    const shrink = sShrink, noise = sNoise, counts = sCounts, key = sKey, strength = sStrength, order = sOrder
    const slotOf = sSlotOf, teamAt = sTeamAt, owner = sOwner, swapFirst = sSwapFirst, swapSecond = sSwapSecond, swapHolder = sSwapHolder
    const flatStart = sFlatStart, flatSlot = sFlatSlot, flatBase = sFlatBase, flatDigit = sFlatDigit
    const flatAt = sFlatAt, flatLast = sFlatLast, flatReversed = sFlatReversed, draftHolder = sDraftHolder
    const rookieAt = sRookieAt, rookieLast = sRookieLast, rookieState = sRookieState, teamRookies = sTeamRookies, teamCount = sTeamCount
    const nodeKey = sNodeKey, nodeStrength = sNodeStrength, nodeDigit = sNodeDigit, nodeDigitBase = sNodeDigitBase
    const nodeChild = sNodeChild, nodeNext = sNodeNext, node = sNode, live = sLive, edge = sEdge, drafted = sDrafted
    const ht = sHt
    let x = seed
    const edgeLimit = Math.floor((0x7fffffff - digits) / digits)
    const lastYear = years - 1
    let anyLive = 0
    for (let t = 0; t < n; t++) { node[t] = t; live[t] = 0 }
    for (let y = firstYear; y < years; y++) {
        const yearBase = y * n
        const isLastYear = y === lastYear ? 1 : 0
        for (let t = 0; t < n; t++) edge[t] = 0
        if (y > 0) {
            const draft = yearBase - n, py = y - 1
            for (let t = 0; t < n; t++) teamAt[slotOf[draft + t]] = t
            const start = flatStart[py], end = flatStart[py + 1]
            for (let k = start; k < end; k++) {
                const p = flatBase[k] + teamAt[flatSlot[k]]
                let h = owner[p]
                if (hasSwaps === 1 && swapFirst[p] >= 0) {
                    const first = slotOf[draft + swapFirst[p]], second = slotOf[draft + swapSecond[p]]
                    if (flatReversed[k] === 1 ? first > second : first < second) h = swapHolder[p]
                }
                draftHolder[k] = h
                const eh = edge[h]
                edge[h] = eh >= 0 && eh <= edgeLimit ? eh * digits + flatDigit[k] : -1
                if (anyLive === 1 && live[h] === 1) {
                    const j = h * cap + drafted[h]++
                    rookieAt[j] = flatAt[k]
                    rookieLast[j] = flatLast[k]
                    rookieState[j] = ON_TAXI
                    teamRookies[h * cap + teamCount[h]++] = j
                }
            }
        }
        // A team whose history through this season is cached reads its strength; any other plays it (see playTeam).
        let mean = 0
        for (let t = 0; t < n; t++) {
            const parent = node[t], k = edge[t]
            if (live[t] === 0 && parent >= 0 && k >= 0) {
                let child = -1
                if (k < digits) {
                    child = nodeDigit[nodeDigitBase[parent] + k]
                } else {
                    let slot = (Math.imul(parent, 2654435761) ^ Math.imul(k, 2246822519)) & HT_MASK
                    while (ht[slot << 2] === epoch) {
                        const off = slot << 2
                        if (ht[off + 1] === parent && ht[off + 2] === k) { child = ht[off + 3]; break }
                        slot = (slot + 1) & HT_MASK
                    }
                    if (child < 0 && nodeChild[parent] >= 0) {
                        child = nodeChild[parent]
                        while (child >= 0 && nodeKey[child] !== k) child = nodeNext[child]
                    }
                }
                if (child >= 0) {
                    const st = nodeStrength[child]
                    strength[t] = st
                    mean += st
                    node[t] = child
                    continue
                }
            }
            anyLive = 1
            playTeam(t, y, isLastYear, n, firstYear, Q, cap, rosterSize, depth, seats, floor, scale, digits, nodeCap, epoch)
            mean += strength[t]
        }
        mean /= n
        const s = shrink[y], z = noise[y]
        for (let t = 0; t < n; t++) {
            x ^= x << 13; x ^= x >>> 17; x ^= x << 5
            key[t] = mean + s * (strength[t] - mean) + z * table[x >>> 16]
            order[t] = t
        }
        // Rank by half-triangle comparison: equal keys keep lower team index earlier, matching stable sort.
        const countBase = yearBase * n
        for (let t = 0; t < n; t++) {
            const kt = key[t]
            let st = order[t]
            for (let u = t + 1; u < n; u++) {
                const uAhead = +(key[u] < kt)
                st += uAhead
                order[u] -= uAhead
            }
            if (isLastYear === 0) slotOf[yearBase + t] = st
            counts[countBase + t * n + st]++
        }
    }
    return x
}

// One team's season y when the cache has no answer. A team still reading the cache takes its state after season y - 1
// from the parent node's snapshot, the state replaying its earlier seasons would leave, adds this draft's rookies and
// plays on directly for the rest of the draw, caching each season it plays while the pool has room.
function playTeam(
    t: number, y: number, isLastYear: number, n: number, firstYear: number, Q: number, cap: number,
    rosterSize: number, depth: number, seats: number, floor: number, scale: number, digits: number, nodeCap: number, epoch: number,
): void {
    const flatStart = sFlatStart, flatAt = sFlatAt, flatLast = sFlatLast, draftHolder = sDraftHolder
    const memberStart = sMemberStart, members = sMembers, status = sStatus
    const rookieAt = sRookieAt, rookieLast = sRookieLast, rookieState = sRookieState, teamRookies = sTeamRookies, teamCount = sTeamCount
    const drawState = sDrawState, diverged = sDiverged, strength = sStrength
    const nodeKey = sNodeKey, nodeStrength = sNodeStrength, nodeDigit = sNodeDigit, nodeDigitBase = sNodeDigitBase
    const nodeChild = sNodeChild, nodeNext = sNodeNext, nodeCount = sNodeCount
    const node = sNode, live = sLive, edge = sEdge, drafted = sDrafted
    const snapStart = sSnapStart, snapRookies = sSnapRookies, snapDiffs = sSnapDiffs, snapDiverged = sSnapDiverged, snapPool = sSnapPool
    const ht = sHt
    const parent = node[t], kEdge = edge[t], first = t * cap, from = memberStart[t], to = memberStart[t + 1]
    if (live[t] === 0) {
        live[t] = 1
        // The team's rookies this draw from draftHolder, this season's draft last from fresh on.
        let made = 0, fresh = 0
        const startSeason = firstYear > 1 ? firstYear : 1
        for (let season = startSeason; season <= y; season++) {
            const py = season - 1
            if (season === y) fresh = made
            const s0 = flatStart[py], s1 = flatStart[py + 1]
            for (let k = s0; k < s1; k++) {
                if (draftHolder[k] !== t) continue
                const j = first + made++
                rookieAt[j] = flatAt[k]
                rookieLast[j] = flatLast[k]
                rookieState[j] = ON_TAXI
            }
        }
        drafted[t] = made
        const at = snapStart[parent], kept = snapRookies[parent], diffs = snapDiffs[parent]
        let count = 0
        for (let k = 0; k < kept; k++) {
            const entry = snapPool[at + k], j = first + (entry >> 2)
            rookieState[j] = entry & 3
            teamRookies[first + count++] = j
        }
        for (let k = fresh; k < made; k++) teamRookies[first + count++] = first + k
        teamCount[t] = count
        diverged[t] = snapDiverged[parent]
        if (diverged[t] === 1) {
            const row = (y - 1) * Q
            for (let k = from; k < to; k++) drawState[members[k]] = status[row + members[k]]
            for (let k = 0; k < diffs; k++) {
                const entry = snapPool[at + kept + k]
                drawState[entry >> 2] = entry & 3
            }
        }
    }
    teamSeason(t, y, isLastYear, n, Q, cap, rosterSize, depth, seats, floor, scale)
    const used = nodeCount[1], count = teamCount[t]
    const needSnap = isLastYear === 0
    if (parent >= 0 && kEdge >= 0 && nodeCount[0] < nodeCap && (!needSnap || used + count + to - from <= snapPool.length)) {
        const c = nodeCount[0]++
        nodeStrength[c] = strength[t]
        if (kEdge < digits) {
            nodeDigit[nodeDigitBase[parent] + kEdge] = c
        } else if (nodeCount[3] < HT_LOAD_LIMIT) {
            let slot = (Math.imul(parent, 2654435761) ^ Math.imul(kEdge, 2246822519)) & HT_MASK
            while (ht[slot << 2] === epoch) slot = (slot + 1) & HT_MASK
            const off = slot << 2
            ht[off] = epoch
            ht[off + 1] = parent
            ht[off + 2] = kEdge
            ht[off + 3] = c
            nodeCount[3]++
        } else {
            nodeKey[c] = kEdge; nodeNext[c] = nodeChild[parent]; nodeChild[parent] = c
        }
        if (needSnap) {
            nodeChild[c] = -1
            const dBase = nodeCount[2]
            nodeCount[2] = dBase + digits
            nodeDigitBase[c] = dBase
            for (let d = 0; d < digits; d++) nodeDigit[dBase + d] = -1
            let kept = 0
            for (let k = 0; k < count; k++) {
                const j = teamRookies[first + k]
                if (rookieState[j] !== GONE) snapPool[used + kept++] = (j - first) * 4 + rookieState[j]
            }
            let diffs = 0
            if (diverged[t] === 1) {
                const row = y * Q
                for (let k = from; k < to; k++) {
                    const i = members[k]
                    if (drawState[i] !== status[row + i]) snapPool[used + kept + diffs++] = i * 4 + drawState[i]
                }
            }
            snapStart[c] = used; snapRookies[c] = kept; snapDiffs[c] = diffs; snapDiverged[c] = diverged[t]
            nodeCount[1] = used + kept + diffs
        }
        node[t] = c
    } else node[t] = -1
}

// One team's season in one draw: the plan's season (seasonStep) on the team's players as this draw left them, with
// its rookies, rookie j worth rookieValue[rookieAt[j] + y] in season y. While its players stand as the plan has them
// (diverged 0), a team reads them from the plan's entering arrays, and with no rookie left the plan's strength; once
// the step places one otherwise, drawState holds every player's place.
function teamSeason(
    t: number, y: number, isLastYear: number, n: number, Q: number, cap: number, rosterSize: number, depth: number, seats: number,
    floor: number, scale: number,
): void {
    const memberStart = sMemberStart, members = sMembers, later = sLater, taxiEnd = sTaxiEnd, status = sStatus
    const enteringId = sEnteringId, enteringNow = sEnteringNow, enteringNext = sEnteringNext
    const enteringState = sEnteringState, enteringEnded = sEnteringEnded, enteringCount = sEnteringCount
    const baseStrength = sBaseStrength, rookieValue = sRookieValue, rookieAt = sRookieAt, rookieLast = sRookieLast
    const rookieState = sRookieState, teamRookies = sTeamRookies, teamCount = sTeamCount
    const drawState = sDrawState, diverged = sDiverged, cId = sCId, cNow = sCNow, cNext = sCNext, cState = sCState, cEnded = sCEnded
    const strength = sStrength
    const c = y * n + t, first = t * cap, from = memberStart[t], to = memberStart[t + 1], now = y * Q
    if (teamCount[t] === 0 && diverged[t] === 0) { strength[t] = baseStrength[c]; return }
    let m = 0
    if (diverged[t] === 0) {
        const at = now + from
        m = enteringCount[c]
        for (let k = 0; k < m; k++) {
            cId[k] = enteringId[at + k]; cNow[k] = enteringNow[at + k]; cNext[k] = enteringNext[at + k]
            cState[k] = enteringState[at + k]; cEnded[k] = enteringEnded[at + k]
        }
    } else {
        const next = now + Q
        for (let k = from; k < to; k++) {
            const i = members[now + k]
            if (drawState[i] === GONE) continue
            cId[m] = i; cNow[m] = later[now + i]; cNext[m] = later[next + i]; cState[m] = drawState[i]; cEnded[m] = y > taxiEnd[i] ? 1 : 0
            m++
        }
    }
    const planned = m
    let count = 0
    for (let k = 0; k < teamCount[t]; k++) {
        const j = teamRookies[first + k]
        if (rookieState[j] === GONE) continue
        teamRookies[first + count++] = j
        cId[m] = -2 - j; cNow[m] = rookieValue[rookieAt[j] + y]; cNext[m] = rookieValue[rookieAt[j] + y + 1]; cState[m] = rookieState[j]
        cEnded[m] = y > rookieLast[j] ? 1 : 0
        m++
    }
    teamCount[t] = count
    strength[t] = scale * seasonStep(m, 1, rosterSize, seats, depth, floor)
    if (isLastYear === 1) return
    if (diverged[t] === 0) {
        for (let k = 0; k < planned; k++) {
            if (cState[k] === status[now + cId[k]]) continue
            // Players the plan had gone before this season stay gone; the rest take their places below.
            for (let i = from; i < to; i++) drawState[members[i]] = GONE
            diverged[t] = 1
            break
        }
    }
    if (diverged[t] === 1) for (let k = 0; k < planned; k++) drawState[cId[k]] = cState[k]
    for (let k = planned; k < m; k++) rookieState[-2 - cId[k]] = cState[k]
}

function assignUniqueSlots(n: number, years: number, counts: Int32Array, wins0: Float64Array, games0: Float64Array, points0: Float64Array): Int32Array {
    const uniqueSlot = i32('uniqueSlot', years * n)
    const total = i32('slotTotal', n), order = i32('uniqueOrder', n)
    const rate = f64('standingRate', n), perGame = f64('standingPerGame', n)
    for (let t = 0; t < n; t++) {
        const g = games0[t] > 1 ? games0[t] : 1
        rate[t] = wins0[t] / g
        perGame[t] = points0[t] / g
    }
    for (let y = 0; y < years; y++) {
        // Summed slots over every simulation: whole numbers, so equal expected slots compare exactly.
        for (let t = 0; t < n; t++) {
            let sum = 0
            for (let s = 0; s < n; s++) sum += counts[(y * n + t) * n + s] * (s + 1)
            total[t] = sum
        }
        for (let i = 0; i < n; i++) order[i] = i
        for (let i = 1; i < n; i++) {
            const v = order[i]
            let j = i - 1
            while (j >= 0) {
                const u = order[j]
                const later = total[u] > total[v] || (total[u] === total[v] && (rate[u] > rate[v] || (rate[u] === rate[v] && perGame[u] < perGame[v])))
                if (!later) break
                order[j + 1] = u
                j--
            }
            order[j + 1] = v
        }
        for (let s = 0; s < n; s++) uniqueSlot[y * n + order[s]] = s + 1
    }
    return uniqueSlot
}
