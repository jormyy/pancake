import { readScreenSection, saveScreenSection } from '@/lib/screen-section'
import { useRosterLegality } from '@/hooks/use-roster-legality'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { ScreenStatusScrollView as ScrollView, ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { BeforeTradePlayer, ReturningAcceptance, useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { TabEntryContext } from '@/contexts/kept-tab'
import { VirtualList } from '@/components/ui/VirtualList'
import { useLocalSearchParams, useRouter , useIsFocused } from '@/lib/navigation'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { NoLeagueState } from '@/components/NoLeagueState'
import { useTradeWindow } from '@/hooks/use-trade-window'
import { type Trade } from '@/lib/trades'
import { isSending } from '@/lib/sending'
import { spacing } from '@/constants/tokens'
import styles from './trades.module.css'
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl'
import { ErrorBanner, Page, PageHeader, usePageMetrics } from '@/components/ui'
import { ChangedOffer } from '@/components/trades/ChangedOffer'
import { TradeDetailsPanel } from '@/components/trades/TradeDetailsPanel'
import { TradeBlockNotes } from '@/components/trades/TradeBlockNotes'
import { tradeCardModel } from '@/components/trades/TradeCard'
import { TradeNeedsCard } from '@/components/trades/TradeNeedsCard'
import { normalizeTradeTab, TRADE_TABS, type TradeTabKey } from '@/lib/trade-ui-model'
import {
    TradeBlockListingRow,
    TradeBlockPickRow,
    TradeBlockPlayerRow,
    TradeEmptyRow,
    TradeCardFrame,
    TradeOfferRow,
    TradeSectionRow,
} from '@/components/trades/TradeListRow'



import { useTradesFeed } from '@/hooks/use-trades-feed'
import { TradeHistory } from '@/components/trades/TradeHistory'
import { useTradeHistoryVisit } from '@/hooks/use-trade-history-visit'
import { useScope } from '@/hooks/use-scope'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import type { ViewContext } from '@/lib/cache/screen-cache'
import { useTradeHistoryFeed } from '@/hooks/use-trade-history-feed'
import { useOfferClock } from '@/hooks/use-offer-clock'
import { offerSection, replyLabel } from '@/lib/trade-offers'
import { usePendingTradeCount } from '@/hooks/use-pending-trade-count'
import { useTradeBlock } from '@/hooks/use-trade-block'
import { useTradeActions } from '@/hooks/use-trade-actions'
import { useRosterHoldReady } from '@/hooks/use-roster-hold-ready'
import { rosterLimits } from '@/lib/roster-capacity'
import TradeAnalyzer from '@/components/trades/TradeAnalyzer'

import { useAuth } from '@/hooks/use-auth'
import {
    buildTradeScreenModel,
    tradeCardEdges,
    tradeListKey,
    tradeScreenResource,
    type TradeListItem,
} from '@/lib/trades-screen-model'



/** The detail scroller's content box, an inline style that ScreenStatusScrollView reads to keep room for the status notice. */
const TRADE_DETAILS = { padding: spacing.lg, paddingBottom: spacing['2xl'] }

function blockColumns(usableWidth: number) {
    if (usableWidth >= 1080) return 3
    if (usableWidth >= 700) return 2
    return 1
}

function CardGap() {
    return <div className={styles.cardGap} />
}

function TradesScreen() {
    const statusScroll = useScreenStatusScroll()
    const { push, setParams, back } = useRouter()
    const params = useLocalSearchParams<{ tab?: string | string[]; tradeId?: string | string[]; league?: string | string[] }>()
    const { user } = useAuth()
    const { current, currentLeague, memberships, loading: leagueLoading, online } = useLeagueContext()
    const focused = useIsFocused()
    const myMemberId = current?.id ?? ''
    const leagueId = currentLeague?.id ?? ''
    const myTeamName = current?.team_name ?? ''
    const { tradingClosed } = useTradeWindow(currentLeague, focused && online ? myMemberId : undefined)
    const { padX, usableWidth } = usePageMetrics()
    const tab = normalizeTradeTab(params.tab ?? readScreenSection(user?.id, myMemberId, 'trades'))
    const { visit, filters, change, open, fromList, revalue } = useTradeHistoryVisit(tab === 'history', user?.id, leagueId, myMemberId)
    const openTradeId = Array.isArray(params.tradeId) ? params.tradeId[0] : params.tradeId
    const entry = useContext(TabEntryContext)
    const listKey = JSON.stringify([user?.id, leagueId, myMemberId, tab, openTradeId])
    const { view, remember, track, restore, restoreList, extraSpace } = useTradePlayerReturn(JSON.stringify([listKey, entry]), listKey)
    const offersVisit = useMemo(() => ({ page: view?.page }), [view])
    const setOpenTradeId = useCallback((tradeId: string | null) => setParams({ tradeId: tradeId ?? undefined }), [setParams])
    const closeTrade = useCallback(() => fromList ? back() : setOpenTradeId(null), [back, fromList, setOpenTradeId])
    const [analyzerTrade, setAnalyzerTrade] = useState<{
        trade: Trade
        userId: string | undefined
        memberId: string
        leagueId: string
    } | null>()
    const returnTarget = useRef<string | null>(null)
    const openAnalyzer = useCallback((trade: Trade) => {
        if (tab === 'history' && (!openTradeId || fromList)) return open(trade.id, true)
        if (tab === 'offers' && !openTradeId) returnTarget.current = `trade-analyze-${trade.id}`
        setAnalyzerTrade({ trade, userId: user?.id, memberId: myMemberId, leagueId })
    }, [leagueId, myMemberId, user?.id, tab, openTradeId, fromList, open])
    useEffect(() => { returnTarget.current = null }, [leagueId, myMemberId, user?.id])
    useEffect(() => {
        const next = normalizeTradeTab(params.tab ?? readScreenSection(user?.id, myMemberId, 'trades'))
        saveScreenSection(user?.id, myMemberId, 'trades', next)
        if (params.tab && params.tab !== next) setParams({ tab: next })
    }, [params.tab, setParams, user?.id, myMemberId, leagueId])
    useEffect(() => {
        // Removing the detail id changes setParams, but stays in this section and must not close Revalue.
        setAnalyzerTrade(current => current === undefined ? undefined : null)
    }, [tab, user?.id, myMemberId, leagueId])
    const localAnalyzerTrade = analyzerTrade?.userId === user?.id &&
        analyzerTrade?.memberId === myMemberId && analyzerTrade?.leagueId === leagueId
        ? analyzerTrade.trade : null
    const {
        trades,
        offerCounts,
        context: offerContext,
        cursor: offersCursor,
        seekingOffer,
        hasData: offersHaveData,
        loading,
        refreshing: offersRefreshing,
        loadingMore: offersLoadingMore,
        hasMore: offersHaveMore,
        error: tradesError,
        isSnapshot: tradesSnapshot,
        loadMoreError: offersLoadMoreError,
        refresh: load,
        loadMore: loadMoreOffers,
        updateRosterPlan,
        clearMyAcceptance,
    } = useTradesFeed(myMemberId, leagueId, online && tab === 'offers' && focused, { autoLoad: true, accountId: user?.id ?? null, visit: offersVisit })
    const {
        trades: historyTrades,
        managers,
        count,
        loadingMore: historyLoadingMore,
        hasData: historyHasData,
        loading: historyLoading,
        hasMore: historyHasMore,
        error: historyError,
        refresh: refreshHistoryFeed,
        loadMore: loadMoreHistory,
    } = useTradeHistoryFeed(myMemberId, leagueId, tab === 'history', user?.id ?? null, filters, visit)
    const viewingOffers = tab === 'offers' && focused
    const now = useOfferClock(viewingOffers ? [offerCounts?.validUntil ?? null, ...trades.map(trade =>
        trade.status === 'pending' ? trade.expiresAt : trade.vetoWindowExpiresAt)] : [])
    const expiry = offerCounts?.validUntil ? Date.parse(offerCounts.validUntil) : Infinity
    const expired = expiry <= now
    const snapshotAt = offerContext?.tradeCountAt
    useEffect(() => {
        if (!viewingOffers || !online || !expired || tradesError) return
        // The HTTP clock is only accurate to a second. A response just before the cutoff can still include this deadline.
        const remaining = snapshotAt ? expiry - Date.parse(snapshotAt) : Infinity
        if (remaining > 0 && remaining <= 2000) {
            const timer = setTimeout(() => { void load() }, remaining)
            return () => clearTimeout(timer)
        }
        void load()
    }, [viewingOffers, online, expired, expiry, snapshotAt, tradesError, load])
    function vetoRules(context?: ViewContext) {
        const role = context ? context.member?.role : current?.role
        const isCommissioner = role === 'commissioner' || role === 'co_commissioner'
        const owned = !context || (context.memberId === myMemberId && context.leagueId === leagueId)
        if (!owned || (!isCommissioner && role !== 'manager')) return { isCommissioner: false }
        return { role, isCommissioner, tradeVetoMode: context ? context.league?.trade_veto_mode : currentLeague?.trade_veto_mode } as const
    }
    const listRules = vetoRules(offerContext)
    const { tradeVetoMode, isCommissioner: commissioner } = listRules
    const decisionsDisabled = !online || (tab === 'offers' ? tradesSnapshot || Boolean(tradesError) || expired : Boolean(historyError))
    const visitScope = useScope(user?.id, leagueId, myMemberId, tab, openTradeId)
    const confirmed = useCallback(() => {
        if (!visitScope.ticket().live()) return
        if (openTradeId) setOpenTradeId(null)
        return load()
    }, [visitScope, load, openTradeId, setOpenTradeId])
    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const rosterLegality = useRosterLegality({ memberId: myMemberId, leagueId, limits, allowIR: currentLeague?.status !== 'offseason', onChanged: load })
    const holdReady = useRosterHoldReady(myMemberId)
    const {
        items: blockItems,
        seasonId: blockSeasonId,
        hasData: blockHasData,
        displayReady: blockDisplayReady,
        roster: blockRoster,
        avgMap: blockAvgMap,
        avgStatsMap: blockAvgStatsMap,
        loading: blockLoading,
        error: blockError,
        actionError: blockActionError,
        busyId: blockBusyId,
        pending: blockPending,
        refresh: loadBlock,
        addPlayer: handleListPlayer,
        addPick: handleListPick,
        removeItem: handleRemoveBlockItem,
        setNote: handleSaveBlockNote,
        picks: blockPicks,
    } = useTradeBlock(myMemberId, leagueId, true, { visible: focused && tab === 'block', allowInactive: currentLeague?.allow_inactive_trades ?? false, accountId: user?.id ?? null })
    const listedPlayerIds = useMemo(() => new Set(blockItems.flatMap((block) =>
        block.memberId === myMemberId && block.asset.kind === 'player' ? [block.asset.playerId] : [],
    )), [blockItems, myMemberId])
    const listedPickIds = useMemo(() => new Set(blockItems.flatMap((block) =>
        block.memberId === myMemberId && block.asset.kind === 'pick' ? [block.asset.pickId] : [],
    )), [blockItems, myMemberId])
    const picks = blockPicks
    const picksLoading = blockLoading
    const picksError = blockError
    const refreshPicks = loadBlock

    const picksList = useMemo(() => picks ?? [], [picks])
    const screenModel = useMemo(() => buildTradeScreenModel({
        tab,
        trades,
        historyTrades,
        blockItems,
        memberId: myMemberId,
        picks: picksList,
        rules: { tradeVetoMode, isCommissioner: commissioner, now },
        waitingCount: expired ? undefined : offerCounts?.waiting,
        tradesSettled: tab === 'history' ? historyHasData : offersHaveData,
        tradesLoading: tab === 'history' ? historyLoading : loading,
        tradesError: Boolean(tab === 'history' ? historyError : tradesError),
        blockLoading,
        blockSettled: blockHasData,
        blockError: Boolean(blockError),
        blockRoster,
        leagueBlockItems: blockItems,
    }), [commissioner, tradeVetoMode, now, expired, offerCounts, offersHaveData, historyHasData, blockHasData, blockError, blockItems, blockLoading, blockRoster, historyError, historyLoading, historyTrades, loading, myMemberId, picksList, tab, trades, tradesError])
    const { listData } = screenModel
    const pendingInboxCount = usePendingTradeCount()
    const gridColumns = tab === 'block' ? blockColumns(usableWidth) : 1
    const listTrades = useMemo(
        () => listData.flatMap((item) => (item._type === 'trade' ? [item.trade] : [])),
        [listData],
    )
    const pendingLeague = Array.isArray(params.league) ? params.league[0] : params.league
    const listed = openTradeId ? listTrades.find(trade => trade.id === openTradeId) : null
    // An edit issues a new id. Only explicit lineage in the authorized feed can redirect an open offer.
    const replacement = tab === 'offers' && openTradeId && !listed && (!pendingLeague || pendingLeague === leagueId)
        ? listTrades.find(trade => trade.editedFromTradeId === openTradeId) : undefined
    // The person who edited an offer already knows that it changed.
    const ownReplacement = replacement?.proposerMemberId === myMemberId ? replacement.id : null
    useEffect(() => { if (ownReplacement) setOpenTradeId(ownReplacement) }, [ownReplacement, setOpenTradeId])
    // A notification can point beyond the cursor or outside the selected statuses. The detail view checks membership and RLS.
    const link = tab === 'history' && openTradeId && !listed && historyHasData && (!pendingLeague || pendingLeague === leagueId)
    const detail = useScreenView<{ trade: Trade | null }>(link && user && leagueId && myMemberId
        ? screenScope('trade-details', leagueId, myMemberId, { tradeId: openTradeId, cardOnly: true }, user.id) : null, Boolean(link))
    const linked = detail.data?.trade
    const outsidePage = Boolean(viewingOffers && openTradeId && !listed && !replacement && offersHaveMore && offerCounts && (!pendingLeague || pendingLeague === leagueId))
    const alertOffer = useScreenView<{ trades: Trade[]; context: ViewContext }>(outsidePage && user && leagueId && myMemberId
        ? screenScope('trades', leagueId, myMemberId, { tab: 'offers', offerDecisions: true, offerId: openTradeId, limit: 1 }, user.id) : null, outsidePage)
    const target = alertOffer.data?.trades.find(trade => trade.id === openTradeId)
    const fromOffer = Boolean(target && !listed)
    const rules = fromOffer ? vetoRules(alertOffer.data?.context) : listRules
    const foundTrade = listed ?? (target && offerSection(target, myMemberId, { ...rules, now })
        ? target : linked && linked.status !== 'pending' ? linked : null)
    // A History refresh can drop the open trade before its own read returns. Keep it up so an action in progress still reports.
    const [lastOpen, setLastOpen] = useState<{ key: string; trade: Trade } | null>(null)
    if (foundTrade && (lastOpen?.trade !== foundTrade || lastOpen.key !== listKey)) setLastOpen({ key: listKey, trade: foundTrade })
    const openTrade = foundTrade ?? (link && !detail.data && lastOpen?.key === listKey ? lastOpen.trade : null)
    const tradeActions = useTradeActions({
        onRosterError: rosterLegality.report,
        memberId: myMemberId,
        leagueId,
        onAction: confirmed,
        onEarlierEnd: load,
        onRosterPlanSaved: updateRosterPlan,
        onAcceptanceUndone: clearMyAcceptance,
        enabled: !decisionsDisabled,
        accountId: user?.id,
        tradeVetoMode: rules.tradeVetoMode,
        vetoRole: viewingOffers && user && (!openTradeId || openTrade) && !alertOffer.error && !alertOffer.refreshing ? rules.role : undefined,
        vetoFromOffer: fromOffer,
    })
    const ownedAnalyzerTrade = revalue ? openTrade : analyzerTrade === undefined && view?.analyzerId
        ? trades.find(trade => trade.id === view.analyzerId) : localAnalyzerTrade
    const openTradeDetails = useCallback((trade: Trade) => {
        if (tab === 'history') return open(trade.id)
        returnTarget.current = `trade-details-${trade.id}`
        setOpenTradeId(trade.id)
    }, [open, setOpenTradeId, tab])
    useLayoutEffect(() => {
        if (!returnTarget.current || openTradeId || ownedAnalyzerTrade || !viewingOffers) return
        const target = document.getElementById(returnTarget.current) ?? document.getElementById('trade-section-offers')
        target?.focus()
        returnTarget.current = null
    }, [openTradeId, ownedAnalyzerTrade, viewingOffers])
    const cardEdges = useMemo(() => tradeCardEdges(listData), [listData])
    const renderRow = useCallback((item: TradeListItem) => {
        switch (item._type) {
            case 'header':
                return <TradeSectionRow item={item} standalone={gridColumns > 1} />
            case 'empty':
                return <TradeEmptyRow item={item} />
            case 'blockItem':
                return <TradeBlockListingRow item={item} myMemberId={myMemberId}
                    blockBusyId={blockBusyId} disabled={blockPending(item.item)} tile={gridColumns > 1} onRemove={handleRemoveBlockItem} onSaveNote={handleSaveBlockNote} />
            case 'blockPlayer': {
                const playerId = item.player.players.id
                return <TradeBlockPlayerRow item={item} listed={listedPlayerIds.has(playerId)}
                    busy={blockBusyId === playerId || blockPending(playerId)} blockAvgMap={blockAvgMap} tile={gridColumns > 1}
                    blockAvgStatsMap={blockAvgStatsMap} onList={handleListPlayer} />
            }
            case 'blockPick':
                return <TradeBlockPickRow item={item} listed={listedPickIds.has(item.pick.pickId)}
                    busy={blockBusyId === item.pick.pickId || blockPending(item.pick.pickId)} tile={gridColumns > 1} myTeamName={myTeamName}
                    onList={handleListPick} />
            case 'trade':
                return <TradeOfferRow item={item} myMemberId={myMemberId} tab={tab}
                    managerMatch={tab === 'history' && managers ? item.trade.participants.flatMap(party => managers[party.memberId]
                        ? [`${party.teamName} · ${managers[party.memberId]}`] : []).join(' · ') : undefined}
                    tradeVetoMode={tradeVetoMode}
                    isCommissioner={commissioner} acting={isSending(tradeActions.busyTradeId, item.trade.id)} decisionsDisabled={decisionsDisabled}
                    onAccept={confirmed} onReject={tradeActions.reject}
                    onVeto={tradeActions.veto} onWithdraw={tradeActions.withdraw}
                    onUndoAcceptance={tradeActions.undoAcceptance}
                    holdReady={holdReady}
                    onAnalyze={openAnalyzer}
                    embedded={gridColumns === 1}
                    onOpen={openTradeDetails} />
        }
    }, [blockAvgMap, blockAvgStatsMap, blockBusyId, blockPending, decisionsDisabled, tradeVetoMode, gridColumns, handleListPick, handleListPlayer,
        handleRemoveBlockItem, handleSaveBlockNote, commissioner, confirmed, listedPickIds, listedPlayerIds, myMemberId, myTeamName,
        managers, openAnalyzer, openTradeDetails, tab, tradeActions.busyTradeId, tradeActions.reject,
        holdReady, tradeActions.undoAcceptance, tradeActions.veto, tradeActions.withdraw])
    const renderItem = useCallback(({ item, index }: { item: TradeListItem; index: number }) => {
        const row = renderRow(item)
        if (gridColumns > 1) return row
        return <TradeCardFrame id={tab === 'offers' && item._type === 'trade' ? `player-return-${item.trade.id}` : undefined} first={cardEdges.first[index] ?? false} last={cardEdges.last[index] ?? false}>{row}</TradeCardFrame>
    }, [cardEdges, gridColumns, renderRow, tab])

    const activeTabLoading = tab === 'block' ? !blockDisplayReady || (picksLoading && picks === null)
        : tab === 'history' ? historyLoading && !historyHasData
            : (loading && !offersHaveData) || (seekingOffer && !offersLoadMoreError) || alertOffer.loading
    const tabOptions: SegmentOption<TradeTabKey>[] = TRADE_TABS.map(option =>
        option.value === 'offers' && pendingInboxCount > 0 ? { ...option, badge: pendingInboxCount, 'aria-label': replyLabel(option.label, pendingInboxCount) } : option)
    const activeResource = tradeScreenResource(tab)
    const activeError = activeResource === 'block' ? blockError || picksError
            : activeResource === 'history' ? detail.error?.message ?? historyError
                : tradesError ?? alertOffer.error?.message
    // A notification link can name another league; useWebPushNotifications switches to it first.
    useLayoutEffect(() => {
        const listReady = tab === 'history' ? historyHasData : tab === 'offers' && offersHaveData
        if (!listReady || !openTradeId || replacement || activeTabLoading || activeError || openTrade) return
        if (pendingLeague && pendingLeague !== leagueId) return
        // A finished trade is in History, so an offers link falls through to it before giving up.
        if (tab === 'offers') {
            if (tradesSnapshot || seekingOffer || (outsidePage && !alertOffer.loaded)) return
            setParams({ tab: 'history' })
        } else if (detail.loaded) closeTrade()
    }, [activeError, activeTabLoading, alertOffer.loaded, outsidePage, seekingOffer, tradesSnapshot, closeTrade, detail.loaded, historyHasData, leagueId, offersHaveData, openTrade, openTradeId, pendingLeague, replacement, setParams, tab])
    const activeActionError = activeResource === 'block' ? blockActionError
        : activeResource === 'trades' ? offersLoadMoreError
            : null
    const resourceLabel = activeResource === 'block' ? 'trade block' : activeResource === 'history' ? 'trade history' : 'trades'
    const hasSavedData = activeResource === 'block' ? blockItems.length > 0 || blockRoster.length > 0 || picksList.length > 0
            : activeResource === 'history' ? historyHasData : offersHaveData
    const isSnapshot = !online || Boolean(activeError) || (activeResource === 'block' ? blockLoading : activeResource === 'history' ? historyLoading : tradesSnapshot)
    const retryActiveResource = activeResource === 'block' ? () => Promise.all([loadBlock(), refreshPicks()])
            : activeResource === 'history' ? detail.error ? () => detail.refresh(true) : refreshHistoryFeed
                : alertOffer.error && !tradesError ? () => alertOffer.refresh(true) : load

    const changeTab = (next: TradeTabKey) => {
        saveScreenSection(user?.id, myMemberId, 'trades', next)
        setAnalyzerTrade(null)
        setParams({ tab: next, tradeId: undefined })
    }
    const proposeTrade = () => push('/(modals)/propose-trade')
    const tradeTabs = (
        <SegmentedControl<TradeTabKey> variant="tabs" equalWidth options={tabOptions} value={tab} onChange={changeTab}
            idBase="trade-section" aria-label="Trade sections" />
    )
    const initialOffers = tab === 'offers' && !offersHaveData && online && !activeError
    const needsCard = tab === 'offers' && (offersHaveData || initialOffers) ? (
        <TradeNeedsCard
            counts={expired ? undefined : offerCounts}
            memberVote={tradeVetoMode === 'member_vote' && !commissioner}
            saved={isSnapshot}
            checking={online && !activeError && (!offersHaveData || tradesSnapshot || offersRefreshing || expired)}
            proposeDisabled={!offersHaveData || !online || tradingClosed}
            proposeLabel={!online ? 'Offline' : tradingClosed ? 'Locked' : 'Propose trade'}
            onPropose={proposeTrade}
        />
    ) : null
    const needsHeader = needsCard ? <div className={styles.needsHeader}>{needsCard}</div> : null

    if (memberships.length === 0 && leagueLoading) {
        return <Page title="Trades"><PageHeader tabs={tradeTabs} /></Page>
    }
    if (memberships.length === 0) return <NoLeagueState />

    const tradeContext = openTrade ? {
        trade: openTrade,
        myMemberId,
        tab,
        holdReady,
        tradeVetoMode: rules.tradeVetoMode,
        isCommissioner: rules.isCommissioner,
    } : null
    const detailActions = openTrade ? {
        acting: isSending(tradeActions.busyTradeId, openTrade.id) || decisionsDisabled || !!alertOffer.error || alertOffer.refreshing,
        onAccept: () => tradeActions.accept(openTrade),
        onRosterPlan: (plan: import('@/lib/trades').TradeRosterPlan) => tradeActions.setRosterPlan(openTrade, plan),
        onTaxiDestination: (playerId: string, value: boolean) => tradeActions.setTaxiDestination(openTrade, playerId, value),
        onReject: () => tradeActions.reject(openTrade.id),
        onVeto: () => tradeActions.veto(openTrade.id),
        onWithdraw: () => tradeActions.withdraw(openTrade.id),
        onUndoAcceptance: () => tradeActions.undoAcceptance(openTrade),
    } : null
    const restoredPadding = tab === 'offers' ? Math.max(spacing.none, extraSpace - statusScroll.paddingBottom) : spacing.none
    const list = (
        <VirtualList ref={restoreList} sizesKey={listKey} onScroll={event => { statusScroll.onScroll(event); track(event, statusScroll.paddingBottom) }} data={listData} keyExtractor={tradeListKey}
            key={`${tab}:${gridColumns}`}
            numColumns={gridColumns}
            contentClassName={tab === 'offers' ? styles.offers : undefined}
            ListHeaderComponent={needsHeader ?? undefined}
            fullSpan={item => item._type === 'header' || item._type === 'empty'}
            ItemSeparatorComponent={gridColumns > 1 ? CardGap : undefined}
            renderItem={renderItem}
            contentContainerStyle={statusScroll.contentStyle({ paddingInline: padX, paddingTop: spacing.md, paddingBottom: spacing['2xl'] + restoredPadding })}
            endReachedKey={tab === 'offers' && offersCursor ? `${snapshotAt}:${offersCursor.token}` : undefined}
            onEndReached={tab === 'offers' && online && !tradesError && !offersLoadMoreError && offersHaveMore && !offersLoadingMore ? loadMoreOffers : undefined}
            onEndReachedThreshold={0.4} />
    )

    const resourceStatus = <ScreenStatusOverlay>
        {tab === 'offers' && !online ? <span className={styles.freshness}>
            {offersHaveData ? 'Offline. Showing saved trades.' : 'Offline. No saved trades. Reconnect to load.'}
        </span> : activeError ? <ErrorBanner message={hasSavedData
            ? `${resourceLabel[0].toUpperCase() + resourceLabel.slice(1)} refresh failed. Showing a saved snapshot.${online ? ' Tap to retry.' : ' Reconnect to update.'}`
            : `${online ? 'Could not load' : 'Offline. No saved'} ${resourceLabel}.${online ? ' Tap to retry.' : ' Reconnect to load.'}`}
            onRetry={() => { if (online) void retryActiveResource() }} />
            : hasSavedData && isSnapshot && !online ? <span className={styles.freshness} aria-live="polite">
                {tab === 'history' ? 'Offline. Saved trade history may be incomplete. Reconnect to update.' : `Offline. Showing a saved ${resourceLabel} snapshot.`}
            </span> : null}
    </ScreenStatusOverlay>

    const reopen = (tradeId: string) => {
        returnTarget.current = `trade-details-${tradeId}`
        setParams({ tab: 'offers', tradeId })
    }
    if (replacement && !ownReplacement && !ownedAnalyzerTrade) return <Page title="Trade details">
        <PageHeader title="Trade details" showTitle onBack={closeTrade} backLabel="Back to trades" />
        <ScrollView contentContainerStyle={TRADE_DETAILS}>
            <ChangedOffer onReopen={() => reopen(replacement.id)} />
        </ScrollView>
        {resourceStatus}
    </Page>

    const edited = openTrade?.status === 'edited' && openTrade.replacedByTradeId
    if (tradeContext && detailActions && !ownedAnalyzerTrade) return <Page title="Trade details">
        <PageHeader title={tradeCardModel(tradeContext).opponentName} showTitle onBack={closeTrade} backLabel="Back to trades" />
        <BeforeTradePlayer.Provider value={sheet => remember({ acceptance: sheet?.acceptance, page: offersVisit.page })}>
        <ReturningAcceptance.Provider value={view?.acceptance}>
        <ScrollView ref={restore} onScroll={track} contentContainerStyle={TRADE_DETAILS}>
            <TradeDetailsPanel key={`${myMemberId}:${tradeContext.trade.id}`} context={tradeContext} onConfirmed={tab === 'offers' ? confirmed : refreshHistoryFeed} actions={detailActions} analysisDisabled={tradeActions.busyTradeId !== null} showHeader={false}
                onReopen={edited ? () => reopen(edited) : undefined}
                onAnalyze={() => { if (!fromList) setOpenTradeId(null); openAnalyzer(tradeContext.trade) }} />
        </ScrollView>
        </ReturningAcceptance.Provider>
        </BeforeTradePlayer.Provider>
        {resourceStatus}
        {rosterLegality.modalProps.visible ? <IRResolutionModal {...rosterLegality.modalProps} /> : null}
    </Page>

    if (ownedAnalyzerTrade) return <Page title="Trade value">
        <PageHeader title="Trade value" showTitle onBack={revalue ? closeTrade : () => setAnalyzerTrade(null)} backLabel="Back to trades" />
        <BeforeTradePlayer.Provider value={() => remember({ analyzerId: ownedAnalyzerTrade.id, page: offersVisit.page })}>
        <TradeAnalyzer key={`${user?.id}:${leagueId}:${myMemberId}:${ownedAnalyzerTrade.id}`} prefillTrade={ownedAnalyzerTrade} />
        </BeforeTradePlayer.Provider>
        {resourceStatus}
    </Page>

    const withBlockNotes = (rows: React.ReactNode) => tab === 'block'
        ? <TradeBlockNotes key={blockSeasonId} listings={screenModel.myBlockItems}>{rows}</TradeBlockNotes>
        : rows
    return <Page title="Trades">
        <PageHeader tabs={tradeTabs} />
        {!activeError && activeActionError && online ? <ErrorBanner message={`${activeActionError.replace(/[.!]?\s*$/, '.')} Tap to retry.`}
            onRetry={() => { void (tab === 'offers' ? loadMoreOffers() : retryActiveResource()) }} /> : null}
        {tab === 'history' ? <TradeHistory key={visit.key} visit={visit} padX={padX} filters={filters} onChange={change}
            count={count} rows={listData} renderItem={renderItem} loading={activeTabLoading || detail.loading} offline={!online}
            failed={Boolean(activeError)} loadingMore={historyLoadingMore}
            loadMore={historyHasMore && online && !activeError ? loadMoreHistory : undefined} /> :
        <BeforeTradePlayer.Provider value={sheet => remember({ acceptance: sheet?.acceptance, page: offersVisit.page })}>
        <ReturningAcceptance.Provider value={view?.acceptance}>
        <DeferredContent key={`${user?.id}:${leagueId}:${myMemberId}:${tab}`} ready={!activeTabLoading || tab === 'offers'}>
        {activeTabLoading && !initialOffers ? <div className={styles.loading} role="status" aria-busy>
            {tab === 'offers' ? <span className={styles.freshness}>Loading offers…</span> : null}
        </div>
                    : withBlockNotes(gridColumns === 1 && tab === 'block' ? (
                        <ScrollView ref={initialOffers ? undefined : restore} onScroll={track} contentContainerStyle={{ paddingInline: padX, paddingTop: spacing.md, paddingBottom: spacing['2xl'] }}>
                            {needsHeader}
                            {listData.map((item, index) => <div key={tradeListKey(item, index)} className={styles.staticRow}>
                                {renderItem({ item, index })}
                            </div>)}
                        </ScrollView>
                    ) : list)}
        </DeferredContent>
        </ReturningAcceptance.Provider>
        </BeforeTradePlayer.Provider>}
        {resourceStatus}
        {rosterLegality.modalProps.visible ? <IRResolutionModal {...rosterLegality.modalProps} /> : null}
    </Page>
}

export default function TradesScreenWithStatus() {
    return <ScreenStatusProvider><TradesScreen /></ScreenStatusProvider>
}
