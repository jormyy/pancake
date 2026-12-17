// Projected draft slots (model slot-sim-v1): one league snapshot in, slot odds for every pick out.
// This season plays the remaining head-to-head weeks many times from each roster's daily best lineup.
// Later seasons give each team its best legal roster a year at a time, carry each earlier projected pick's
// rookie through its owner's taxi and roster, and rank teams by shrunk roster strength plus noise. The fitted constants come
// from a backtest of simulated leagues replaying the 2021-22 to 2025-26 NBA seasons under Pancake's rules.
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
// Rookies a team's later-season strength places one by one; any past the fourth count as the fourth.
const SHIFTS = 4
// A projected rookie who never moves up within the projection.
const NO_SEAT = -2

// Where a newcomer of this value ranks among a season's kept values, best first.
function rankIn(sortedValue: Float64Array, offset: number, depth: number, value: number): number {
    let lo = 0, hi = depth
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (sortedValue[offset + mid] >= value) lo = mid + 1
        else hi = mid
    }
    return lo
}

// Later seasons: each team fields its best legal roster, as a manager would. A player's value ages a year at a
// time and is discounted by the chance he has left the NBA, a waiver-level player taking his place. The best
// rosterSize players are active; the rest of the active and IR players are dropped. A taxi player adds nothing
// until he moves up, which he does when he beats both the last active player and the waiver floor, and must do
// or be dropped once his taxi time ends. Keep-or-drop calls take the better of this season's value and next,
// the leeway a developing rookie earns: an active player is dropped for a waiver-level one when neither beats the
// floor. A dropped player stays gone. Each team's season is kept as its depth best active values, waiver-level
// players filling open spots, and every player's place in status. A newcomer that season must beat cut, the last
// active player or the floor, and prospect holds the best values still on taxi, seats of them at most.
function planSeasons(snapshot: SlotProjectionSnapshot, n: number, years: number, value: Float64Array, rosterStart: Int32Array, roster: Int32Array) {
    const rules = SLOT_PROJECTION_RULES
    const players = snapshot.players
    const P = players.length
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
    const cut = f64('newcomerCut', years * n), prospect = f64('taxiProspects', years * n * seats), prospects = i32('taxiProspectCount', years * n)
    // Values run one season past the last projected one, for that season's look-ahead.
    const later = f64('later', (years + 1) * P)
    ageValues(players, years, value, waiverFloor, later)
    let longest = 0
    for (let t = 0; t < n; t++) longest = Math.max(longest, rosterStart[t + 1] - rosterStart[t])
    const state = i32('rosterState', P), active = i32('activeList', longest + 1), taxi = i32('taxiList', longest + 1)
    for (let i = 0; i < P; i++) {
        const t = players[i].team
        state[i] = t < 0 || t >= n ? GONE : players[i].location === 'taxi' ? ON_TAXI : ON_ROSTER
    }
    const stride = depth + 1
    const sortedValue = f64('sortedValue', years * n * stride), status = i32('rosterStatus', years * P)
    const fill = (y: number, t: number, kept: number) => {
        const offset = (y * n + t) * stride
        let open = rosterSize - kept, j = 0
        for (let k = 0; k < depth; k++) {
            const v = j < kept ? later[y * P + active[j]] : -1
            if (open > 0 && waiverFloor >= v) { sortedValue[offset + k] = waiverFloor; open-- }
            else { sortedValue[offset + k] = v; j++ }
        }
    }
    // Row 0 is this season's roster as it stands, taxi aside, for a season with no matchups to play from.
    for (let t = 0; t < n; t++) {
        let a = 0
        for (let k = rosterStart[t]; k < rosterStart[t + 1] && a < rosterSize; k++) if (state[roster[k]] === ON_ROSTER) active[a++] = roster[k]
        fill(0, t, a)
        cut[t] = waiverFloor
        prospects[t] = 0
    }
    for (let y = 1; y < years; y++) {
        const now = y * P, next = now + P, seasonYear = snapshot.seasonYear + y
        for (let t = 0; t < n; t++) {
            let a = 0, x = 0
            for (let k = rosterStart[t]; k < rosterStart[t + 1]; k++) {
                const i = roster[k], v = later[now + i]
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
                const cut = full ? Math.max(waiverFloor, later[now + active[a - 1]]) : waiverFloor
                const last = players[i].taxiLastYear
                const ended = last != null && Number.isFinite(last) && seasonYear > last
                if (v > cut || (ended && Math.max(v, later[next + i]) > cut)) {
                    // The player he beat goes, even when a rookie moving up on next season's value ranks below him now.
                    if (full) state[active[--a]] = GONE
                    state[i] = ON_ROSTER
                    let j = a++
                    while (j > 0 && later[now + active[j - 1]] < v) { active[j] = active[j - 1]; j-- }
                    active[j] = i
                } else if (ended) state[i] = GONE
            }
            const c = y * n + t
            cut[c] = a >= rosterSize ? Math.max(waiverFloor, later[now + active[a - 1]]) : waiverFloor
            let kept = 0
            for (let k = 0; k < x && kept < seats; k++) if (state[taxi[k]] === ON_TAXI) prospect[c * seats + kept++] = later[now + taxi[k]]
            prospects[c] = kept
            fill(y, t, a)
        }
        for (let i = 0; i < P; i++) status[now + i] = state[i]
    }
    return { waiverFloor, depth, sortedValue, status, seats, cut, prospect, prospects }
}

