import { calculateFantasyPoints, roundFantasyPoints, snakeToStatLine } from '../lib/scoring'
import { isRegularSeasonGameId } from '../lib/nba'
import { supabase } from '../lib/supabase'
import { fetchAllPages } from '../lib/fetchAllPages'
import { limitCalls } from '../lib/runBounded'
import { endOfETDayUTC } from './scoreShared'

// Eight leagues are scored at once and each reads several batches, so they share these places.
const databaseCall = limitCalls(8)
const readPages: typeof fetchAllPages = page => fetchAllPages((from, to) => databaseCall(() => page(from, to)))

type LineupPlayer = {
    member_id: string
    player_id: string
    game_date: string
}

type LineupSlot = LineupPlayer & {
    slot_type: string
}

type PlayerEligibilitySource = {
    players?: {
        position: string | null
        eligible_positions: string[] | null
    } | {
        position: string | null
        eligible_positions: string[] | null
    }[] | null
}

type RosterPlayerForScore = PlayerEligibilitySource & {
    member_id: string
    player_id: string
    acquired_at: string | null
    is_on_ir: boolean | null
    is_on_taxi?: boolean | null
}

type RosterTransactionForScore = PlayerEligibilitySource & {
    id: string
    member_id: string
    player_id: string
    transaction_type: string
    occurred_at: string
    acquired_to_taxi: boolean | null
}

type StatRow = Record<string, unknown> & {
    player_id: string
    game_date: string
    nba_games?: {
        nba_game_id: string | null
        game_time?: string | null
        started_at?: string | null
    } | null
}

type LineupSlotTemplate = {
    slot_type: string
    slot_count: number | null
}

type LineupCandidate = {
    points: number
    eligible_positions: string[]
}

type PlayerPointsForWeek = {
    pointsByPlayerDate: Map<string, number>
    rosterCutoffByPlayerDate: Map<string, string>
}

type ActualLineupPointsInput = {
    lineupRows: LineupSlot[]
    pointsByPlayerDate: Map<string, number>
}

type MaxPossiblePointsInput = PlayerPointsForWeek & {
    rosterRows: RosterPlayerForScore[]
    rosterTransactionRows: RosterTransactionForScore[]
}

const ROSTER_ADD_TRANSACTION_TYPES = ['fa_add', 'waiver_add', 'trade_in', 'draft_won', 'carry_over']
const ROSTER_DROP_TRANSACTION_TYPES = ['fa_drop', 'waiver_drop', 'trade_out']
const ROSTER_INACTIVE_TRANSACTION_TYPES = ['ir_designate', 'taxi_designate']
const ROSTER_ACTIVE_TRANSACTION_TYPES = ['ir_return', 'taxi_return']
const ROSTER_HISTORY_TRANSACTION_TYPES = [
    ...ROSTER_ADD_TRANSACTION_TYPES,
    ...ROSTER_DROP_TRANSACTION_TYPES,
    ...ROSTER_INACTIVE_TRANSACTION_TYPES,
    ...ROSTER_ACTIVE_TRANSACTION_TYPES,
]
const ROSTER_ADD_TRANSACTION_TYPE_SET = new Set(ROSTER_ADD_TRANSACTION_TYPES)
const ROSTER_DROP_TRANSACTION_TYPE_SET = new Set(ROSTER_DROP_TRANSACTION_TYPES)
const ROSTER_INACTIVE_TRANSACTION_TYPE_SET = new Set(ROSTER_INACTIVE_TRANSACTION_TYPES)
const SLOT_ALLOWED_POSITIONS: Record<string, string[]> = {
    PG: ['PG'],
    SG: ['SG'],
    SF: ['SF'],
    PF: ['PF'],
    C: ['C'],
    G: ['PG', 'SG', 'G'],
    F: ['SF', 'PF', 'F'],
    UTIL: ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F'],
}

function memberPlayerKey(memberId: string, playerId: string): string {
    return `${memberId}|${playerId}`
}

function rosterPlayerEligibility(row: PlayerEligibilitySource): string[] {
    const player = Array.isArray(row.players) ? row.players[0] : row.players
    const eligible = player?.eligible_positions?.filter(Boolean) ?? []
    if (eligible.length > 0) return eligible
    return player?.position ? [player.position] : []
}

type ParsedTransaction = {
    tx: RosterTransactionForScore
    occurredAtMs: number
    eligibility: string[]
}

type ParsedRoster = {
    row: RosterPlayerForScore
    acquiredAtMs: number | null
    eligibility: string[]
}

