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

type SlotSnapshotPick = { year: number; round: number; original: number; owner: number }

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

// Grow-only scratch buffers shared by every call, so a daily run over many leagues allocates no new
// simulation memory after the first league and cannot stall on garbage collection mid-run.
const scratch = new Map<string, Float64Array | Int32Array>()
function f64(name: string, length: number): Float64Array {
    let buffer = scratch.get(name) as Float64Array | undefined
    if (!buffer || buffer.length < length) { buffer = new Float64Array(Math.max(length, 16)); scratch.set(name, buffer) }
    return buffer
}
function i32(name: string, length: number): Int32Array {
    let buffer = scratch.get(name) as Int32Array | undefined
    if (!buffer || buffer.length < length) { buffer = new Int32Array(Math.max(length, 16)); scratch.set(name, buffer) }
    return buffer
}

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

// Last season's picks not yet used: the draft at this season's start makes each a rookie on its drafter's taxi, in
// the slot last season's final standings give it, and runs each open swap as projectPickSlots does. A used pick's
// rookie is already a rostered player, so only unused picks count. Fills each rookie's drafter and overall pick,
// 0 first, and returns how many there are.
function pendingRookies(
    snapshot: SlotProjectionSnapshot, n: number, rounds: number, previousSlot: Int32Array, pendingTeam: Int32Array, pendingPick: Int32Array,
): number {
    const year = snapshot.seasonYear - 1
    const owner = i32('pendingOwner', rounds * n), drafter = i32('pendingDrafter', rounds * n), swapped = i32('pendingSwapped', rounds * n)
    owner.fill(-1, 0, rounds * n)
    swapped.fill(0, 0, rounds * n)
    for (const pick of snapshot.picks) {
        if (pick.year !== year || pick.round < 1 || pick.round > rounds) continue
        if (pick.original < 0 || pick.original >= n || pick.owner < 0 || pick.owner >= n) continue
        owner[(pick.round - 1) * n + pick.original] = pick.owner
    }
    for (let p = 0; p < rounds * n; p++) drafter[p] = owner[p]
    for (const swap of snapshot.swaps ?? []) {
        const h = swap.holder, c = swap.counterparty
        if (swap.year !== year || swap.round < 1 || swap.round > rounds || h < 0 || h >= n || c < 0 || c >= n || h === c) continue
        const first = (swap.round - 1) * n
        if (owner[first + h] !== h || owner[first + c] < 0 || swapped[first + h] === 1 || swapped[first + c] === 1) continue
        swapped[first + h] = 1
        swapped[first + c] = 1
        const reversed = snapshot.snake && swap.round % 2 === 0
        if (reversed ? previousSlot[c] > previousSlot[h] : previousSlot[c] < previousSlot[h]) {
            drafter[first + h] = owner[first + c]
            drafter[first + c] = h
        }
    }
    let count = 0
    for (let r = 0; r < rounds; r++) {
        const reversed = snapshot.snake && r % 2 === 1
        for (let o = 0; o < n; o++) {
            const p = r * n + o
            if (owner[p] < 0) continue
            pendingTeam[count] = drafter[p]
            pendingPick[count++] = r * n + (reversed ? n - previousSlot[o] : previousSlot[o] - 1)
        }
    }
    return count
}

