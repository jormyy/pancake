import type { RosterStatsMaps } from '@/lib/roster-stats'
import type { TradeItem, TradePickItem } from '@/lib/trades'

export { TRANSACTION_LABELS, activityEventCategory } from '@/lib/shared/transaction-labels'

export type TransactionRow = {
    id: string
    memberId: string | null
    targetMemberId?: string | null
    teamName: string
    targetTeamName?: string | null
    playerId: string | null
    playerName: string
    position: string | null
    eligiblePositions: string[]
    nbaId: string | null
    nbaTeam?: string | null
    injuryStatus?: string | null
    yearsExp?: number | null
    careerGames?: number | null
    transactionType: string
    occurredAt: string
    isSystem?: boolean
    bidAmount?: number | null
    title?: string
    body?: string | null
    participantTeamNames?: string[]
    tradePlayers?: (Partial<Extract<TradeItem, { kind: 'player' }>> & { kind: 'player'; playerId: string; playerName: string; tradeValue: number | null; fromMemberId: string; toMemberId: string; fromTeamName: string; toTeamName: string })[]
    tradeFaab?: (Extract<TradeItem, { kind: 'faab' }> & { fromMemberId: string; toMemberId: string; fromTeamName: string; toTeamName: string })[]
    tradePicks?: (TradePickItem & { fromTeamName: string; toTeamName: string })[]
}

const ADD_TYPES = new Set(['waiver_add', 'fa_add'])
const DROP_TYPES = new Set(['waiver_drop', 'fa_drop'])
const WIN_EVENTS = new Set(['faab_bid_won', 'waiver_claim_succeeded', 'free_agent_added'])
const LOST_EVENTS = new Set(['faab_bid_lost', 'waiver_claim_failed_priority'])

function batchKey(row: TransactionRow) {
    return row.occurredAt.slice(0, 19)
}

const BID_RE = /\$(\d+)/

function rowRank(type: string): number {
    if (ADD_TYPES.has(type) || WIN_EVENTS.has(type)) return 0
    return DROP_TYPES.has(type) ? 1 : 2
}

function organizeBatch(batch: TransactionRow[], out: TransactionRow[]): void {
    const len = batch.length
    if (len === 0) return
    if (len === 1) { out.push(batch[0]); return }
    const adds = new Set<string>()
    for (let i = 0; i < len; i++) {
        const row = batch[i]
        if (row.playerId && ADD_TYPES.has(row.transactionType)) adds.add(row.playerId)
    }
    let bids: Map<string, number> | null = null
    const kept: TransactionRow[] = []
    for (let i = 0; i < len; i++) {
        const row = batch[i]
        if (row.isSystem && row.playerId && WIN_EVENTS.has(row.transactionType) && adds.has(row.playerId)) {
            if (row.transactionType === 'faab_bid_won' && row.body) {
                const match = BID_RE.exec(row.body)
                if (match) (bids ??= new Map()).set(row.playerId, Number(match[1]))
            }
            continue
        }
        kept.push(row)
    }
    if (bids) {
        for (let i = 0; i < kept.length; i++) {
            const row = kept[i]
            if (row.playerId && ADD_TYPES.has(row.transactionType)) {
                const amount = bids.get(row.playerId)
                if (amount !== undefined) kept[i] = { ...row, bidAmount: amount }
            }
        }
    }
    const teamOrder = new Map<string, number>()
    for (let i = 0; i < kept.length; i++) {
        const row = kept[i]
        const team = row.memberId ?? row.targetMemberId ?? ''
        if (!teamOrder.has(team)) teamOrder.set(team, teamOrder.size)
    }
    kept.sort((a, b) => {
        const lostA = LOST_EVENTS.has(a.transactionType) ? 1 : 0
        const lostB = LOST_EVENTS.has(b.transactionType) ? 1 : 0
        if (lostA !== lostB) return lostA - lostB
        const teamA = teamOrder.get(a.memberId ?? a.targetMemberId ?? '') ?? 0
        const teamB = teamOrder.get(b.memberId ?? b.targetMemberId ?? '') ?? 0
        return teamA - teamB || rowRank(a.transactionType) - rowRank(b.transactionType)
    })
    for (let i = 0; i < kept.length; i++) out.push(kept[i])
}

export function organizeActivity(rows: TransactionRow[]): TransactionRow[] {
    const n = rows.length
    if (n < 2) return rows.slice()
    const result: TransactionRow[] = []
    let batch: TransactionRow[] = [rows[0]]
    let currentKey = batchKey(rows[0])
    for (let i = 1; i < n; i++) {
        const row = rows[i]
        const key = batchKey(row)
        if (key !== currentKey) {
            organizeBatch(batch, result)
            batch = [row]
            currentKey = key
        } else {
            batch.push(row)
        }
    }
    organizeBatch(batch, result)
    return result
}

export function tradeActivityPlayerIds(rows: TransactionRow[]): string[] {
    return [...new Set(rows.flatMap(row => row.tradePlayers?.map(player => player.playerId) ?? []))].sort()
}

export function withTradeAverages(rows: TransactionRow[], stats: RosterStatsMaps): TransactionRow[] {
    return rows.map(row => row.tradePlayers?.length ? {
        ...row,
        tradePlayers: row.tradePlayers.map(player => ({
            ...player,
            avgFantasyPoints: stats.avgMap.get(player.playerId) ?? null,
            avgMinutesPlayed: stats.avgStatsMap.get(player.playerId)?.avg_minutes_played ?? null,
        })),
    } : row)
}