function latestTransactionBefore(
    rows: ParsedTransaction[] | undefined,
    cutoffTime: number,
): ParsedTransaction | null {
    if (!rows) return null
    let latest: ParsedTransaction | null = null
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].occurredAtMs > cutoffTime) break
        latest = rows[i]
    }
    return latest
}

function latestAvailabilityAfterOwnership(
    rows: ParsedTransaction[] | undefined,
    ownershipTx: ParsedTransaction,
    cutoffTime: number,
): ParsedTransaction | null {
    if (!rows) return null
    let latest: ParsedTransaction | null = null
    const ownershipTime = ownershipTx.occurredAtMs
    const ownershipId = ownershipTx.tx.id
    for (let i = 0; i < rows.length; i += 1) {
        const entry = rows[i]
        const txTime = entry.occurredAtMs
        if (txTime > cutoffTime) break
        if (txTime < ownershipTime) continue
        if (txTime === ownershipTime && entry.tx.id.localeCompare(ownershipId) < 0) continue
        latest = entry
    }
    return latest
}

function latestAvailabilityAfterTime(
    rows: ParsedTransaction[] | undefined,
    startTime: number,
    cutoffTime: number,
): ParsedTransaction | null {
    if (!rows) return null
    let latest: ParsedTransaction | null = null
    for (let i = 0; i < rows.length; i += 1) {
        const entry = rows[i]
        const txTime = entry.occurredAtMs
        if (txTime > cutoffTime) break
        if (txTime < startTime) continue
        latest = entry
    }
    return latest
}

function statRosterCutoff(stat: StatRow): string {
    for (const value of [stat.nba_games?.game_time, stat.nba_games?.started_at]) {
        if (!value) continue
        const parsed = new Date(value)
        if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
    }
    return endOfETDayUTC(stat.game_date)
}

function parseIsoTimeMs(value: string): number {
    if (typeof value !== 'string') return NaN
    const len = value.length
    if ((len === 20 || len === 24) && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45 &&
        value.charCodeAt(10) === 84 && value.charCodeAt(13) === 58 && value.charCodeAt(16) === 58 &&
        value.charCodeAt(len - 1) === 90 && (len === 20 || value.charCodeAt(19) === 46)) {
        const d0 = value.charCodeAt(0) - 48, d1 = value.charCodeAt(1) - 48, d2 = value.charCodeAt(2) - 48, d3 = value.charCodeAt(3) - 48
        const d5 = value.charCodeAt(5) - 48, d6 = value.charCodeAt(6) - 48
        const d8 = value.charCodeAt(8) - 48, d9 = value.charCodeAt(9) - 48
        const d11 = value.charCodeAt(11) - 48, d12 = value.charCodeAt(12) - 48
        const d14 = value.charCodeAt(14) - 48, d15 = value.charCodeAt(15) - 48
        const d17 = value.charCodeAt(17) - 48, d18 = value.charCodeAt(18) - 48
        let d20 = 0, d21 = 0, d22 = 0
        if (len === 24) {
            d20 = value.charCodeAt(20) - 48; d21 = value.charCodeAt(21) - 48; d22 = value.charCodeAt(22) - 48
        }
        if ((d0 | d1 | d2 | d3 | d5 | d6 | d8 | d9 | d11 | d12 | d14 | d15 | d17 | d18 | d20 | d21 | d22) >= 0 &&
            (((d0 + 6) | (d1 + 6) | (d2 + 6) | (d3 + 6) | (d5 + 6) | (d6 + 6) | (d8 + 6) | (d9 + 6) |
                (d11 + 6) | (d12 + 6) | (d14 + 6) | (d15 + 6) | (d17 + 6) | (d18 + 6) |
                (d20 + 6) | (d21 + 6) | (d22 + 6)) & ~15) === 0) {
            const y0 = d0 * 1000 + d1 * 100 + d2 * 10 + d3
            const mo = d5 * 10 + d6, d = d8 * 10 + d9
            const h = d11 * 10 + d12, mi = d14 * 10 + d15, s = d17 * 10 + d18
            const maxDay = mo === 2 ? ((y0 % 4 === 0 && (y0 % 100 !== 0 || y0 % 400 === 0)) ? 29 : 28)
                : (mo === 4 || mo === 6 || mo === 9 || mo === 11 ? 30 : 31)
            if (y0 >= 1970 && y0 <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= maxDay && h <= 23 && mi <= 59 && s <= 59) {
                const y = mo <= 2 ? y0 - 1 : y0
                const era = (y / 400) | 0
                const yoe = y - era * 400
                const doy = (((153 * (mo > 2 ? mo - 3 : mo + 9) + 2) / 5) | 0) + d - 1
                const doe = yoe * 365 + ((yoe / 4) | 0) - ((yoe / 100) | 0) + doy
                return (((era * 146097 + doe - 719468) * 86400 + h * 3600 + mi * 60 + s) * 1000) + (d20 * 100 + d21 * 10 + d22)
            }
        }
    }
    return Date.parse(value)
}

