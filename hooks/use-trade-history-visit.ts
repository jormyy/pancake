import { use, useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { TabEntryContext } from '@/contexts/kept-tab'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { openingHistory, type HistoryFilters } from '@/lib/trade-history'
import type { TradePage } from '@/hooks/use-trade-view-page'

type Visit = { key: string; filters: HistoryFilters; offset: number; page?: TradePage }
// A player page unmounts Trades. Keep only the last visit in memory, never the query in a link.
let saved: Visit | undefined
onSessionCachesCleared(() => { saved = undefined })

export function useTradeHistoryVisit(active: boolean, account: string | undefined, league: string, member: string) {
    const state = useLocation().state as { historyEntry?: string; revalue?: boolean } | null
    const navigate = useNavigate()
    // Read only while History shows, so a return to another Trades section has nothing to render again.
    const shownAt = active ? use(TabEntryContext) : ''
    const entry = state?.historyEntry ?? shownAt
    const key = JSON.stringify([sessionGeneration(), account, league, member, entry])
    const visit = useMemo<Visit>(() => saved?.key === key ? saved : { key, filters: openingHistory, offset: 0 }, [key])
    const [edit, setEdit] = useState<{ visit: Visit; filters: HistoryFilters }>()
    const filters = edit?.visit === visit ? edit.filters : visit.filters
    useLayoutEffect(() => {
        if (active) {
            visit.filters = filters
            saved = visit
        } else saved = undefined
    }, [active, visit, filters])
    const change = useCallback((next: HistoryFilters) => {
        visit.offset = 0
        setEdit({ visit, filters: next })
    }, [visit])
    const open = useCallback((tradeId: string, revalue = false) => {
        void navigate({ search: new URLSearchParams({ tab: 'history', tradeId }).toString() }, {
            state: { historyEntry: entry, revalue }, replace: Boolean(state?.historyEntry),
        })
    }, [navigate, entry, state?.historyEntry])
    return { visit, filters, change, open, fromList: active && Boolean(state?.historyEntry), revalue: active && Boolean(state?.revalue) }
}
