import { useCallback, useEffect } from 'react'
import { offerSection } from '@/lib/trade-offers'
import { useTradeViewPage, type TradePage } from '@/hooks/use-trade-view-page'
import type { TradeRosterPlan } from '@/lib/trades'

export function useTradesFeed(memberId: string, leagueId: string, online = true, options: { autoLoad?: boolean; accountId?: string | null; visit?: { page?: TradePage } } = {}) {
    const feed = useTradeViewPage(memberId, leagueId, 'offers', online, options.autoLoad !== false, options.accountId, { visit: options.visit })
    // Legacy pages include expired offers. With no rendered rows the list has no scroll boundary to trigger paging.
    const { loadMore, loadingMore, loadMoreError } = feed
    const seekingOffer = online && !!feed.context && !feed.offerCounts && feed.hasMore && !feed.isSnapshot &&
        !feed.trades.some(trade => offerSection(trade, memberId))
    useEffect(() => {
        if (seekingOffer && !loadingMore && !loadMoreError) void loadMore()
    }, [seekingOffer, loadingMore, loadMoreError, loadMore])
    const updateTrades = feed.updateTrades
    const updateRosterPlan = useCallback((tradeId: string, plan: TradeRosterPlan) => {
        updateTrades(trades => trades.map(trade => trade.id !== tradeId ? trade : { ...trade,
            routedItems: trade.routedItems.map(item => item.kind === 'player' && item.toMemberId === memberId ? { ...item, toTaxi: item.fromTaxi === true || plan.taxiPlayerIds.includes(item.playerId), toIR: plan.irPlayerIds.includes(item.playerId) } : item),
            participants: trade.participants.map(participant => participant.memberId === memberId ? { ...participant, dropPlayerIds: plan.dropPlayerIds, rosterMoves: plan.rosterMoves ?? [] } : participant),
        }))
    }, [updateTrades, memberId])
    const clearMyAcceptance = useCallback((tradeId: string) => {
        updateTrades(trades => trades.map(trade => trade.id !== tradeId ? trade : { ...trade,
            participants: trade.participants.map(participant => participant.memberId === memberId ? { ...participant, acceptedAt: null } : participant),
        }), tradeId)
    }, [updateTrades, memberId])
    return { ...feed, seekingOffer, updateRosterPlan, clearMyAcceptance }
}