function buildRosterEligibilityAtCutoff(
    rosterRows: RosterPlayerForScore[],
    rosterTransactionRows: RosterTransactionForScore[],
): {
    eligibilityAtCutoff: (memberId: string, playerId: string, cutoffMs: number) => string[]
    membersByPlayer: Map<string, Set<string>>
} {
    const currentRosterByMemberPlayer = new Map<string, ParsedRoster>()
    const membersByPlayer = new Map<string, Set<string>>()
    const addMemberForPlayer = (playerId: string, memberId: string) => {
        let members = membersByPlayer.get(playerId)
        if (!members) { members = new Set(); membersByPlayer.set(playerId, members) }
        members.add(memberId)
    }

    for (let i = 0; i < rosterRows.length; i += 1) {
        const row = rosterRows[i]
        addMemberForPlayer(row.player_id, row.member_id)
        currentRosterByMemberPlayer.set(memberPlayerKey(row.member_id, row.player_id), {
            row,
            acquiredAtMs: row.acquired_at ? parseIsoTimeMs(row.acquired_at) : null,
            eligibility: rosterPlayerEligibility(row),
        })
    }

    const ownershipTransactionsByMemberPlayer = new Map<string, ParsedTransaction[]>()
    const availabilityTransactionsByMemberPlayer = new Map<string, ParsedTransaction[]>()
    const hasAddOwnership = new Set<string>()
    for (let i = 0; i < rosterTransactionRows.length; i += 1) {
        const tx = rosterTransactionRows[i]
        addMemberForPlayer(tx.player_id, tx.member_id)
        const key = memberPlayerKey(tx.member_id, tx.player_id)
        const isAdd = ROSTER_ADD_TRANSACTION_TYPE_SET.has(tx.transaction_type)
        const isOwnership = isAdd || ROSTER_DROP_TRANSACTION_TYPE_SET.has(tx.transaction_type)
        if (isAdd) hasAddOwnership.add(key)
        const target = isOwnership
            ? ownershipTransactionsByMemberPlayer
            : availabilityTransactionsByMemberPlayer
        let rows = target.get(key)
        if (!rows) { rows = []; target.set(key, rows) }
        rows.push({
            tx,
            occurredAtMs: parseIsoTimeMs(tx.occurred_at),
            eligibility: isOwnership ? rosterPlayerEligibility(tx) : [],
        })
    }
    const compareParsedTx = (a: ParsedTransaction, b: ParsedTransaction) => {
        const byTime = a.occurredAtMs - b.occurredAtMs
        return byTime === 0 ? a.tx.id.localeCompare(b.tx.id) : byTime
    }
    for (const rows of ownershipTransactionsByMemberPlayer.values()) {
        if (rows.length > 1) rows.sort(compareParsedTx)
    }
    for (const rows of availabilityTransactionsByMemberPlayer.values()) {
        if (rows.length > 1) rows.sort(compareParsedTx)
    }

    const eligibilityAtCutoff = (memberId: string, playerId: string, cutoffMs: number): string[] => {
        const key = memberPlayerKey(memberId, playerId)
        const ownership = ownershipTransactionsByMemberPlayer.get(key)
        const latestOwnershipTransaction = latestTransactionBefore(ownership, cutoffMs)
        if (latestOwnershipTransaction) {
            if (!ROSTER_ADD_TRANSACTION_TYPE_SET.has(latestOwnershipTransaction.tx.transaction_type)) return []
            const latestAvailabilityTransaction = latestAvailabilityAfterOwnership(
                availabilityTransactionsByMemberPlayer.get(key),
                latestOwnershipTransaction,
                cutoffMs,
            )
            if (latestAvailabilityTransaction && ROSTER_INACTIVE_TRANSACTION_TYPE_SET.has(latestAvailabilityTransaction.tx.transaction_type)) return []
            if (!latestAvailabilityTransaction && latestOwnershipTransaction.tx.acquired_to_taxi === true) return []
            return latestOwnershipTransaction.eligibility
        }

        const currentRoster = currentRosterByMemberPlayer.get(key)
        if (!currentRoster) return []
        // Legacy transfers can carry the sender's acquired_at. Never use it before a recorded acquisition.
        if (hasAddOwnership.has(key)) return []
        if (currentRoster.row.is_on_ir || currentRoster.row.is_on_taxi) return []
        if (currentRoster.acquiredAtMs !== null && currentRoster.acquiredAtMs > cutoffMs) return []
        const latestAvailabilityTransaction = latestAvailabilityAfterTime(
            availabilityTransactionsByMemberPlayer.get(key),
            currentRoster.acquiredAtMs ?? Number.NEGATIVE_INFINITY,
            cutoffMs,
        )
        if (latestAvailabilityTransaction && ROSTER_INACTIVE_TRANSACTION_TYPE_SET.has(latestAvailabilityTransaction.tx.transaction_type)) return []
        return currentRoster.eligibility
    }

    return { eligibilityAtCutoff, membersByPlayer }
}