// Later seasons: each team fields its best legal roster, as a manager would. A player's value ages a year at a
// time and is discounted by the chance he has left the NBA, a waiver-level player taking his place. Last season's
// unused picks join their drafters' taxi this season as rookies (see pendingRookies), players P and up. The best
// rosterSize players are active; the rest of the active and IR players are dropped. A taxi player adds nothing
// until he moves up, which he does when he beats both the last active player and the waiver floor, and must do or
// be dropped once his taxi time ends. Keep-or-drop calls take the better of this season's value and next, the
// leeway a developing rookie earns: an active player is dropped for a waiver-level one when neither beats the
// floor, and the taxi seats go to the best prospects by it, the rest dropped. A dropped player stays gone. Each
// team-season keeps its active players best first in baseVal and baseId, cut, the value a newcomer must beat to
// move up, and its seated prospects best first by keep value in taxiId and taxiKeep. Waiver-level players fill
// the open spots in the strength rowStrength reads. place[y * Q + i] is player i's index in season y's row, -1 when
// he is not active then, and lastActive[i] the last season he is.
function planSeasons(
    snapshot: SlotProjectionSnapshot, n: number, years: number, value: Float64Array, rosterStart: Int32Array, roster: Int32Array,
    taxiTime: number, pending: number, pendingTeam: Int32Array, pendingPick: Int32Array,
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
    const seats = Math.max(0, Math.floor(snapshot.taxiSlots ?? rules.taxiSlots))
    // Values run one season past the last projected one, for that season's look-ahead.
    const later = f64('later', (years + 1) * Q)
    ageValues(players, years, value, waiverFloor, later, Q)
    for (let k = 0; k < pending; k++) for (let y = 0; y <= years; y++) later[y * Q + P + k] = rookiePointsPerGame(pendingPick[k] + 1, y + 1)
    const memberStart = i32('memberStart', n + 1), memberFill = i32('memberFill', n), members = i32('members', Q)
    memberStart.fill(0, 0, n + 1)
    for (let t = 0; t < n; t++) memberStart[t + 1] = rosterStart[t + 1] - rosterStart[t]
    for (let k = 0; k < pending; k++) memberStart[pendingTeam[k] + 1]++
    for (let t = 0; t < n; t++) { memberStart[t + 1] += memberStart[t]; memberFill[t] = memberStart[t] }
    for (let t = 0; t < n; t++) for (let k = rosterStart[t]; k < rosterStart[t + 1]; k++) members[memberFill[t]++] = roster[k]
    for (let k = 0; k < pending; k++) members[memberFill[pendingTeam[k]]++] = P + k
    const state = i32('rosterState', Q), taxiLast = i32('taxiLast', Q)
    for (let i = 0; i < P; i++) {
        const t = players[i].team, last = players[i].taxiLastYear
        state[i] = t < 0 || t >= n ? GONE : players[i].location === 'taxi' ? ON_TAXI : ON_ROSTER
        taxiLast[i] = last != null && Number.isFinite(last) ? last : NO_TAXI_LIMIT
    }
    // With no taxi seats a pending rookie must move up or go in the first season he can.
    for (let k = 0; k < pending; k++) {
        state[P + k] = ON_TAXI
        taxiLast[P + k] = snapshot.seasonYear + (seats > 0 ? taxiTime : 0) - 1
    }
    let longest = 0
    for (let t = 0; t < n; t++) longest = Math.max(longest, memberStart[t + 1] - memberStart[t])
    const active = i32('activeList', longest + 1), taxi = i32('taxiList', longest + 1)
    const rows = years * n
    const baseVal = f64('baseVal', rows * rosterSize), baseId = i32('baseId', rows * rosterSize), baseLen = i32('baseLen', rows)
    const cut = f64('newcomerCut', rows), taxiCount = i32('taxiCount', rows)
    const taxiId = i32('taxiId', Math.max(1, rows * seats)), taxiKeep = f64('taxiKeep', Math.max(1, rows * seats))
    const status = i32('rosterStatus', years * Q), place = i32('rowPlace', years * Q), lastActive = i32('lastActive', Q)
    place.fill(-1, 0, years * Q)
    lastActive.fill(-1, 0, Q)
    const record = (y: number, t: number, a: number) => {
        const c = y * n + t, row = c * rosterSize
        for (let k = 0; k < a; k++) {
            const i = active[k]
            baseVal[row + k] = later[y * Q + i]
            baseId[row + k] = i
            place[y * Q + i] = k
            lastActive[i] = y
        }
        baseLen[c] = a
        cut[c] = a >= rosterSize ? Math.max(waiverFloor, later[y * Q + active[a - 1]]) : waiverFloor
    }
    // Row 0 is this season's roster as it stands, taxi aside, for a season with no matchups to play from.
    for (let t = 0; t < n; t++) {
        let a = 0
        for (let k = memberStart[t]; k < memberStart[t + 1] && a < rosterSize; k++) if (state[members[k]] === ON_ROSTER) active[a++] = members[k]
        record(0, t, a)
        taxiCount[t] = 0
    }
    for (let y = 1; y < years; y++) {
        const now = y * Q, next = now + Q, seasonYear = snapshot.seasonYear + y
        for (let t = 0; t < n; t++) {
            let a = 0, x = 0
            for (let k = memberStart[t]; k < memberStart[t + 1]; k++) {
                const i = members[k], v = later[now + i]
                if (state[i] === ON_ROSTER) {
                    if (Math.max(v, later[next + i]) <= waiverFloor) { state[i] = GONE; continue }
                    let j = a++
                    while (j > 0 && later[now + active[j - 1]] < v) { active[j] = active[j - 1]; j-- }
                    active[j] = i
                } else if (state[i] === ON_TAXI) {
                    let j = x++
                    while (j > 0 && later[now + taxi[j - 1]] < v) { taxi[j] = taxi[j - 1]; j-- }
                    taxi[j] = i
                }
            }
            for (let k = rosterSize; k < a; k++) state[active[k]] = GONE
            a = Math.min(a, rosterSize)
            for (let k = 0; k < x; k++) {
                const i = taxi[k], v = later[now + i]
                const full = a >= rosterSize
                const bar = full ? Math.max(waiverFloor, later[now + active[a - 1]]) : waiverFloor
                const ended = seasonYear > taxiLast[i]
                if (v > bar || (ended && Math.max(v, later[next + i]) > bar)) {
                    // The player he beat goes, even when a rookie moving up on next season's value ranks below him now.
                    if (full) state[active[--a]] = GONE
                    state[i] = ON_ROSTER
                    let j = a++
                    while (j > 0 && later[now + active[j - 1]] < v) { active[j] = active[j - 1]; j-- }
                    active[j] = i
                } else if (ended) state[i] = GONE
            }
            const c = y * n + t, seat = c * seats
            let seated = 0
            for (let k = 0; k < x; k++) {
                const i = taxi[k]
                if (state[i] !== ON_TAXI) continue
                const kept = Math.max(later[now + i], later[next + i])
                if (seated === seats) {
                    if (seats === 0 || taxiKeep[seat + seats - 1] >= kept) { state[i] = GONE; continue }
                    state[taxiId[seat + --seated]] = GONE
                }
                let j = seated++
                while (j > 0 && taxiKeep[seat + j - 1] < kept) { taxiKeep[seat + j] = taxiKeep[seat + j - 1]; taxiId[seat + j] = taxiId[seat + j - 1]; j-- }
                taxiKeep[seat + j] = kept
                taxiId[seat + j] = i
            }
            taxiCount[c] = seated
            record(y, t, a)
        }
        for (let i = 0; i < Q; i++) status[now + i] = state[i]
    }
    return { waiverFloor, depth, rosterSize, seats, players: Q, baseVal, baseId, baseLen, cut, taxiId, taxiKeep, taxiCount, status, place, lastActive }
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

// Strength weights of a season's active values, best first, with waiver-level players filling the open spots.
function rowStrength(values: Float64Array, offset: number, len: number, rosterSize: number, depth: number, floor: number, weightAt: Float64Array): number {
    let sum = 0, i = 0, open = rosterSize - len
    for (let k = 0; k < depth; k++) {
        if (open > 0 && (i >= len || floor >= values[offset + i])) { sum += weightAt[k] * floor; open-- }
        else sum += weightAt[k] * values[offset + i++]
    }
    return sum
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
    const pending = previousDraftOrder(snapshot, n, previousSlot) ? pendingRookies(snapshot, n, rounds, previousSlot, pendingTeam, pendingPick) : 0
    const taxiTime = Math.max(1, Math.min(SLOT_PROJECTION_RULES.rookieTaxiSeasons, Math.floor(snapshot.taxiSeasons ?? Infinity)))
    const plan = planSeasons(snapshot, n, years, value, rosterStart, roster, taxiTime, pending, pendingTeam, pendingPick)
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
    const pairA = i32('pairA', pairCount), pairB = i32('pairB', pairCount), pairW = i32('pairW', pairCount)
    {
        let k = 0
        for (let w = 0; w < W; w++) {
            const pairs = weeks[w].pairs
            for (let i = 0; i + 1 < pairs.length; i += 2) {
                if (pairs[i] < 0 || pairs[i] >= n || pairs[i + 1] < 0 || pairs[i + 1] >= n) continue
                pairA[k] = pairs[i]; pairB[k] = pairs[i + 1]; pairW[k] = w * n; k++
            }
        }
        pairCount = k
    }

    // Later seasons: each team's planned roster, weighted by how often each rank starts, makes its strength, and
    // each draw adds the rookies its earlier drafts give the teams (see rosterSeason).
    const scale = rules.gamesPerWeek * efficiency
    const previousSlot = i32('previousSlot', n)
    const hasPrevious = previousDraftOrder(snapshot, n, previousSlot)
    const pendingTeam = i32('pendingTeam', rounds * n), pendingPick = i32('pendingPick', rounds * n)
    const pending = hasPrevious ? pendingRookies(snapshot, n, rounds, previousSlot, pendingTeam, pendingPick) : 0
    const taxiTime = Math.max(1, Math.min(rules.rookieTaxiSeasons, Math.floor(snapshot.taxiSeasons ?? Infinity)))
    const plan = planSeasons(snapshot, n, years, value, rosterStart, roster, taxiTime, pending, pendingTeam, pendingPick)
    const { waiverFloor, depth, rosterSize, seats } = plan
    const weightAt = f64('weightAt', depth)
    for (let k = 0; k < depth; k++) weightAt[k] = rules.startWeights[k]
    // Each team-season's strength, its prefix sums by roster index for rosterSeason, and fillAt, the first index whose
    // value the waiver floor matches or beats.
    const baseStrength = f64('baseStrength', years * n), prefix = f64('rowPrefix', years * n * (rosterSize + 1)), fillAt = i32('fillAt', years * n)
    for (let c = 0; c < years * n; c++) {
        const row = c * rosterSize, size = plan.baseLen[c]
        baseStrength[c] = scale * rowStrength(plan.baseVal, row, size, rosterSize, depth, waiverFloor, weightAt)
        let sum = 0
        fillAt[c] = size
        prefix[c * (rosterSize + 1)] = 0
        for (let k = 0; k < size; k++) {
            if (fillAt[c] === size && waiverFloor >= plan.baseVal[row + k]) fillAt[c] = k
            if (k < depth) sum += weightAt[k] * plan.baseVal[row + k]
            prefix[c * (rosterSize + 1) + k + 1] = sum
        }
    }
    // Rookie points per game by overall pick and years since the draft, to one season past the last projected one
    // for the look-ahead, so the loops below call no function: a double returned from a call V8 does not inline is
    // boxed, which cost about 100 KB of garbage a league.
    const span = years + 1
    const rookieValue = f64('rookieValue', rounds * n * span)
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
    const owner = i32('owner', picksTotal)
    for (let i = 0; i < picksTotal; i++) owner[i] = i % n
    for (const pick of snapshot.picks) {
        const y = pick.year - snapshot.seasonYear
        if (y < 0 || y >= years || pick.round < 1 || pick.round > rounds) continue
        if (pick.original < 0 || pick.original >= n || pick.owner < 0 || pick.owner >= n) continue
        owner[(y * rounds + pick.round - 1) * n + pick.original] = pick.owner
    }
    // Who drafts each pick's rookie: holderIf[2p] as the picks stand, holderIf[2p + 1] when an open swap runs. As
    // private.resolve_rookie_pick_swaps does at the draft, it runs when the counterparty's pick (swapFirst names
    // its original team) comes before the holder's own (swapSecond) in that round, and only while the holder
    // still owns his own pick. Neither pick's slot moves.
    const swapFirst = i32('swapFirst', picksTotal), swapSecond = i32('swapSecond', picksTotal), holderIf = i32('holderIf', 2 * picksTotal)
    for (let p = 0; p < picksTotal; p++) { swapFirst[p] = -1; swapSecond[p] = -1; holderIf[2 * p] = owner[p]; holderIf[2 * p + 1] = owner[p] }
    for (const swap of snapshot.swaps ?? []) {
        const y = swap.year - snapshot.seasonYear, h = swap.holder, c = swap.counterparty
        if (y < 0 || y >= years || swap.round < 1 || swap.round > rounds || h < 0 || h >= n || c < 0 || c >= n || h === c) continue
        const first = (y * rounds + swap.round - 1) * n
        if (owner[first + h] !== h || swapFirst[first + h] >= 0 || swapFirst[first + c] >= 0) continue
        swapFirst[first + h] = c; swapSecond[first + h] = h; holderIf[2 * (first + h) + 1] = owner[first + c]
        swapFirst[first + c] = c; swapSecond[first + c] = h; holderIf[2 * (first + c) + 1] = h
    }

    // A projected rookie joins his drafter's taxi the season after his draft year; one who could never beat the
    // waiver floor before his taxi time ends takes no seat, as his drafter would keep any prospect who could.
    // By draft year and round, mattersPlace lists from index (py x rounds + round) x n the places in the round of the
    // rookies who could, mattersCount how many; a draw logs each one's drafter in draftHolder at the same index.
    const mattersPlace = i32('mattersPlace', years * rounds * n), mattersCount = i32('mattersCount', years * rounds)
    const draftHolder = i32('draftHolder', years * rounds * n)
    mattersCount.fill(0, 0, years * rounds)
    for (let py = 0; py + 1 < years; py++) {
        const last = seats > 0 ? py + taxiTime : py
        for (let o = 0; o < rounds * n; o++) {
            const at = o * span - py, r = Math.floor(o / n)
            let matters = false
            for (let y = py + 1; y < years; y++) {
                if (y <= last) { if (rookieValue[at + y] > waiverFloor) { matters = true; break } }
                else { matters = Math.max(rookieValue[at + y], rookieValue[at + y + 1]) > waiverFloor; break }
            }
            if (matters) mattersPlace[(py * rounds + r) * n + mattersCount[py * rounds + r]++] = o - r * n
        }
    }
    // A draw numbers team t's rookies t x cap on, in draft order.
    const cap = Math.max(1, (years - 1) * rounds * n)
    const rookieAt = i32('rookieAt', n * cap), rookieLast = i32('rookieLast', n * cap), rookieState = i32('rookieState', n * cap)
    const teamRookies = i32('teamRookies', n * cap), teamCount = i32('teamRookieCount', n)
    const removed = i32('removed', plan.players), changed = i32('changed', n)
    removed.fill(0, 0, plan.players)
    changed.fill(0, 0, n)
    const gone = i32('gone', n * plan.players), goneCount = i32('goneCount', n)
    const tailVal = f64('tailVal', rosterSize + cap + 1), tailId = i32('tailId', rosterSize + cap + 1)
    const seatKeep = f64('seatKeep', seats + cap + 1), seatId = i32('seatId', seats + cap + 1)
    const taxiOrder = i32('taxiOrder', cap), taxiNow = f64('taxiNow', cap)

    const wins0 = f64('wins0', n), games0 = f64('games0', n), points0 = f64('points0', n)
    for (let t = 0; t < n; t++) {
        const team = snapshot.teams[t]
        wins0[t] = team.wins + 0.5 * team.ties
        games0[t] = team.wins + team.losses + team.ties
        points0[t] = team.pointsFor
    }
    const luck = Math.SQRT2 * rules.weekScoreSpread * efficiency * 1.2533141373155 / Math.sqrt(rules.seasonWeeks)
    const shrink = f64('shrink', years), noise = f64('noise', years)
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
    // y and that season's strength. A season's edge is its draft's classes as digits (see rankLaterSeasons): a
    // one-digit edge indexes nodeDigit, a longer one is listed from nodeChild. Each draw adds at most one node a
    // team-season; past the cap, teams play their seasons uncached.
    const digits = classes + 1
    const nodeCap = Math.min(n + sims * n * Math.max(0, years - firstYear), 1 << 16)
    const nodeKey = i32('nodeKey', nodeCap), nodeStrength = f64('nodeStrength', nodeCap), nodeDigit = i32('nodeDigit', nodeCap * digits)
    const nodeChild = i32('nodeChild', nodeCap), nodeNext = i32('nodeNext', nodeCap)
    nodeDigit.fill(-1, 0, n * digits)
    for (let t = 0; t < n; t++) nodeChild[t] = -1
    // A node's snapshot, the team's state after its season, lets a draw that leaves the cache there play on without
    // replaying: from snapStart in snapPool, snapRookies entries of 4 x a kept rookie's number among the team's
    // rookies this draw + his state, then snapGone ids of everyone gone; snapChanged copies changed.
    const snapStart = i32('snapStart', nodeCap), snapRookies = i32('snapRookies', nodeCap), snapGone = i32('snapGone', nodeCap)
    const snapChanged = i32('snapChanged', nodeCap), snapPool = i32('snapPool', 1 << 18)
    snapRookies.fill(0, 0, n); snapGone.fill(0, 0, n); snapChanged.fill(0, 0, n)
    const node = i32('teamNode', n), live = i32('teamLive', n), edge = i32('teamEdge', n), drafted = i32('teamDrafted', n)
    const nodeCount = i32('nodeCount', 2)
    nodeCount[0] = n; nodeCount[1] = 0
    const counts = i32('counts', years * n * n)
    counts.fill(0, 0, years * n * n)
    simulate(sims, Math.floor(options.seed ?? 20261217), n, years, firstYear, pairCount, pairA, pairB, pairW, MU, SD, teamOffset,
        wins0, games0, points0, baseStrength, shrink, noise, counts, rounds, snake, swapFirst, swapSecond, holderIf, mattersPlace, mattersCount, draftHolder, rookieValue, span,
        taxiTime, seats, rosterSize, depth, waiverFloor, scale, weightAt, plan.baseVal, plan.baseId, plan.baseLen, prefix, fillAt, plan.cut,
        plan.players, plan.place, plan.lastActive, plan.taxiId, plan.taxiKeep, plan.taxiCount, cap, rookieAt, rookieLast, rookieState,
        teamRookies, teamCount, removed, changed, gone, goneCount, tailVal, tailId, seatKeep, seatId, taxiOrder, taxiNow, classOf, digits, nodeCap, nodeKey, nodeStrength, nodeDigit, nodeChild, nodeNext, nodeCount, node, live, edge, drafted, snapStart,
            snapRookies, snapGone, snapChanged, snapPool)

    // Each year gives every slot to one team: rank by expected slot, ties by the draft rule on current standings.
    const uniqueSlot = assignUniqueSlots(n, years, counts, wins0, games0, points0)
    // Last season's picks not yet used land by its final standings, which the draft rule settles exactly.
    const picks = snapshot.picks
    const odds = new Float64Array(picks.length * n)
    const expected = new Float64Array(picks.length)
    const projectedSlot = new Int16Array(picks.length)
    for (let i = 0; i < picks.length; i++) {
        const pick = picks[i]
        if (pick.original < 0 || pick.original >= n || pick.round < 1) continue
        const reversed = snapshot.snake && pick.round % 2 === 0
        const y = pick.year - snapshot.seasonYear
        if (y === -1 && hasPrevious) {
            const slot = reversed ? n + 1 - previousSlot[pick.original] : previousSlot[pick.original]
            odds[i * n + slot - 1] = 1
            expected[i] = slot
            projectedSlot[i] = slot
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

// The draws run in two functions called once per draw: one plays this season's matchups, one ranks the later
// seasons. Each is optimized whole during the first league; one long loop would be entered by on-stack replacement
// and recompiled a dozen leagues later, running about three times slower until that finished. Every array goes in
// as a parameter rather than an object field: V8 ties optimized code to the type it recorded for an object's
// fields, and a fresh object on the next league discarded that code, leaving the second league as slow as the first.
function simulate(
    sims: number, seed: number, n: number, years: number, firstYear: number, pairCount: number, pairA: Int32Array, pairB: Int32Array,
    pairW: Int32Array, MU: Float64Array, SD: Float64Array, teamOffset: number, wins0: Float64Array, games0: Float64Array, points0: Float64Array,
    baseStrength: Float64Array, shrink: Float64Array, noise: Float64Array, counts: Int32Array, rounds: number, snake: number,
    swapFirst: Int32Array, swapSecond: Int32Array, holderIf: Int32Array, mattersPlace: Int32Array, mattersCount: Int32Array,
    draftHolder: Int32Array, rookieValue: Float64Array, span: number,
    taxiTime: number, seats: number, rosterSize: number, depth: number, floor: number, scale: number, weightAt: Float64Array,
    baseVal: Float64Array, baseId: Int32Array, baseLen: Int32Array, prefix: Float64Array, fillAt: Int32Array, cut: Float64Array, Q: number,
    place: Int32Array, lastActive: Int32Array, taxiId: Int32Array, taxiKeep: Float64Array, taxiCount: Int32Array, cap: number,
    rookieAt: Int32Array, rookieLast: Int32Array, rookieState: Int32Array, teamRookies: Int32Array, teamCount: Int32Array, removed: Int32Array,
    changed: Int32Array, gone: Int32Array, goneCount: Int32Array, tailVal: Float64Array, tailId: Int32Array, seatKeep: Float64Array,
    seatId: Int32Array, taxiOrder: Int32Array, taxiNow: Float64Array,
    classOf: Int32Array, digits: number, nodeCap: number, nodeKey: Int32Array, nodeStrength: Float64Array, nodeDigit: Int32Array,
    nodeChild: Int32Array, nodeNext: Int32Array, nodeCount: Int32Array, node: Int32Array, live: Int32Array, edge: Int32Array,
    drafted: Int32Array, snapStart: Int32Array, snapRookies: Int32Array, snapGone: Int32Array, snapChanged: Int32Array,
    snapPool: Int32Array,
): void {
    const table = normals(), wins = f64('wins', n), games = f64('games', n), points = f64('points', n), offset = f64('offset', n)
    const key = f64('key', n), key2 = f64('key2', n), strength = f64('strength', n), order = i32('order', n), slotOf = i32('slotOf', years * n)
    const teamAt = i32('teamAt', n)
    // A signed 32-bit start keeps the state a small integer V8 can pass between calls without deoptimizing;
    // the shifts read the same 32 bits either way.
    let x = (seed * 2654435761) | 0 || 1
    for (let sim = 0; sim < sims; sim++) {
        if (firstYear === 1) {
            x = playSeason(x, n, pairCount, pairA, pairB, pairW, MU, SD, teamOffset, wins0, games0, points0, counts, table, wins, games, points,
                offset, key, key2, order, slotOf)
        }
        x = rankLaterSeasons(x, n, years, firstYear, baseStrength, shrink, noise, counts, table, key, strength, slotOf, rounds, snake,
            swapFirst, swapSecond, holderIf, mattersPlace, mattersCount, draftHolder, rookieValue, span, taxiTime, seats, rosterSize, depth, floor, scale, weightAt,
            baseVal, baseId, baseLen, prefix, fillAt, cut, Q, place, lastActive, taxiId, taxiKeep, taxiCount, cap, rookieAt, rookieLast,
            rookieState, teamRookies, teamCount, removed, changed, gone, goneCount, sim + 1, tailVal, tailId, seatKeep, seatId, taxiOrder, taxiNow,
            teamAt, classOf, digits, nodeCap, nodeKey, nodeStrength, nodeDigit, nodeChild, nodeNext, nodeCount, node, live, edge, drafted, snapStart,
            snapRookies, snapGone, snapChanged, snapPool)
    }
}

// This season once: the remaining matchups from each team's weekly mean and spread plus a lasting team error.
function playSeason(
    seed: number, n: number, pairCount: number, pairA: Int32Array, pairB: Int32Array, pairW: Int32Array, MU: Float64Array, SD: Float64Array,
    teamOffset: number, wins0: Float64Array, games0: Float64Array, points0: Float64Array, counts: Int32Array, table: Float64Array,
    wins: Float64Array, games: Float64Array, points: Float64Array, offset: Float64Array, key: Float64Array, key2: Float64Array,
    order: Int32Array, slotOf: Int32Array,
): number {
    let x = seed
    for (let t = 0; t < n; t++) {
        wins[t] = wins0[t]; games[t] = games0[t]; points[t] = points0[t]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5
        offset[t] = teamOffset * table[x >>> 16]
    }
    for (let i = 0; i < pairCount; i++) {
        const a = pairA[i], b = pairB[i], w = pairW[i]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5
        const za = table[x >>> 16]
        x ^= x << 13; x ^= x >>> 17; x ^= x << 5
        const zb = table[x >>> 16]
        const sa = MU[w + a] + offset[a] + SD[w + a] * za
        const sb = MU[w + b] + offset[b] + SD[w + b] * zb
        points[a] += sa; points[b] += sb; games[a]++; games[b]++
        if (sa > sb) wins[a]++
        else wins[b]++
    }
    for (let t = 0; t < n; t++) {
        const g = games[t] > 1 ? games[t] : 1
        key[t] = wins[t] / g
        key2[t] = points[t] / g
    }
    rankDraftOrder(order, n, key, key2)
    for (let s = 0; s < n; s++) { slotOf[order[s]] = s; counts[order[s] * n + s]++ }
    return x
}

// The later seasons once: each team's roster strength with the rookies this draw's earlier drafts gave it, shrunk
// and with noise. Each draft logs the drafter of every rookie who matters (see projectPickSlots) and adds his class
// to the drafter's edge, by which the team reads its strength from the cache. A team that leaves the cache (see
// playTeam) lists its rookies in teamRookies, cap places a team; stamp marks this draw in removed and changed.
function rankLaterSeasons(
    seed: number, n: number, years: number, firstYear: number, baseStrength: Float64Array, shrink: Float64Array, noise: Float64Array,
    counts: Int32Array, table: Float64Array, key: Float64Array, strength: Float64Array, slotOf: Int32Array, rounds: number, snake: number,
    swapFirst: Int32Array, swapSecond: Int32Array, holderIf: Int32Array, mattersPlace: Int32Array, mattersCount: Int32Array,
    draftHolder: Int32Array, rookieValue: Float64Array, span: number,
    taxiTime: number, seats: number, rosterSize: number, depth: number, floor: number, scale: number, weightAt: Float64Array,
    baseVal: Float64Array, baseId: Int32Array, baseLen: Int32Array, prefix: Float64Array, fillAt: Int32Array, cut: Float64Array, Q: number,
    place: Int32Array, lastActive: Int32Array, taxiId: Int32Array, taxiKeep: Float64Array, taxiCount: Int32Array, cap: number,
    rookieAt: Int32Array, rookieLast: Int32Array, rookieState: Int32Array, teamRookies: Int32Array, teamCount: Int32Array, removed: Int32Array,
    changed: Int32Array, gone: Int32Array, goneCount: Int32Array, stamp: number, tailVal: Float64Array, tailId: Int32Array,
    seatKeep: Float64Array, seatId: Int32Array, taxiOrder: Int32Array, taxiNow: Float64Array, teamAt: Int32Array,
    classOf: Int32Array, digits: number, nodeCap: number, nodeKey: Int32Array, nodeStrength: Float64Array, nodeDigit: Int32Array,
    nodeChild: Int32Array, nodeNext: Int32Array, nodeCount: Int32Array, node: Int32Array, live: Int32Array, edge: Int32Array,
    drafted: Int32Array, snapStart: Int32Array, snapRookies: Int32Array, snapGone: Int32Array, snapChanged: Int32Array,
    snapPool: Int32Array,
): number {
    let x = seed
    const edgeLimit = Math.floor((0x7fffffff - digits) / digits)
    for (let t = 0; t < n; t++) { node[t] = t; live[t] = 0 }
    for (let y = firstYear; y < years; y++) {
        const yearBase = y * n
        for (let t = 0; t < n; t++) edge[t] = 0
        if (y > 0) {
            const draft = yearBase - n, py = y - 1
            for (let t = 0; t < n; t++) teamAt[slotOf[draft + t]] = t
            for (let r = 0; r < rounds; r++) {
                const reversed = snake === 1 && (r & 1) === 1, list = (py * rounds + r) * n, picks = mattersCount[py * rounds + r]
                for (let k = 0; k < picks; k++) {
                    const q = mattersPlace[list + k], p = list + teamAt[reversed ? n - 1 - q : q]
                    let v = 0
                    if (swapFirst[p] >= 0) {
                        const first = slotOf[draft + swapFirst[p]], second = slotOf[draft + swapSecond[p]]
                        if (reversed ? first > second : first < second) v = 1
                    }
                    const h = holderIf[2 * p + v]
                    draftHolder[list + k] = h
                    // This draft's classes in pick order, one base-digits digit each; -1 once past 31 bits.
                    edge[h] = edge[h] >= 0 && edge[h] <= edgeLimit ? edge[h] * digits + classOf[r * n + q] + 1 : -1
                    if (live[h] === 1) {
                        const j = h * cap + drafted[h]++
                        rookieAt[j] = (r * n + q) * span - py
                        rookieLast[j] = seats > 0 ? py + taxiTime : py
                        rookieState[j] = ON_TAXI
                        teamRookies[h * cap + teamCount[h]++] = j
                    }
                }
            }
        }
        // A team whose history through this season is cached reads its strength; any other plays it (see playTeam).
        for (let t = 0; t < n; t++) {
            const parent = node[t], key = edge[t]
            if (live[t] === 0 && parent >= 0 && key >= 0) {
                let child = -1
                if (key < digits) child = nodeDigit[parent * digits + key]
                else {
                    child = nodeChild[parent]
                    while (child >= 0 && nodeKey[child] !== key) child = nodeNext[child]
                }
                if (child >= 0) {
                    strength[t] = nodeStrength[child]
                    node[t] = child
                    continue
                }
            }
            playTeam(t, y, n, firstYear, rounds, span, taxiTime, mattersPlace, mattersCount, draftHolder, Q, cap, rosterSize, depth, seats, floor, scale, weightAt, baseVal, baseId, baseLen, baseStrength,
                prefix, fillAt, cut, place, lastActive, taxiId, taxiKeep, taxiCount, rookieValue, rookieAt, rookieLast, rookieState, teamRookies,
                teamCount, removed, changed, gone, goneCount, stamp, tailVal, tailId, seatKeep, seatId, taxiOrder, taxiNow, strength, digits,
                nodeCap, nodeKey, nodeStrength, nodeDigit, nodeChild, nodeNext, nodeCount, node, live, edge, drafted, snapStart, snapRookies,
                snapGone, snapChanged, snapPool)
        }
        let mean = 0
        for (let t = 0; t < n; t++) mean += strength[t]
        mean /= n
        const s = shrink[y], z = noise[y]
        for (let t = 0; t < n; t++) {
            x ^= x << 13; x ^= x >>> 17; x ^= x << 5
            key[t] = mean + s * (strength[t] - mean) + z * table[x >>> 16]
        }
        // Rank by counting the teams ahead, branch-free: an exact tie goes to the lower team index, as in the
        // stable sort this season uses, so teams before t count on <= and teams after it on <.
        for (let t = 0; t < n; t++) {
            const kt = key[t]
            let slot = 0
            for (let u = 0; u < t; u++) slot += +(key[u] <= kt)
            for (let u = t + 1; u < n; u++) slot += +(key[u] < kt)
            slotOf[yearBase + t] = slot
            counts[(yearBase + t) * n + slot]++
        }
    }
    return x
}

// One team's season y when the cache has no answer. A team still reading the cache takes its state after season y - 1
// from the parent node's snapshot, the state replaying its earlier seasons would leave, adds this draft's rookies and
// plays on directly for the rest of the draw, caching each season it plays while the pool has room.
function playTeam(
    t: number, y: number, n: number, firstYear: number, rounds: number, span: number, taxiTime: number, mattersPlace: Int32Array,
    mattersCount: Int32Array, draftHolder: Int32Array, Q: number, cap: number, rosterSize: number, depth: number, seats: number, floor: number, scale: number,
    weightAt: Float64Array, baseVal: Float64Array, baseId: Int32Array, baseLen: Int32Array, baseStrength: Float64Array, prefix: Float64Array,
    fillAt: Int32Array, cut: Float64Array, place: Int32Array, lastActive: Int32Array, taxiId: Int32Array, taxiKeep: Float64Array,
    taxiCount: Int32Array, rookieValue: Float64Array, rookieAt: Int32Array, rookieLast: Int32Array, rookieState: Int32Array,
    teamRookies: Int32Array, teamCount: Int32Array, removed: Int32Array, changed: Int32Array, gone: Int32Array, goneCount: Int32Array,
    stamp: number, tailVal: Float64Array, tailId: Int32Array, seatKeep: Float64Array, seatId: Int32Array, taxiOrder: Int32Array,
    taxiNow: Float64Array, strength: Float64Array, digits: number, nodeCap: number, nodeKey: Int32Array, nodeStrength: Float64Array,
    nodeDigit: Int32Array, nodeChild: Int32Array, nodeNext: Int32Array, nodeCount: Int32Array, node: Int32Array, live: Int32Array,
    edge: Int32Array, drafted: Int32Array, snapStart: Int32Array, snapRookies: Int32Array, snapGone: Int32Array, snapChanged: Int32Array,
    snapPool: Int32Array,
): void {
    const parent = node[t], key = edge[t], first = t * cap
    if (live[t] === 0) {
        live[t] = 1
        // The team's rookies this draw from draftHolder, this season's draft last from fresh on.
        let made = 0, fresh = 0
        for (let season = firstYear > 1 ? firstYear : 1; season <= y; season++) {
            const py = season - 1
            if (season === y) fresh = made
            for (let r = 0; r < rounds; r++) {
                const list = (py * rounds + r) * n, picks = mattersCount[py * rounds + r]
                for (let k = 0; k < picks; k++) {
                    if (draftHolder[list + k] !== t) continue
                    const j = first + made++
                    rookieAt[j] = (r * n + mattersPlace[list + k]) * span - py
                    rookieLast[j] = seats > 0 ? py + taxiTime : py
                    rookieState[j] = ON_TAXI
                }
            }
        }
        drafted[t] = made
        const at = snapStart[parent], kept = snapRookies[parent], lost = snapGone[parent]
        let count = 0
        for (let k = 0; k < kept; k++) {
            const entry = snapPool[at + k], j = first + (entry >> 2)
            rookieState[j] = entry & 3
            teamRookies[first + count++] = j
        }
        for (let k = fresh; k < made; k++) teamRookies[first + count++] = first + k
        teamCount[t] = count
        for (let k = 0; k < lost; k++) {
            const id = snapPool[at + kept + k]
            removed[id] = stamp
            gone[t * Q + k] = id
        }
        goneCount[t] = lost
        if (snapChanged[parent] === 1) changed[t] = stamp
    }
    if (teamCount[t] === 0 && changed[t] !== stamp) strength[t] = baseStrength[y * n + t]
    else {
        rosterSeason(t, y, n, Q, cap, rosterSize, depth, seats, floor, scale, weightAt, baseVal, baseId, baseLen, baseStrength, prefix,
            fillAt, cut, place, lastActive, taxiId, taxiKeep, taxiCount, rookieValue, rookieAt, rookieLast, rookieState, teamRookies,
            teamCount, removed, changed, gone, goneCount, stamp, tailVal, tailId, seatKeep, seatId, taxiOrder, taxiNow, strength)
    }
    const used = nodeCount[1], count = teamCount[t], lost = goneCount[t]
    if (parent >= 0 && key >= 0 && nodeCount[0] < nodeCap && used + count + lost <= snapPool.length) {
        const c = nodeCount[0]++
        nodeStrength[c] = strength[t]; nodeChild[c] = -1
        for (let d = 0; d < digits; d++) nodeDigit[c * digits + d] = -1
        if (key < digits) nodeDigit[parent * digits + key] = c
        else { nodeKey[c] = key; nodeNext[c] = nodeChild[parent]; nodeChild[parent] = c }
        let kept = 0
        for (let k = 0; k < count; k++) {
            const j = teamRookies[first + k]
            if (rookieState[j] !== GONE) snapPool[used + kept++] = (j - first) * 4 + rookieState[j]
        }
        for (let k = 0; k < lost; k++) snapPool[used + kept + k] = gone[t * Q + k]
        snapStart[c] = used; snapRookies[c] = kept; snapGone[c] = lost; snapChanged[c] = changed[t] === stamp ? 1 : 0
        nodeCount[1] = used + kept + lost
        node[t] = c
    } else node[t] = -1
}

// One team's season in one draw, played as planSeasons plays it with the team's rookies among its players: rookie
// j is worth rookieValue[rookieAt[j] + y] in season y. Whoever goes is gone for good: a planned player is marked in
// removed and listed in gone (Q places a team), and the team is marked in changed when a later season's plan still
// has him active. Once anything differs from the plan, its row above f stands as planned, with no waiver-level player
// among it, and tailVal and tailId hold the active players from f on, best first, an id below -1 naming rookie
// -2 - id; the strength then reads the plan's prefix sum to f and adds the tail.
function rosterSeason(
    t: number, y: number, n: number, Q: number, cap: number, rosterSize: number, depth: number, seats: number, floor: number, scale: number,
    weightAt: Float64Array, baseVal: Float64Array, baseId: Int32Array, baseLen: Int32Array, baseStrength: Float64Array, prefix: Float64Array,
    fillAt: Int32Array, cut: Float64Array, place: Int32Array, lastActive: Int32Array, taxiId: Int32Array, taxiKeep: Float64Array,
    taxiCount: Int32Array, rookieValue: Float64Array, rookieAt: Int32Array, rookieLast: Int32Array, rookieState: Int32Array,
    teamRookies: Int32Array, teamCount: Int32Array, removed: Int32Array, changed: Int32Array, gone: Int32Array, goneCount: Int32Array,
    stamp: number, tailVal: Float64Array, tailId: Int32Array, seatKeep: Float64Array, seatId: Int32Array, taxiOrder: Int32Array,
    taxiNow: Float64Array, strength: Float64Array,
): void {
    const c = y * n + t, row = c * rosterSize, first = t * cap, size = baseLen[c]
    let count = 0, waiting = 0, f = size, changes = 0
    for (let k = 0; k < teamCount[t]; k++) {
        const j = teamRookies[first + k]
        if (rookieState[j] === GONE) continue
        const v = rookieValue[rookieAt[j] + y]
        if (rookieState[j] === ON_ROSTER) {
            // Dropped for a waiver-level player when neither this season's value nor next beats the floor.
            if (Math.max(v, rookieValue[rookieAt[j] + y + 1]) <= floor) { rookieState[j] = GONE; continue }
            let at = size
            while (at > 0 && baseVal[row + at - 1] < v) at--
            if (at < f) f = at
            changes++
        } else {
            let i = waiting++
            while (i > 0 && taxiNow[i - 1] < v) { taxiNow[i] = taxiNow[i - 1]; taxiOrder[i] = taxiOrder[i - 1]; i-- }
            taxiNow[i] = v
            taxiOrder[i] = j
        }
        teamRookies[first + count++] = j
    }
    teamCount[t] = count
    if (changed[t] === stamp) {
        for (let k = 0; k < goneCount[t]; k++) {
            const at = place[y * Q + gone[t * Q + k]]
            if (at >= 0) { changes++; if (at < f) f = at }
        }
    }
    let tlen = -1
    if (changes > 0) {
        if (fillAt[c] < f) f = fillAt[c]
        tlen = tail(row, f, size, baseVal, baseId, removed, stamp, tailVal, tailId)
        for (let k = 0; k < count; k++) {
            const j = teamRookies[first + k]
            if (rookieState[j] !== ON_ROSTER) continue
            const v = rookieValue[rookieAt[j] + y]
            let i = tlen++
            while (i > 0 && tailVal[i - 1] < v) { tailVal[i] = tailVal[i - 1]; tailId[i] = tailId[i - 1]; i-- }
            tailVal[i] = v
            tailId[i] = -2 - j
        }
        // More players than spots, as when the plan moves a prospect up beside a rookie: the lowest this season goes.
        while (f + tlen > rosterSize) {
            const id = tailId[--tlen]
            if (id < 0) rookieState[-2 - id] = GONE
            else {
                removed[id] = stamp
                gone[t * Q + goneCount[t]++] = id
                if (lastActive[id] > y) changed[t] = stamp
            }
        }
    }
    // Taxi rookies, best this season first, move up as the plan's taxi players do.
    let left = 0
    for (let k = 0; k < waiting; k++) {
        const j = taxiOrder[k], v = taxiNow[k], ended = y > rookieLast[j]
        const bar = tlen < 0 ? cut[c] : f + tlen >= rosterSize ? Math.max(floor, tlen > 0 ? tailVal[tlen - 1] : baseVal[row + f - 1]) : floor
        if (v > bar || (ended && Math.max(v, rookieValue[rookieAt[j] + y + 1]) > bar)) {
            if (tlen < 0) {
                f = fillAt[c]
                tlen = tail(row, f, size, baseVal, baseId, removed, stamp, tailVal, tailId)
            }
            // The player he beat goes, even when a rookie moving up on next season's value ranks below him now.
            if (f + tlen >= rosterSize) {
                if (tlen === 0) { f--; tailVal[0] = baseVal[row + f]; tailId[0] = baseId[row + f]; tlen = 1 }
                const id = tailId[--tlen]
                if (id < 0) rookieState[-2 - id] = GONE
                else {
                    removed[id] = stamp
                    gone[t * Q + goneCount[t]++] = id
                    if (lastActive[id] > y) changed[t] = stamp
                }
            }
            while (f > 0 && baseVal[row + f - 1] < v) {
                for (let i = tlen; i > 0; i--) { tailVal[i] = tailVal[i - 1]; tailId[i] = tailId[i - 1] }
                f--
                tailVal[0] = baseVal[row + f]
                tailId[0] = baseId[row + f]
                tlen++
            }
            let i = tlen++
            while (i > 0 && tailVal[i - 1] < v) { tailVal[i] = tailVal[i - 1]; tailId[i] = tailId[i - 1]; i-- }
            tailVal[i] = v
            tailId[i] = -2 - j
            rookieState[j] = ON_ROSTER
        } else if (ended) rookieState[j] = GONE
        else taxiOrder[left++] = j
    }
    // The taxi seats go to the best prospects by keep value, planned or rookie; whoever loses his seat goes.
    if (left > 0 && taxiCount[c] + left > seats) {
        const seat = c * seats
        let seated = 0
        for (let k = 0; k < taxiCount[c]; k++) {
            const id = taxiId[seat + k]
            if (removed[id] === stamp) continue
            seatKeep[seated] = taxiKeep[seat + k]
            seatId[seated++] = id
        }
        for (let k = 0; k < left; k++) {
            const j = taxiOrder[k]
            const kept = Math.max(rookieValue[rookieAt[j] + y], rookieValue[rookieAt[j] + y + 1])
            if (seated >= seats) {
                if (seats === 0 || seatKeep[seats - 1] >= kept) { rookieState[j] = GONE; continue }
                const id = seatId[--seated]
                if (id < 0) rookieState[-2 - id] = GONE
                else {
                    removed[id] = stamp
                    gone[t * Q + goneCount[t]++] = id
                    if (lastActive[id] > y) changed[t] = stamp
                }
            }
            let i = seated++
            while (i > 0 && seatKeep[i - 1] < kept) { seatKeep[i] = seatKeep[i - 1]; seatId[i] = seatId[i - 1]; i-- }
            seatKeep[i] = kept
            seatId[i] = -2 - j
        }
    }
    if (tlen < 0) strength[t] = baseStrength[c]
    else {
        let sum = prefix[c * (rosterSize + 1) + f], i = 0, open = rosterSize - f - tlen
        for (let k = f; k < depth; k++) {
            if (open > 0 && (i >= tlen || floor >= tailVal[i])) { sum += weightAt[k] * floor; open-- }
            else sum += weightAt[k] * tailVal[i++]
        }
        strength[t] = scale * sum
    }
}

// The plan's active players of one team-season from index f on, less those this draw removed, into the tail.
function tail(
    row: number, f: number, size: number, baseVal: Float64Array, baseId: Int32Array, removed: Int32Array, stamp: number, tailVal: Float64Array,
    tailId: Int32Array,
): number {
    let tlen = 0
    for (let k = f; k < size; k++) {
        const id = baseId[row + k]
        if (removed[id] === stamp) continue
        tailVal[tlen] = baseVal[row + k]
        tailId[tlen++] = id
    }
    return tlen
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
