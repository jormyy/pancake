import { use, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { TabEntryContext } from '@/contexts/kept-tab'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { openingHistory, type HistoryFilters } from '@/lib/trade-history'
import type { TradePage } from '@/hooks/use-trade-view-page'

type Visit = { key: string; entries: Set<string>; filters: HistoryFilters; offset: number; page?: TradePage }
// A player page unmounts Trades. Keep only the last visit in memory, never the query in a link.
let saved: Visit | undefined
onSessionCachesCleared(() => { saved = undefined })

export function useTradeHistoryVisit(active: boolean, account: string | undefined, league: string, member: string) {
    const location = useLocation()
    const navigate = useNavigate()
    const state = location.state as { historyEntry?: string; revalue?: boolean } | null
    const entry = state?.historyEntry ?? location.key
    // A return to the kept tab continues its visit at a new entry. Read only while History shows, so a return to
    // another Trades section has nothing to render again.
    const shownAt = active ? use(TabEntryContext) : ''
    const owner = JSON.stringify([sessionGeneration(), account, league, member])
    const key = owner + entry
    // The shell drops ?tab=history on return. Only this mounted tab can carry that visit to a new plain entry.
    const suspended = useRef<{ owner: string; visit: Visit } | null>(null)
    const resume = active && account && league && member && !location.search && !location.hash && !state && suspended.current?.owner === owner
        ? suspended.current.visit : undefined
    const visit = useMemo<Visit>(() => resume ?? (saved?.entries.has(key) ? saved : {
        key, entries: new Set([key]), filters: openingHistory, offset: 0,
    }), [key, resume])
    const [edit, setEdit] = useState<{ visit: Visit; filters: HistoryFilters }>()
    const filters = edit?.visit === visit ? edit.filters : visit.filters
    useLayoutEffect(() => {
        suspended.current = null
        if (active) {
            visit.entries.add(owner + shownAt)
            visit.filters = filters
            saved = visit
            return () => { suspended.current = { owner, visit } }
        }
        saved = undefined
    }, [active, visit, filters, owner, shownAt])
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