function canPlayStarterSlot(eligiblePositions: string[], slotType: string): boolean {
    const allowed = SLOT_ALLOWED_POSITIONS[slotType]
    if (!allowed || eligiblePositions.length === 0) return false
    for (let i = 0; i < eligiblePositions.length; i += 1) {
        if (allowed.includes(eligiblePositions[i])) return true
    }
    return false
}

function sortSlotsByFlexibility(slots: string[]): string[] {
    return [...slots].sort((a, b) => {
        const byFlex = (SLOT_ALLOWED_POSITIONS[a]?.length ?? 99) - (SLOT_ALLOWED_POSITIONS[b]?.length ?? 99)
        return byFlex === 0 ? a.localeCompare(b) : byFlex
    })
}

async function loadStarterSlots(leagueId: string): Promise<string[]> {
    const templates = await readPages<LineupSlotTemplate>((from, to) => supabase
        .from('lineup_slot_templates')
        .select('slot_type, slot_count')
        .eq('league_id', leagueId)
        .order('slot_type')
        .range(from, to))

    const slots: string[] = []
    for (const template of templates) {
        if (template.slot_type === 'BE' || template.slot_type === 'IR') continue
        if (!SLOT_ALLOWED_POSITIONS[template.slot_type]) continue
        const count = Number(template.slot_count ?? 0)
        for (let i = 0; i < count; i += 1) {
            slots.push(template.slot_type)
        }
    }
    return sortSlotsByFlexibility(slots)
}

const EXHAUSTIVE_LINEUP_CANDIDATE_LIMIT = 8

