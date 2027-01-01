import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView, latestScreenContext, readScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { TradesView } from '@/lib/cache/view-types'
import type { HistoryFilters } from '@/lib/trade-history'
import { canUndoAcceptance } from '@/lib/trade-perspective'
import type { Trade } from '@/lib/trades'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { usePageWindow } from '@/hooks/use-page-window'
import { useScope } from '@/hooks/use-scope'

export type TradePage = { identity: string; base?: TradesView; trades: Trade[]; cursor: TradesView['nextCursor']; hasMore: boolean }

const pageSize = 10
// view_trades caps the requested page before computing its keyset cursor.
const maxOfferRead = 99

function appendTrades(previous: TradePage, next: TradesView) {
    const known = new Set(previous.trades.map(trade => trade.id))
    return { ...previous, trades: [...previous.trades, ...next.trades.filter(trade => !known.has(trade.id))], cursor: next.nextCursor, hasMore: next.hasMore }
}

export function useTradeViewPage(memberId: string, leagueId: string, tab: 'offers' | 'history', enabled: boolean, autoLoad = true, accountId = sessionOwner(),
    options?: { filters?: HistoryFilters; visit?: { page?: TradePage } }) {
    const visit = options?.visit
    const scope = accountId && memberId && leagueId ? screenScope('trades', leagueId, memberId, { tab, limit: pageSize, ...(tab === 'offers' ? { offerDecisions: true } : options?.filters) }, accountId) : null
    const identity = JSON.stringify([sessionGeneration(), accountId, memberId, leagueId, scope?.params?.date, tab, options?.filters])
    const selectedRef = useRef<TradePage>({ identity, trades: [], cursor: null, hasMore: false })
    const [superseded, setSuperseded] = useState<TradesView>()
    const readNext = async (page: TradePage, limit = pageSize) => {
        if (!scope || !page.cursor) throw new Error('Could not load more trades.')
        const next = await readScreenView<TradesView>({ ...scope, params: { ...scope.params, limit, cursor: page.cursor.token } }, { force: true })
        if (tab === 'offers' && JSON.stringify(page.base?.offerCounts) !== JSON.stringify(next.offerCounts)) throw new Error('Offers changed. Please refresh.')
        return appendTrades(page, next)
    }
    const refreshWindow = () => {
        const previous = selectedRef.current
        const size = previous.trades.length
        if (!scope || previous.identity !== identity || size <= pageSize) return
        if (size <= maxOfferRead) return { limit: size }
        // Beyond the RPC cap, keep the last verified window until its replacement is complete.
        // Even with identical totals, an edit in any returned prefix revokes the old decisions.
        const complete = async (head: TradesView, live: () => boolean) => {
            let page: TradePage = { identity, base: head, trades: head.trades, cursor: head.nextCursor, hasMore: head.hasMore }
            while (live() && page.hasMore && page.trades.length < size) {
                if (JSON.stringify(head.offerCounts) !== JSON.stringify(previous.base?.offerCounts)
                    || JSON.stringify(page.trades) !== JSON.stringify(previous.trades.slice(0, page.trades.length))) setSuperseded(previous.base)
                const next = await readNext(page, Math.min(maxOfferRead, size - page.trades.length))
                if (next.hasMore && next.trades.length <= page.trades.length) throw new Error('The list changed. Please retry.')
                page = next
            }
            return { ...head, trades: page.trades, nextCursor: page.cursor, hasMore: page.hasMore }
        }
        return { limit: maxOfferRead, complete }
    }
    const view = useScreenView<TradesView>(scope, enabled, { autoLoad, refreshWindow: tab === 'offers' ? refreshWindow : undefined })
    const unavailable = !enabled || !view.loaded || view.offline || Boolean(view.error)
    const validation = useRef({ identity, data: view.data, refreshing: view.refreshing, pending: unavailable || !view.confirmed })
    if (validation.current.identity !== identity || unavailable) {
        validation.current = { identity, data: view.data, refreshing: view.refreshing, pending: true }
    } else {
        // A check can also end unanswered, as when the page is hidden before it runs.
        if (view.confirmed && !view.refreshing && (validation.current.refreshing || validation.current.data !== view.data)) validation.current.pending = false
        validation.current.data = view.data
        validation.current.refreshing = view.refreshing
    }
    const refreshView = view.refresh
    const [loadingMore, setLoadingMore] = useState(false)
    const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
    const scopeOwner = useScope(identity)
    const pending = useRef(false)
    const first = useMemo<TradePage>(() => ({ identity, base: view.data, trades: view.data?.trades ?? [], cursor: view.data?.nextCursor ?? null, hasMore: view.data?.hasMore ?? false }), [identity, view.data])
    const { selected, setPage, error, rebuilding, retained } = usePageWindow(first, visit?.page, !unavailable && !view.refreshing,
        page => page.trades.length, readNext)
    const isSnapshot = validation.current.pending || retained || (superseded !== undefined && superseded === selected.base)
    useEffect(() => { if (visit && enabled && selected.base) visit.page = selected }, [visit, enabled, selected])
    selectedRef.current = selected
    useEffect(() => { pending.current = false; setLoadingMore(false); setLoadMoreError(null) }, [identity, view.data])
    const refresh = useCallback(async () => { setLoadMoreError(null); return refreshView(true) }, [refreshView])
    const loadMore = useCallback(async () => {
        const previous = selectedRef.current
        if (!scope || !enabled || retained || pending.current || !previous.hasMore || !previous.cursor) return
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
            ticket.commit(() => {
                setPage(appendTrades(previous, next))
                setLoadMoreError(null)
            })
        } catch (cause) {
            if (selectedRef.current !== previous) return
            ticket.commit(() => setLoadMoreError(cause instanceof Error ? cause.message : 'Could not load more trades.'))
        } finally { ticket.commit(() => { pending.current = false; setLoadingMore(false) }) }
    }, [scopeOwner, scope, enabled, tab, refresh, retained, setPage])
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
    }, [scope, memberId, leagueId, setPage])
    return { offerCounts: selected.base?.offerCounts, context: selected.base?.context, cursor: selected.cursor,
        count: selected.base?.historyCount, managers: selected.base?.historyManagers, trades: selected.trades, hasData: Boolean(selected.base), loading: view.loading && !selected.base, refreshing: view.refreshing || (rebuilding && !error), loadingMore, hasMore: selected.hasMore, error: view.error?.message ?? error, isSnapshot, loadMoreError, refresh, loadMore, updateTrades }
}
