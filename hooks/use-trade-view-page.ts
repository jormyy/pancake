import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView, latestScreenContext, readScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { TradesView } from '@/lib/cache/view-types'
import type { HistoryFilters } from '@/lib/trade-history'
import { canUndoAcceptance } from '@/lib/trade-perspective'
import type { Trade } from '@/lib/trades'
import { sessionOwner } from '@/lib/session-cache-registry'
import { useScope } from '@/hooks/use-scope'

export type TradePage = { identity: string; base?: TradesView; trades: Trade[]; cursor: TradesView['nextCursor']; hasMore: boolean }

export function useTradeViewPage(memberId: string, leagueId: string, tab: 'offers' | 'history', enabled: boolean, autoLoad = true, accountId = sessionOwner(),
    options?: { filters?: HistoryFilters; visit?: { page?: TradePage } }) {
    const visit = options?.visit
    const identity = JSON.stringify([accountId, memberId, leagueId, tab, options?.filters])
    const scope = accountId && memberId && leagueId ? screenScope('trades', leagueId, memberId, { tab, limit: 10, ...(tab === 'offers' ? { offerDecisions: true } : options?.filters) }, accountId) : null
    const view = useScreenView<TradesView>(scope, enabled, { autoLoad })
    const unavailable = !enabled || !view.loaded || view.offline || Boolean(view.error)
    const validation = useRef({ identity, data: view.data, refreshing: view.refreshing, pending: unavailable || view.refreshing || (tab === 'offers' && view.loaded) })
    if (validation.current.identity !== identity || unavailable) {
        validation.current = { identity, data: view.data, refreshing: view.refreshing, pending: true }
    } else {
        if (!view.refreshing && (validation.current.refreshing || validation.current.data !== view.data)) validation.current.pending = false
        validation.current.data = view.data
        validation.current.refreshing = view.refreshing
    }
    const isSnapshot = validation.current.pending
    const refreshView = view.refresh
    const [page, setPage] = useState<TradePage | undefined>(visit?.page)
    const [loadingMore, setLoadingMore] = useState(false)
    const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
    const scopeOwner = useScope(identity)
    const pending = useRef(false)
    const selected = useMemo(() => page?.identity === identity && page.base === view.data ? page : { identity, base: view.data, trades: view.data?.trades ?? [], cursor: view.data?.nextCursor ?? null, hasMore: view.data?.hasMore ?? false }, [page, identity, view.data])
    // Restored pages are usable only with the exact first-page snapshot they extended.
    useEffect(() => { if (visit && enabled && selected.base) visit.page = selected }, [visit, enabled, selected])
    const selectedRef = useRef(selected)
    selectedRef.current = selected
    useEffect(() => { pending.current = false; setLoadingMore(false); setLoadMoreError(null) }, [identity, view.data])
    const refresh = useCallback(async () => { setLoadMoreError(null); return refreshView(true) }, [refreshView])
    const loadMore = useCallback(async () => {
        const previous = selectedRef.current
        if (!scope || !enabled || pending.current || !previous.hasMore || !previous.cursor) return
        // Local edits invalidate the page result, but its request still owns the loading flag.
        const ticket = scopeOwner.latest()
        pending.current = true
        setLoadingMore(true)
        try {
            const next = await readScreenView<TradesView>({ ...scope, params: { ...scope.params, cursor: previous.cursor.token } })
            if (selectedRef.current !== previous) return
            if (tab === 'offers' && JSON.stringify(previous.base?.offerCounts) !== JSON.stringify(next.offerCounts)) {
                await refresh()
                return
            }
            const known = new Set(previous.trades.map(trade => trade.id))
            ticket.commit(() => {
                setPage({ ...previous, trades: [...previous.trades, ...next.trades.filter(trade => !known.has(trade.id))], cursor: next.nextCursor, hasMore: next.hasMore })
                setLoadMoreError(null)
            })
        } catch (cause) {
            if (selectedRef.current !== previous) return
            ticket.commit(() => setLoadMoreError(cause instanceof Error ? cause.message : 'Could not load more trades.'))
        } finally { ticket.commit(() => { pending.current = false; setLoadingMore(false) }) }
    }, [scopeOwner, scope, enabled, tab, refresh])
    const updateTrades = useCallback((update: (trades: Trade[]) => Trade[], confirmed?: Trade) => {
        const previous = selectedRef.current
        const undone = confirmed && (previous.trades.find(trade => trade.id === confirmed.id) ?? confirmed)
        if (undone && !canUndoAcceptance(undone, memberId)) return
        const trades = update(previous.trades)
        const base = previous.base
        if (!undone || !base?.context || !scope) {
            setPage({ ...previous, trades })
            return
        }
        // A confirmed Undo restores exactly one reply. Publish the row and shared badge together even if refreshing fails.
        const cached = cachedScreenView<TradesView>(scope)
        if (cached?.value !== base) return
        const counts = base.offerCounts
        const before = counts?.incoming ?? base.pendingIncomingCount ?? base.context.pendingIncomingCount ?? 0
        const incoming = before + 1
        // The cursor or alert read can have published a newer count than page one. Never add a reply to a changed total.
        const latest = latestScreenContext(scope.accountId, leagueId)
        const context = latest?.memberId === memberId && latest.pendingIncomingCount === before ? latest : base.context
        const expiries = context.pendingIncomingExpiries ?? []
        const restored: TradesView = { ...base, trades: update(base.trades), pendingIncomingCount: incoming,
            offerCounts: counts && { ...counts, incoming, waiting: counts.waiting - 1 },
            context: { ...base.context, tradeCountAt: context.tradeCountAt, pendingIncomingCount: incoming,
                pendingIncomingExpiries: undone.expiresAt ? [...expiries, undone.expiresAt] : expiries } }
        saveScreenView(scope, restored, cached.version)
        setPage({ ...previous, base: restored, trades })
    }, [scope, memberId, leagueId])
    return { offerCounts: view.data?.offerCounts, context: view.data?.context, cursor: selected.cursor,
        count: view.data?.historyCount, managers: view.data?.historyManagers, trades: selected.trades, hasData: view.loaded, loading: view.loading, refreshing: view.refreshing, loadingMore, hasMore: selected.hasMore, error: view.error?.message ?? null, isSnapshot, loadMoreError, refresh, loadMore, updateTrades }
}