function assignedLineupPoints(candidates: LineupCandidate[], starterSlots: string[]): number {
    const slotCount = starterSlots.length
    const candCount = candidates.length
    const columnCount = candCount + slotCount
    const pool = (assignedLineupPoints as unknown as {
        _p?: {
            sm: Uint8Array; cm: Uint8Array; cp: Float64Array; rp: Float64Array; colP: Float64Array
            sl: Float64Array; vis: Uint8Array; rfc: Int32Array; prev: Int32Array; cfs: Int32Array
        }
    })._p ??= {
        sm: new Uint8Array(16), cm: new Uint8Array(32), cp: new Float64Array(32),
        rp: new Float64Array(17), colP: new Float64Array(49), sl: new Float64Array(49),
        vis: new Uint8Array(49), rfc: new Int32Array(49), prev: new Int32Array(49), cfs: new Int32Array(16),
    }
    if (pool.sm.length < slotCount) { pool.sm = new Uint8Array(slotCount + 8); pool.cfs = new Int32Array(slotCount + 8) }
    if (pool.cm.length < candCount) { pool.cm = new Uint8Array(candCount + 16); pool.cp = new Float64Array(candCount + 16) }
    if (pool.rp.length < slotCount + 1) pool.rp = new Float64Array(slotCount + 9)
    if (pool.colP.length < columnCount + 1) {
        const cap = columnCount + 17
        pool.colP = new Float64Array(cap)
        pool.sl = new Float64Array(cap)
        pool.vis = new Uint8Array(cap)
        pool.rfc = new Int32Array(cap)
        pool.prev = new Int32Array(cap)
    }
    const slotMasks = pool.sm
    for (let r = 0; r < slotCount; r++) {
        const s = starterSlots[r]
        slotMasks[r] = s === 'UTIL' ? 127 : s === 'PG' ? 1 : s === 'SG' ? 2 : s === 'SF' ? 4 : s === 'PF' ? 8 : s === 'C' ? 16 : s === 'G' ? 35 : s === 'F' ? 76 : 0
    }
    const candMasks = pool.cm
    const candPts = pool.cp
    for (let i = 0; i < candCount; i++) {
        let m = 0
        const pos = candidates[i].eligible_positions
        for (let k = 0; k < pos.length; k++) {
            const p = pos[k]
            m |= p === 'PG' ? 1 : p === 'SG' ? 2 : p === 'SF' ? 4 : p === 'PF' ? 8 : p === 'C' ? 16 : p === 'G' ? 32 : p === 'F' ? 64 : 0
        }
        candMasks[i] = m
        const pts = candidates[i].points
        candPts[i] = pts > 0 ? pts : 0
    }

    const rowPotential = pool.rp
    const columnPotential = pool.colP
    const slack = pool.sl
    const visited = pool.vis
    const rowForColumn = pool.rfc
    const previousColumn = pool.prev
    for (let r = 0; r <= slotCount; r += 1) rowPotential[r] = 0
    for (let c = 0; c <= columnCount; c += 1) {
        columnPotential[c] = 0
        rowForColumn[c] = 0
        previousColumn[c] = 0
    }

    let usedDummies = 0
    for (let row = 1; row <= slotCount; row += 1) {
        const activeCols = candCount + usedDummies + 1
        rowForColumn[0] = row
        let column = 0
        for (let c = 0; c <= activeCols; c += 1) {
            slack[c] = Infinity
            visited[c] = 0
        }
        do {
            visited[column] = 1
            const currentRow = rowForColumn[column]
            const rp = rowPotential[currentRow]
            const sMask = slotMasks[currentRow - 1]
            let delta = Infinity
            let nextColumn = 0
            for (let candidateColumn = 1; candidateColumn <= activeCols; candidateColumn += 1) {
                if (visited[candidateColumn]) continue
                let g = 0
                if (candidateColumn <= candCount) {
                    const idx = candidateColumn - 1
                    if ((candMasks[idx] & sMask) !== 0) g = candPts[idx]
                }
                const reduced = -g - rp - columnPotential[candidateColumn]
                if (reduced < slack[candidateColumn]) {
                    slack[candidateColumn] = reduced
                    previousColumn[candidateColumn] = column
                }
                if (slack[candidateColumn] < delta) {
                    delta = slack[candidateColumn]
                    nextColumn = candidateColumn
                }
            }
            if (delta !== 0) {
                for (let candidateColumn = 0; candidateColumn <= activeCols; candidateColumn += 1) {
                    if (visited[candidateColumn]) {
                        rowPotential[rowForColumn[candidateColumn]] += delta
                        columnPotential[candidateColumn] -= delta
                    } else {
                        slack[candidateColumn] -= delta
                    }
                }
            }
            column = nextColumn
        } while (rowForColumn[column] !== 0)
        if (column === activeCols) usedDummies += 1
        do {
            const previous = previousColumn[column]
            rowForColumn[column] = rowForColumn[previous]
            column = previous
        } while (column !== 0)
    }

    const candidateForSlot = pool.cfs
    for (let r = 0; r < slotCount; r += 1) candidateForSlot[r] = -1
    for (let column = 1; column <= candCount; column += 1) {
        const r = rowForColumn[column]
        if (r !== 0) candidateForSlot[r - 1] = column - 1
    }
    let total = 0
    for (let slot = slotCount - 1; slot >= 0; slot -= 1) {
        const index = candidateForSlot[slot]
        if (index >= 0 && (candMasks[index] & slotMasks[slot]) !== 0 && candPts[index] > 0) total = candidates[index].points + total
    }
    return total
}

