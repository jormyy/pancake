import { useTradeViewPage, type TradePage } from '@/hooks/use-trade-view-page'
import { openingHistory, type HistoryFilters } from '@/lib/trade-history'

export function useTradeHistoryFeed(memberId: string, leagueId: string, enabled: boolean, accountId?: string | null,
    filters: HistoryFilters = openingHistory, visit?: { page?: TradePage }) {
    const feed = useTradeViewPage(memberId, leagueId, 'history', enabled, true, accountId, { filters, visit })
    return { ...feed, error: feed.error ?? feed.loadMoreError }
}
