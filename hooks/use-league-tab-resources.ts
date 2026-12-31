import type { LeagueScheduleView } from '@/lib/cache/view-types'
import type { Draft } from '@/lib/draft'
import { use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readsAllowed } from '@/lib/lifecycle'
import { useIsFocused } from '@/lib/navigation'
import { useScreenView } from '@/hooks/use-screen-view'
import { invalidateScreenViews, readScreenView, subscribeScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { TabEntryContext } from '@/contexts/kept-tab'
import { usePageWindow } from '@/hooks/use-page-window'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { mergeAnnouncementActivity, type LeagueAnnouncement } from '@/lib/league-announcements'
import { useTradeActivityAverages } from '@/hooks/use-trade-activity-averages'
import type { StandingRow } from '@/lib/scoring'
import type { WaiverPriorityRow } from '@/lib/waivers'
import type { TransactionRow } from '@/lib/transactions'
import type { LeaguePickItem } from '@/lib/rookieDraft'
import type { MockDraftRoom } from '@/lib/mockDraftRooms'
import type { LeagueTab } from '@/lib/league/tabs'
import type { CompletedTradeHistory, ManagerTradeCount, SeasonHistory, TradeSeason } from '@/lib/league-history'

const ACTIVITY_PAGE = 20
const REFRESH_LIMIT = 100

type LeagueView = Partial<LeagueScheduleView> & { activeDraft?: Draft | null; seasons?: SeasonHistory[]; trades?: CompletedTradeHistory[]; tradeCounts?: ManagerTradeCount[]; tradeSeasons?: TradeSeason[]; standings?: StandingRow[]; rows?: TransactionRow[]; announcements?: LeagueAnnouncement[]; waiverOrder?: WaiverPriorityRow[]; picks?: LeaguePickItem[]; rooms?: MockDraftRoom[]; hasMore?: boolean; offset?: number }

type ActivityPage = { identity: string; base?: LeagueView; rows: TransactionRow[]; offset: number; hasMore: boolean }

// A player profile temporarily unmounts League. Only the originating history entry can resume these pages.
let visit: { entry: string; page: ActivityPage } | undefined
onSessionCachesCleared(() => { visit = undefined })

function appendActivity(previous: ActivityPage, next: LeagueView): ActivityPage {
    const known = new Set(previous.rows.map(row => row.id))
    return { ...previous, rows: [...previous.rows, ...(next.rows ?? []).filter(row => !known.has(row.id))], offset: next.offset ?? previous.offset, hasMore: next.hasMore ?? false }
}

export function useLeagueTabResources(leagueId: string | undefined, memberId: string | undefined, activeTab: LeagueTab, authorized = true) {
    const owner = sessionOwner()
    const focused = useIsFocused()
    const tab = activeTab === 'bracket' ? 'results' : activeTab === 'picks' ? 'draftBoard' : activeTab === 'draft' ? 'mockRooms' : activeTab
    const scope = owner && leagueId && memberId ? screenScope(tab === 'schedule' ? 'league-schedule' : 'league', leagueId, memberId, tab === 'schedule' ? {} : { tab, limit: ACTIVITY_PAGE }, owner) : null
    const view = useScreenView<LeagueView>(scope, authorized && focused, { savedDay: activeTab === 'results' })
    const refreshView = view.refresh
    const entry = tab === 'history' ? use(TabEntryContext) : undefined
    const identity = JSON.stringify([sessionGeneration(), owner, leagueId, memberId, tab, scope?.params?.date])
    const first = useMemo<ActivityPage>(() => ({ identity, base: view.data, rows: view.data?.rows ?? [], offset: view.data?.offset ?? 0, hasMore: view.data?.hasMore ?? false }), [identity, view.data])
    // A pull from the top deliberately restarts from the capped response. Automatic checks only read
    // the first 20 and must refill through the displayed offset before replacing a deep list.
    const depth = (page: ActivityPage) => first.offset === REFRESH_LIMIT ? Math.min(REFRESH_LIMIT, page.offset) : page.offset
    const { selected, setPage, retained, rebuilding, error } = usePageWindow(first, authorized && visit?.entry === entry ? visit?.page : undefined,
        authorized && focused && !view.offline && !view.refreshing && !view.error, depth, async page => {
            if (!scope) throw new Error('Could not load more activity.')
            return appendActivity(page, await readScreenView<LeagueView>({ ...scope, params: { ...scope.params, offset: page.offset } }, { force: true }))
        })
    useLayoutEffect(() => {
        if (entry !== undefined && authorized && selected.base) visit = { entry, page: selected }
    }, [entry, authorized, selected])
    const snapshot = useRef(selected)
    snapshot.current = selected
    const [activityLoadingMore, setActivityLoadingMore] = useState(false)
    const [queued, setQueued] = useState<string>()
    const [activityLoadMoreError, setActivityLoadMoreError] = useState<string | null>(null)
    const pending = useRef<(() => void) | null>(null)
    const releasePage = useCallback(() => {
        pending.current?.()
        pending.current = null
    }, [])
    useEffect(() => {
        setActivityLoadingMore(false)
        setActivityLoadMoreError(null)
        return releasePage
    }, [view.data, leagueId, memberId, owner, tab, releasePage])
    const scopeRef = useRef(scope)
    scopeRef.current = scope
    const refreshTab = useCallback(async (_tab: LeagueTab) => {
        // Superseding a page also revokes its finally block, even if the refresh fails without replacing the rows.
        releasePage()
        setActivityLoadingMore(false)
        const params = scopeRef.current?.params
        const limit = Math.min(REFRESH_LIMIT, Math.max(ACTIVITY_PAGE, Math.ceil(snapshot.current.offset / ACTIVITY_PAGE) * ACTIVITY_PAGE))
        await refreshView(true, true, params?.tab === 'history' ? { ...params, limit } : undefined)
    }, [refreshView, releasePage])
    const ensureTab = useCallback((_tab: LeagueTab) => { void refreshView() }, [refreshView])
    const invalidateTab = useCallback((_tab: LeagueTab) => { if (leagueId) invalidateScreenViews(leagueId) }, [leagueId])
    const refreshMockRooms = useCallback(() => refreshTab('mockRooms'), [refreshTab])
    const loadMoreActivity = useCallback(async () => {
        if (!scope || !authorized || !focused || !readsAllowed() || !selected.hasMore || pending.current || tab !== 'history') return
        // While a new cursor is being checked the visible button still owns one request, not a read at the old offset.
        if (view.refreshing || retained) {
            setQueued(identity)
            return
        }
        const previous = snapshot.current
        const pageScope = { ...scope, params: { ...scope.params, offset: previous.offset } }
        // The last subscriber owns the cache's in-flight read. Release it on refresh so a retry at this offset
        // starts a new read rather than joining the superseded one, even when the refresh fails.
        const release = subscribeScreenView(pageScope, () => {})
        pending.current = release
        setActivityLoadingMore(true)
        try {
            const next = await readScreenView<LeagueView>(pageScope, { force: true })
            if (pending.current !== release || snapshot.current !== previous) return
            setPage(appendActivity(previous, next))
            setActivityLoadMoreError(null)
        } catch (cause) {
            if (pending.current === release) setActivityLoadMoreError(cause instanceof Error ? cause.message : 'Could not load more activity.')
        } finally {
            if (pending.current === release) {
                releasePage()
                setActivityLoadingMore(false)
            }
        }
    }, [scope, authorized, focused, selected.hasMore, tab, view.refreshing, releasePage, retained, setPage, identity])
    useEffect(() => {
        if (!queued) return
        if (queued === identity && authorized && focused && !view.offline && !view.error && !error) {
            if (view.refreshing || retained) return
            void loadMoreActivity()
        }
        setQueued(undefined)
    }, [queued, identity, authorized, focused, view.offline, view.error, error, view.refreshing, retained, loadMoreActivity])
    const merged = useMemo(() => mergeAnnouncementActivity(selected.rows, selected.base?.announcements ?? [], selected.hasMore), [selected])
    const transactions = useTradeActivityAverages(leagueId, merged)
    return { settings: tab === 'settings' ? view.data : undefined, schedule: view.data?.schedule ?? [], seasons: view.data?.seasons ?? [], trades: view.data?.trades, tradeCounts: view.data?.tradeCounts, tradeSeasons: view.data?.tradeSeasons, activeDraft: view.data?.activeDraft ?? null, activeDraftLoaded: view.loaded, activeDraftError: view.error?.message ?? null, activityHasMore: selected.hasMore, activityLoadMoreError, activityLoadingMore: activityLoadingMore || queued === identity, currentLeaguePicks: view.data?.picks ?? [], ensureTab, invalidateTab, isTabLoading: view.loading && !selected.base, isTabLoaded: Boolean(selected.base), isTabRefreshing: view.refreshing || (rebuilding && !error), isOnline: !view.offline, loadMoreActivity, mockRooms: view.data?.rooms ?? [], refreshTab, refreshMockRooms, standings: view.data?.standings ?? [], tabError: view.error?.message ?? error ?? undefined, transactions, waiverOrder: view.data?.waiverOrder ?? [] }
}