function bestLineupPointsForDate(candidates: LineupCandidate[], starterSlots: string[]): number {
    const slotCount = starterSlots.length
    if (candidates.length === 0 || slotCount === 0) return 0

    let allFinite = true
    for (let i = 0; i < candidates.length; i += 1) {
        if (!Number.isFinite(candidates[i].points)) { allFinite = false; break }
    }

    if (candidates.length > slotCount && allFinite) {
        let allUtil = true
        for (let s = 0; s < slotCount; s += 1) {
            if (starterSlots[s] !== 'UTIL') { allUtil = false; break }
        }
        if (allUtil) {
            candidates = candidates
                .map((candidate, index) => ({ candidate, index }))
                .filter(({ candidate }) => candidate.points > 0
                    && canPlayStarterSlot(candidate.eligible_positions, 'UTIL'))
                .sort((a, b) => b.candidate.points - a.candidate.points)
                .slice(0, slotCount)
                .sort((a, b) => a.index - b.index)
                .map(({ candidate }) => candidate)
        }
    }

    const candCount = candidates.length
    if (candCount === 0) return 0
    if (candCount > EXHAUSTIVE_LINEUP_CANDIDATE_LIMIT && allFinite) {
        return assignedLineupPoints(candidates, starterSlots)
    }

    const pool = (bestLineupPointsForDate as unknown as {
        _dp?: { sm: Uint8Array; cm: Uint8Array; cp: Float64Array; se: Uint16Array; dp: Float64Array }
    })._dp ??= {
        sm: new Uint8Array(16), cm: new Uint8Array(32), cp: new Float64Array(32),
        se: new Uint16Array(16), dp: new Float64Array(1 << EXHAUSTIVE_LINEUP_CANDIDATE_LIMIT),
    }
    if (pool.sm.length < slotCount) { pool.sm = new Uint8Array(slotCount + 8); pool.se = new Uint16Array(slotCount + 8) }
    if (pool.cm.length < candCount) { pool.cm = new Uint8Array(candCount + 16); pool.cp = new Float64Array(candCount + 16) }

    const slotMasks = pool.sm
    for (let s = 0; s < slotCount; s += 1) {
        const st = starterSlots[s]
        slotMasks[s] = st === 'UTIL' ? 127 : st === 'PG' ? 1 : st === 'SG' ? 2 : st === 'SF' ? 4 : st === 'PF' ? 8 : st === 'C' ? 16 : st === 'G' ? 35 : st === 'F' ? 76 : 0
    }
    const candMasks = pool.cm
    const candPts = pool.cp
    for (let i = 0; i < candCount; i += 1) {
        let m = 0
        const pos = candidates[i].eligible_positions
        for (let k = 0; k < pos.length; k += 1) {
            const p = pos[k]
            m |= p === 'PG' ? 1 : p === 'SG' ? 2 : p === 'SF' ? 4 : p === 'PF' ? 8 : p === 'C' ? 16 : p === 'G' ? 32 : p === 'F' ? 64 : 0
        }
        candMasks[i] = m
        candPts[i] = candidates[i].points
    }

    if (candCount <= EXHAUSTIVE_LINEUP_CANDIDATE_LIMIT) {
        const slotElig = pool.se
        for (let s = 0; s < slotCount; s += 1) {
            const sm = slotMasks[s]
            let em = 0
            for (let i = 0; i < candCount; i += 1) {
                if ((candMasks[i] & sm) !== 0) em |= 1 << i
            }
            slotElig[s] = em
        }
        const maskSize = 1 << candCount
        const dp = pool.dp
        for (let mask = 0; mask < maskSize; mask += 1) dp[mask] = 0
        // Bottom-up in-place DP: slot s reads only mask and mask | bit (> mask) from slot s + 1,
        // visiting eligible candidates in ascending index order to preserve exact IEEE-754 arithmetic.
        for (let s = slotCount - 1; s >= 1; s -= 1) {
            const elig = slotElig[s]
            if (elig === 0) continue
            for (let mask = 0; mask < maskSize; mask += 1) {
                let avail = elig & ~mask
                if (avail === 0) continue
                let best = dp[mask]
                do {
                    const bit = avail & -avail
                    const i = 31 - Math.clz32(bit)
                    avail ^= bit
                    best = Math.max(best, candPts[i] + dp[mask | bit])
                } while (avail !== 0)
                dp[mask] = best
            }
        }
        let best = dp[0]
        let avail = slotElig[0]
        while (avail !== 0) {
            const bit = avail & -avail
            const i = 31 - Math.clz32(bit)
            avail ^= bit
            best = Math.max(best, candPts[i] + dp[bit])
        }
        return best
    }

    const memo = new Map<string, number>()

    function dfs(slotIndex: number, usedMask: bigint): number {
        if (slotIndex >= slotCount) return 0

        const key = `${slotIndex}:${usedMask.toString()}`
        const cached = memo.get(key)
        if (cached != null) return cached

        const sMask = slotMasks[slotIndex]
        let best = dfs(slotIndex + 1, usedMask)
        for (let i = 0; i < candCount; i += 1) {
            const bit = 1n << BigInt(i)
            if ((usedMask & bit) !== 0n) continue
            if ((candMasks[i] & sMask) === 0) continue

            best = Math.max(best, candPts[i] + dfs(slotIndex + 1, usedMask | bit))
        }

        memo.set(key, best)
        return best
    }

    return dfs(0, 0n)
}

async function loadLineupRows(
    memberIds: string[],
    leagueSeasonId: string,
    weekNumber: number,
): Promise<LineupSlot[]> {
    return readPages<LineupSlot>((from, to) => supabase
        .from('weekly_lineups')
        .select('member_id, player_id, slot_type, game_date')
        .in('member_id', memberIds)
        .eq('league_season_id', leagueSeasonId)
        .eq('week_number', weekNumber)
        .neq('slot_type', 'BE')
        .neq('slot_type', 'IR')
        .order('member_id')
        .order('game_date')
        .order('slot_type')
        .order('player_id')
        .order('id')
        .range(from, to))
}

const STATS_PLAYER_BATCH = 150