// Each player's value by season, aged and discounted by his chance of leaving the NBA, in later[y * P + i].
function ageValues(players: SlotSnapshotPlayer[], years: number, value: Float64Array, waiverFloor: number, later: Float64Array): void {
    const rules = SLOT_PROJECTION_RULES
    const P = players.length
    for (let i = 0; i < P; i++) {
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
            later[y * P + i] = stay * aged + (1 - stay) * waiverFloor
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
    const { value, rosterStart, roster } = orderRosters(snapshot, n)
    const plan = planSeasons(snapshot, n, years, value, rosterStart, roster)
    const P = snapshot.players.length
    return { waiverFloor: plan.waiverFloor, status: Uint8Array.from(plan.status.subarray(P, years * P)) }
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

    // Later seasons: each team's planned roster, weighted by how often each rank starts, makes its strength.
    // Suffix sums make the strength a rookie of a given value adds one binary search. Row m of them counts m
    // rookies already ranked above him on that roster, each having pushed the players below down a rank.
    const scale = rules.gamesPerWeek * efficiency
    const { waiverFloor, depth, sortedValue, seats, cut, prospect, prospects } = planSeasons(snapshot, n, years, value, rosterStart, roster)
    const stride = depth + 1
    const weightAt = f64('weightAt', stride + SHIFTS)
    for (let i = 0; i < stride + SHIFTS; i++) weightAt[i] = i < depth ? rules.startWeights[i] : 0
    const suffix = f64('suffix', years * n * SHIFTS * stride), baseStrength = f64('baseStrength', years * n)
    strengthRows(years * n, depth, scale, weightAt, sortedValue, suffix, baseStrength)
    // Rookie points per game by overall pick and years since the draft, to one season past the last projected one
    // for the look-ahead, so the loops below call no function: a double returned from a call V8 does not inline is
    // boxed, which cost about 100 KB of garbage a league.
    const span = years + 1
    const rookieValue = f64('rookieValue', rounds * n * span)
    for (let o = 0; o < rounds * n; o++) for (let k = 1; k < span; k++) rookieValue[o * span + k] = rookiePointsPerGame(o + 1, k)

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

    // A projected pick's rookie joins his drafter's taxi the season after his draft year and adds nothing there.
    // He moves up in the first season he beats the drafter's cut, the last active player or the waiver floor; in
    // the season after his taxi time he moves up if this season's or next season's value beats it, and is dropped
    // otherwise. With no taxi seat free when he arrives he is dropped at once: the drafter's better prospects
    // already on taxi, the rookies the drafter took before him and earlier classes still there keep theirs.
    // Once active he stays until he falls out of the roster's top depth, then is gone for good. A rookie who would
    // never move up takes no seat, as his drafter would cut him for any prospect who could. All but the seat
    // depends only on his slot, so each slot's timeline is worked out here and the draws only seat him.
    const taxiTime = Math.max(1, Math.min(rules.rookieTaxiSeasons, Math.floor(snapshot.taxiSeasons ?? Infinity)))
    const timelines = 2 * picksTotal * n
    const seatAhead = i32('seatAhead', timelines), taxiEnd = i32('taxiEnd', timelines)
    const promoteAt = i32('promoteAt', timelines), goneAt = i32('goneAt', timelines)
    rookieTimelines(years, rounds, n, snake, seats, taxiTime, span, swapFirst, holderIf, rookieValue, cut, prospect, prospects, sortedValue, stride,
        depth, seatAhead, taxiEnd, promoteAt, goneAt)

    // The draws seat only the rounds where a rookie may need a seat or a swap may run; elsewhere every rookie's
    // drafter and place follow from his slot alone.
    const watch = i32('watchRound', years * rounds)
    for (let py = 0; py < years; py++) {
        for (let r = 0; r < rounds; r++) {
            let needed = 0
            for (let o = 0; o < n && needed === 0; o++) {
                const p = (py * rounds + r) * n + o
                if (swapFirst[p] >= 0) needed = 1
                else if (py + 1 < years) for (let s = 0; s < n; s++) if (seatAhead[2 * p * n + s] >= 0) { needed = 1; break }
            }
            watch[py * rounds + r] = needed
        }
    }

    // Added strength of each rookie by season and by his slot, one entry per pick and drafter while he can be
    // active. Row m of an entry counts m rookies already active for the drafter that season, earlier entries
    // first; a later rookie who is in fact better is counted below them, which misplaces his weight by one rank's
    // step at most.
    const entryCap = Math.max(1, years * (years - 1) * rounds * n)
    const entryPick = i32('entryPick', entryCap), entryVariant = i32('entryVariant', entryCap)
    const entryOwner = i32('entryOwner', entryCap), entrySlot = i32('entrySlot', entryCap)
    const entryPlaces = i32('entryPlaces', entryCap * n), rookieRows = f64('rookieRows', entryCap * SHIFTS * n)
    const yearStart = i32('yearStart', years + 1)
    rookieEntries(years, rounds, n, snake, span, stride, depth, scale, swapFirst, holderIf, watch, promoteAt, goneAt, rookieValue, sortedValue,
        weightAt, suffix, entryPick, entryVariant, entryOwner, entrySlot, entryPlaces, rookieRows, yearStart)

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

    const counts = i32('counts', years * n * n)
    counts.fill(0, 0, years * n * n)
    simulate(sims, Math.floor(options.seed ?? 20261217), n, years, firstYear, pairCount, pairA, pairB, pairW, MU, SD, teamOffset,
        wins0, games0, points0, baseStrength, shrink, noise, counts, rounds, snake, seats, watch, swapFirst, swapSecond, holderIf,
        seatAhead, taxiEnd, rules.rookieTaxiSeasons, yearStart, entryPick, entryVariant, entryOwner, entrySlot, entryPlaces, rookieRows)

    // Each year gives every slot to one team: rank by expected slot, ties by the draft rule on current standings.
    const uniqueSlot = assignUniqueSlots(n, years, counts, wins0, games0, points0)
    const order = i32('order', n), key = f64('key', n), key2 = f64('key2', n)

    // Last season's picks not yet used land by its final standings, which the draft rule settles exactly.
    const previous = snapshot.previousTeams && snapshot.previousTeams.length === n ? snapshot.previousTeams : null
    const previousSlot = i32('previousSlot', n)
    if (previous) {
        for (let t = 0; t < n; t++) {
            const team = previous[t]
            const g = Math.max(1, team.wins + team.losses + team.ties)
            key[t] = (team.wins + 0.5 * team.ties) / g
            key2[t] = team.pointsFor / g
        }
        rankDraftOrder(order, n, key, key2)
        for (let s = 0; s < n; s++) previousSlot[order[s]] = s + 1
    }

    const picks = snapshot.picks
    const odds = new Float64Array(picks.length * n)
    const expected = new Float64Array(picks.length)
    const projectedSlot = new Int16Array(picks.length)
    for (let i = 0; i < picks.length; i++) {
        const pick = picks[i]
        if (pick.original < 0 || pick.original >= n || pick.round < 1) continue
        const reversed = snapshot.snake && pick.round % 2 === 0
        const y = pick.year - snapshot.seasonYear
        if (y === -1 && previous) {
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

// Each team-season's strength from its kept values, and the suffix sums a rookie's added strength reads.
function strengthRows(
    rows: number, depth: number, scale: number, weightAt: Float64Array, sortedValue: Float64Array, suffix: Float64Array, baseStrength: Float64Array,
): void {
    const stride = depth + 1
    for (let c = 0; c < rows; c++) {
        const offset = c * stride
        let base = 0
        for (let k = 0; k < depth; k++) base += weightAt[k] * sortedValue[offset + k]
        baseStrength[c] = base * scale
        for (let m = 0; m < SHIFTS; m++) {
            const row = (c * SHIFTS + m) * stride
            suffix[row + depth] = 0
            for (let k = depth - 1; k >= 0; k--) suffix[row + k] = suffix[row + k + 1] + (weightAt[k + m + 1] - weightAt[k + m]) * sortedValue[offset + k]
        }
    }
}

// Each projected rookie's timeline by pick, drafter and slot: where he waits for a taxi seat, his last taxi
// season, the season he moves up and the season he is gone.
function rookieTimelines(
    years: number, rounds: number, n: number, snake: number, seats: number, taxiTime: number, span: number, swapFirst: Int32Array,
    holderIf: Int32Array, rookieValue: Float64Array, cut: Float64Array, prospect: Float64Array, prospects: Int32Array, sortedValue: Float64Array,
    stride: number, depth: number, seatAhead: Int32Array, taxiEnd: Int32Array, promoteAt: Int32Array, goneAt: Int32Array,
): void {
    for (let py = 0; py + 1 < years; py++) {
        const arrive = py + 1, lastTaxi = seats > 0 ? py + taxiTime : py
        for (let r = 0; r < rounds; r++) {
            const reversed = snake === 1 && r % 2 === 1
            for (let o = 0; o < n; o++) {
                const p = (py * rounds + r) * n + o
                for (let v = 0; v < (swapFirst[p] >= 0 ? 2 : 1); v++) {
                    const h = holderIf[2 * p + v]
                    for (let s = 0; s < n; s++) {
                        const row = (2 * p + v) * n + s
                        // rookieValue[at + y] is his value in season y.
                        const at = (r * n + (reversed ? n - 1 - s : s)) * span - py
                        let promote = years
                        for (let y = arrive; y < years; y++) {
                            const rookie = rookieValue[at + y], bar = cut[y * n + h]
                            if (y <= lastTaxi) { if (rookie > bar) { promote = y; break } }
                            else { if (Math.max(rookie, rookieValue[at + y + 1]) > bar) promote = y; break }
                        }
                        let ahead = promote === years ? NO_SEAT : -1
                        if (promote !== arrive && promote !== years) {
                            const rookie = rookieValue[at + arrive], c = arrive * n + h
                            ahead = 0
                            while (ahead < prospects[c] && prospect[c * seats + ahead] >= rookie) ahead++
                        }
                        let gone = years
                        for (let y = promote; y < years; y++) {
                            if (rankIn(sortedValue, (y * n + h) * stride, depth, rookieValue[at + y]) >= depth) { gone = y; break }
                        }
                        seatAhead[row] = ahead
                        taxiEnd[row] = Math.min(promote - 1, lastTaxi, years - 1)
                        promoteAt[row] = promote
                        goneAt[row] = gone
                    }
                }
            }
        }
    }
}

// The rookie entries of each later season, as described where projectPickSlots sizes them.
function rookieEntries(
    years: number, rounds: number, n: number, snake: number, span: number, stride: number, depth: number, scale: number, swapFirst: Int32Array,
    holderIf: Int32Array, watch: Int32Array, promoteAt: Int32Array, goneAt: Int32Array, rookieValue: Float64Array, sortedValue: Float64Array,
    weightAt: Float64Array, suffix: Float64Array, entryPick: Int32Array, entryVariant: Int32Array, entryOwner: Int32Array, entrySlot: Int32Array,
    entryPlaces: Int32Array, rookieRows: Float64Array, yearStart: Int32Array,
): void {
    yearStart[0] = 0
    let entries = 0
    for (let y = 1; y < years; y++) {
        yearStart[y] = entries
        for (let py = 0; py < y; py++) {
            for (let r = 0; r < rounds; r++) {
                const reversed = snake === 1 && r % 2 === 1
                for (let o = 0; o < n; o++) {
                    const p = (py * rounds + r) * n + o
                    for (let v = 0; v < (swapFirst[p] >= 0 ? 2 : 1); v++) {
                        const first = (2 * p + v) * n
                        let active = 0
                        for (let s = 0; s < n; s++) if (promoteAt[first + s] <= y && y < goneAt[first + s]) active++
                        if (active === 0) continue
                        const e = entries++, h = holderIf[2 * p + v], offset = (y * n + h) * stride
                        entryPick[e] = p; entryVariant[e] = watch[py * rounds + r] === 1 ? v + 1 : 0; entryOwner[e] = h; entrySlot[e] = py * n + o
                        for (let s = 0; s < n; s++) {
                            const on = promoteAt[first + s] <= y && y < goneAt[first + s]
                            entryPlaces[e * n + s] = on ? 1 : 0
                            const rookie = rookieValue[(r * n + (reversed ? n - 1 - s : s)) * span + y - py]
                            const lo = rankIn(sortedValue, offset, depth, rookie)
                            for (let m = 0; m < SHIFTS; m++) {
                                rookieRows[(e * SHIFTS + m) * n + s] = on ? scale * (weightAt[lo + m] * rookie + suffix[((y * n + h) * SHIFTS + m) * stride + lo]) : 0
                            }
                        }
                    }
                }
            }
        }
    }
    yearStart[years] = entries
}

// The draws run in two functions called once per draw: one plays this season's matchups, one ranks the later
// seasons. Each is optimized whole during the first league; one long loop would be entered by on-stack replacement
// and recompiled a dozen leagues later, running about three times slower until that finished. Every array goes in
// as a parameter rather than an object field: V8 ties optimized code to the type it recorded for an object's
// fields, and a fresh object on the next league discarded that code, leaving the second league as slow as the first.
function simulate(
    sims: number, seed: number, n: number, years: number, firstYear: number, pairCount: number, pairA: Int32Array, pairB: Int32Array,
    pairW: Int32Array, MU: Float64Array, SD: Float64Array, teamOffset: number, wins0: Float64Array, games0: Float64Array, points0: Float64Array,
    baseStrength: Float64Array, shrink: Float64Array, noise: Float64Array, counts: Int32Array, rounds: number, snake: number, seats: number,
    watch: Int32Array, swapFirst: Int32Array, swapSecond: Int32Array, holderIf: Int32Array, seatAhead: Int32Array, taxiEnd: Int32Array, taxiSpan: number,
    yearStart: Int32Array, entryPick: Int32Array, entryVariant: Int32Array, entryOwner: Int32Array, entrySlot: Int32Array, entryPlaces: Int32Array, rookieRows: Float64Array,
): void {
    const table = normals(), wins = f64('wins', n), games = f64('games', n), points = f64('points', n), offset = f64('offset', n)
    const key = f64('key', n), key2 = f64('key2', n), strength = f64('strength', n), order = i32('order', n), slotOf = i32('slotOf', years * n)
    const live = i32('live', years * rounds * n), load = i32('taxiLoad', (years + taxiSpan) * n), teamAt = i32('teamAt', n), taken = i32('taken', n)
    live.fill(-1, 0, years * rounds * n)
    // A signed 32-bit start keeps the state a small integer V8 can pass between calls without deoptimizing;
    // the shifts read the same 32 bits either way.
    let x = (seed * 2654435761) | 0 || 1
    for (let sim = 0; sim < sims; sim++) {
        if (firstYear === 1) {
            x = playSeason(x, n, pairCount, pairA, pairB, pairW, MU, SD, teamOffset, wins0, games0, points0, counts, table, wins, games, points,
                offset, key, key2, order, slotOf)
        }
        x = rankLaterSeasons(x, n, years, firstYear, baseStrength, shrink, noise, counts, table, key, strength, slotOf, rounds, snake, seats,
            watch, swapFirst, swapSecond, holderIf, seatAhead, taxiEnd, taxiSpan, yearStart, entryPick, entryVariant, entryOwner, entrySlot,
            entryPlaces, rookieRows, live, sim * 3, load, teamAt, taken)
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

// The later seasons once: roster strength plus the rookies each earlier draw's slots bring, shrunk and with noise.
// For each pick of a watched round, live holds stamp plus 0 when its rookie was dropped for want of a taxi seat,
// else plus which drafter took him (1 as the picks stand, 2 after a swap); a stamp per draw spares clearing it.
// load counts each team's taxi seats taken by season, taxiSpan seasons past the last for the seats rookies hold there.
function rankLaterSeasons(
    seed: number, n: number, years: number, firstYear: number, baseStrength: Float64Array, shrink: Float64Array, noise: Float64Array,
    counts: Int32Array, table: Float64Array, key: Float64Array, strength: Float64Array, slotOf: Int32Array, rounds: number, snake: number,
    seats: number, watch: Int32Array, swapFirst: Int32Array, swapSecond: Int32Array, holderIf: Int32Array, seatAhead: Int32Array,
    taxiEnd: Int32Array, taxiSpan: number, yearStart: Int32Array, entryPick: Int32Array, entryVariant: Int32Array, entryOwner: Int32Array,
    entrySlot: Int32Array, entryPlaces: Int32Array, rookieRows: Float64Array, live: Int32Array, stamp: number, load: Int32Array, teamAt: Int32Array,
    taken: Int32Array,
): number {
    let x = seed
    for (let i = 0; i < (years + taxiSpan) * n; i++) load[i] = 0
    for (let y = firstYear; y < years; y++) {
        const yearBase = y * n
        if (y > 0) {
            // Last draft year's rookies take their taxi seats in draft order.
            const draft = yearBase - n
            for (let t = 0; t < n; t++) teamAt[slotOf[draft + t]] = t
            for (let r = 0; r < rounds; r++) {
                if (watch[(y - 1) * rounds + r] === 0) continue
                const reversed = snake === 1 && (r & 1) === 1
                for (let q = 0; q < n; q++) {
                    const s = reversed ? n - 1 - q : q, p = ((y - 1) * rounds + r) * n + teamAt[s]
                    let v = 0
                    if (swapFirst[p] >= 0) {
                        const first = slotOf[draft + swapFirst[p]], second = slotOf[draft + swapSecond[p]]
                        if (reversed ? first > second : first < second) v = 1
                    }
                    // Branch-free: whether a rookie finds a seat changes from draw to draw, and mispredicted branches
                    // here cost more than the work itself. His taxi time spans at most taxiSpan seasons from this one.
                    const h = holderIf[2 * p + v], row = (2 * p + v) * n + s, ahead = seatAhead[row], end = taxiEnd[row]
                    const kept = +(ahead < 0) | +(ahead + load[yearBase + h] < seats), waits = kept & +(ahead >= 0)
                    live[p] = stamp + kept * (v + 1)
                    for (let k = 0; k < taxiSpan; k++) load[yearBase + k * n + h] += waits & +(y + k <= end)
                }
            }
        }
        for (let t = 0; t < n; t++) { strength[t] = baseStrength[yearBase + t]; taken[t] = 0 }
        // Branch-free as the seating is; taken stops at the last shift row.
        for (let e = yearStart[y], last = yearStart[y + 1]; e < last; e++) {
            const variant = entryVariant[e]
            const on = +(variant === 0) | +(live[entryPick[e]] === stamp + variant)
            const h = entryOwner[e], s = slotOf[entrySlot[e]], m = taken[h]
            strength[h] += on * rookieRows[(e * SHIFTS + m) * n + s]
            taken[h] = m + (on & entryPlaces[e * n + s] & +(m < SHIFTS - 1))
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
