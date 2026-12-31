import { serverClockOffset } from '@/lib/server-clock'
import { isTradeParticipant, needsMemberAcceptance } from '@/lib/trade-perspective'
import type { Trade } from '@/lib/trades'
import type { TradeVetoMode } from '@/types/app'

export type OfferCounts = {
    incoming: number
    vetoes: number
    fixes: number
    waiting: number
    review: number
    validUntil: string | null
}

export type OfferRules = { tradeVetoMode?: TradeVetoMode; isCommissioner?: boolean; now?: number }

export function offerSection(trade: Trade, memberId: string, rules: OfferRules = {}) {
    if (!memberId || trade.replacedByTradeId) return null
    const now = rules.now ?? Date.now() + serverClockOffset()
    const participant = isTradeParticipant(trade, memberId)
    if (trade.status === 'pending') {
        if (!participant || (trade.expiresAt != null && !(Date.parse(trade.expiresAt) > now))) return null
        return needsMemberAcceptance(trade, memberId) ? 'incomingTrades' : 'outgoingTrades'
    }
    if (trade.status !== 'accepted') return null
    if (participant) return trade.rosterFix ? 'fixTrades' : null
    if (!trade.vetoWindowExpiresAt || !(Date.parse(trade.vetoWindowExpiresAt) > now)) return null
    // Legacy pages may contain windows without participant records. Only routed terms can establish the parties then.
    if (!trade.participants.length && !trade.routedItems.some(item => item.fromMemberId && item.toMemberId)) return null
    if (trade.routedItems.some(item => memberId === item.fromMemberId || memberId === item.toMemberId)) return null
    const allowed = rules.tradeVetoMode === 'member_vote' || (rules.tradeVetoMode === 'commissioner' && rules.isCommissioner)
    return allowed && !trade.myVetoed ? 'vetoableTrades' : 'reviewTrades'
}

export function replyLabel(label: string, count: number) {
    return count > 0 ? `${label}, ${count} offer${count === 1 ? '' : 's'} to answer` : label
}