function loadPlayerStatsForWeek(
    playerIds: string[],
    seasonYear: number,
    weekStart: string,
    weekEnd: string,
): Promise<StatRow[]> {
    return readPages<StatRow>((from, to) => supabase
        .from('player_game_stats')
        .select(
            'player_id,game_date,points,rebounds,assists,steals,blocks,turnovers,' +
                'three_pointers_made,field_goals_made,field_goals_attempted,' +
                'free_throws_made,free_throws_attempted,double_double,triple_double,did_not_play,' +
                'nba_games!inner(nba_game_id,game_time,started_at)',
        )
        .in('player_id', playerIds)
        .eq('season_year', seasonYear)
        .gte('game_date', weekStart)
        .lte('game_date', weekEnd)
        .order('player_id')
        .order('game_date')
        .order('id')
        .range(from, to)
        .returns<StatRow[]>())
}

async function loadPlayerPointsForWeek(
    playerIds: string[],
    seasonYear: number,
    settings: Record<string, number>,
    weekStart: string,
    weekEnd: string,
): Promise<PlayerPointsForWeek> {
    if (playerIds.length === 0) {
        return { pointsByPlayerDate: new Map(), rosterCutoffByPlayerDate: new Map() }
    }

    const batchPromises: Promise<StatRow[]>[] = []
    for (let start = 0; start < playerIds.length; start += STATS_PLAYER_BATCH) {
        const batch = playerIds.slice(start, start + STATS_PLAYER_BATCH)
        batchPromises.push(loadPlayerStatsForWeek(batch, seasonYear, weekStart, weekEnd))
    }
    const batchResults = await Promise.all(batchPromises)
    const stats: StatRow[] = []
    for (let i = 0; i < batchResults.length; i += 1) {
        const rows = batchResults[i]
        for (let j = 0; j < rows.length; j += 1) stats.push(rows[j])
    }

    const pointsByPlayerDate = new Map<string, number>()
    const rosterCutoffByPlayerDate = new Map<string, string>()
    for (const stat of stats) {
        if (!isRegularSeasonGameId(stat.nba_games?.nba_game_id)) continue
        const key = `${stat.player_id}|${stat.game_date}`
        const current = pointsByPlayerDate.get(key) ?? 0
        pointsByPlayerDate.set(
            key,
            current + calculateFantasyPoints(snakeToStatLine(stat), settings),
        )
        const cutoff = statRosterCutoff(stat)
        const currentCutoff = rosterCutoffByPlayerDate.get(key)
        if (!currentCutoff || cutoff < currentCutoff) {
            rosterCutoffByPlayerDate.set(key, cutoff)
        }
    }

    return { pointsByPlayerDate, rosterCutoffByPlayerDate }
}

async function loadActualLineupPointsInput(
    memberIds: string[],
    leagueSeasonId: string,
    seasonYear: number,
    weekNumber: number,
    settings: Record<string, number>,
    weekStart: string,
    weekEnd: string,
): Promise<ActualLineupPointsInput | null> {
    const lineupRows = await loadLineupRows(memberIds, leagueSeasonId, weekNumber)
    if (lineupRows.length === 0) return null

    const playerIds = [...new Set(lineupRows.map((row) => row.player_id))]
    const { pointsByPlayerDate } = await loadPlayerPointsForWeek(
        playerIds,
        seasonYear,
        settings,
        weekStart,
        weekEnd,
    )

    return { lineupRows, pointsByPlayerDate }
}

async function loadMaxPossiblePointsInput(
    memberIds: string[],
    leagueSeasonId: string,
    seasonYear: number,
    settings: Record<string, number>,
    weekStart: string,
    weekEnd: string,
): Promise<MaxPossiblePointsInput> {
    const [rosterRows, rosterTransactionRows] = await Promise.all([
        readPages<RosterPlayerForScore>((from, to) => supabase
            .from('roster_players')
            .select('member_id, player_id, acquired_at, is_on_ir, is_on_taxi, players(position, eligible_positions)')
            .in('member_id', memberIds)
            .eq('league_season_id', leagueSeasonId)
            .eq('is_on_ir', false)
            .eq('is_on_taxi', false)
            .order('member_id')
            .order('player_id')
            .order('id')
            .range(from, to)),
        readPages<RosterTransactionForScore>((from, to) => supabase
            .from('roster_transactions')
            .select('id, member_id, player_id, transaction_type, occurred_at, acquired_to_taxi, players(position, eligible_positions)')
            .in('member_id', memberIds)
            .eq('league_season_id', leagueSeasonId)
            .in('transaction_type', ROSTER_HISTORY_TRANSACTION_TYPES)
            // An incoming trade after this week still rules out the recipient's inherited acquisition date.
            .or(`occurred_at.lte.${endOfETDayUTC(weekEnd)},transaction_type.eq.trade_in`)
            .order('member_id')
            .order('player_id')
            .order('occurred_at')
            .order('id')
            .range(from, to)),
    ])

    const playerIdSet = new Set<string>()
    for (let i = 0; i < rosterRows.length; i += 1) playerIdSet.add(rosterRows[i].player_id)
    for (let i = 0; i < rosterTransactionRows.length; i += 1) playerIdSet.add(rosterTransactionRows[i].player_id)
    const playerPoints = await loadPlayerPointsForWeek(
        [...playerIdSet],
        seasonYear,
        settings,
        weekStart,
        weekEnd,
    )

    return { ...playerPoints, rosterRows, rosterTransactionRows }
}

export async function calcWeekPointsByMember(
    memberIds: string[],
    leagueSeasonId: string,
    seasonYear: number,
    weekNumber: number,
    settings: Record<string, number>,
    weekStart: string,
    weekEnd: string,
): Promise<Map<string, number>> {
    if (memberIds.length === 0) return new Map()

    const loaded = await loadActualLineupPointsInput(
        memberIds,
        leagueSeasonId,
        seasonYear,
        weekNumber,
        settings,
        weekStart,
        weekEnd,
    )
    if (!loaded) return new Map(memberIds.map((id) => [id, 0]))
    const { lineupRows, pointsByPlayerDate } = loaded

    const pointsByMember = new Map(memberIds.map((id) => [id, 0]))
    for (const row of lineupRows) {
        pointsByMember.set(
            row.member_id,
            (pointsByMember.get(row.member_id) ?? 0) + (pointsByPlayerDate.get(`${row.player_id}|${row.game_date}`) ?? 0),
        )
    }

    for (const [memberId, points] of pointsByMember) {
        pointsByMember.set(memberId, roundFantasyPoints(points))
    }

    return pointsByMember
}

export async function calcWeekMaxPossiblePointsByMember(
    memberIds: string[],
    leagueId: string,
    leagueSeasonId: string,
    seasonYear: number,
    settings: Record<string, number>,
    weekStart: string,
    weekEnd: string,
): Promise<Map<string, number>> {
    if (memberIds.length === 0) return new Map()

    const starterSlots = await loadStarterSlots(leagueId)
    if (starterSlots.length === 0) return new Map(memberIds.map((id) => [id, 0]))

    const loaded = await loadMaxPossiblePointsInput(
        memberIds,
        leagueSeasonId,
        seasonYear,
        settings,
        weekStart,
        weekEnd,
    )
    const { pointsByPlayerDate, rosterCutoffByPlayerDate, rosterRows, rosterTransactionRows } = loaded
    const { eligibilityAtCutoff, membersByPlayer } = buildRosterEligibilityAtCutoff(rosterRows, rosterTransactionRows)
    const memberSet = new Set(memberIds)

    const candidatesByMemberDate = new Map<string, Map<string, LineupCandidate[]>>()
    for (const [key, points] of pointsByPlayerDate) {
        const sep = key.indexOf('|')
        const playerId = key.slice(0, sep)
        const playerMembers = membersByPlayer.get(playerId)
        if (!playerMembers) continue
        const gameDate = key.slice(sep + 1)
        const cutoffMs = parseIsoTimeMs(rosterCutoffByPlayerDate.get(key) ?? endOfETDayUTC(gameDate))
        for (const memberId of playerMembers) {
            if (!memberSet.has(memberId)) continue
            const eligiblePositions = eligibilityAtCutoff(memberId, playerId, cutoffMs)
            if (eligiblePositions.length === 0) continue
            let dateCandidatesByMember = candidatesByMemberDate.get(memberId)
            if (!dateCandidatesByMember) {
                dateCandidatesByMember = new Map<string, LineupCandidate[]>()
                candidatesByMemberDate.set(memberId, dateCandidatesByMember)
            }
            let candidates = dateCandidatesByMember.get(gameDate)
            if (!candidates) {
                candidates = []
                dateCandidatesByMember.set(gameDate, candidates)
            }
            candidates.push({
                points,
                eligible_positions: eligiblePositions,
            })
        }
    }

    const maxPointsByMember = new Map<string, number>()
    for (const memberId of memberIds) {
        let maxPoints = 0
        for (const candidates of candidatesByMemberDate.get(memberId)?.values() ?? []) {
            maxPoints += bestLineupPointsForDate(candidates, starterSlots)
        }
        maxPointsByMember.set(memberId, roundFantasyPoints(maxPoints))
    }

    return maxPointsByMember
}
