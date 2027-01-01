import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { breakpoints } from '@/constants/tokens'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { useStandingsVisit } from '@/hooks/use-standings-visit'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import { sessionOwner } from '@/lib/session-cache-registry'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { ScreenStatusOverlay, ScreenStatusProvider } from '@/components/ui/ScreenStatusOverlay'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { ErrorBanner, LoadingState, Page, PageHeader, SegmentedControl } from '@/components/ui'
import { NoLeagueState } from '@/components/NoLeagueState'
import { StandingsTable } from '@/components/league/LeagueStandings'
import { LeagueMoreCard } from '@/components/league/LeagueMoreCard'
import { LeagueTabSkeleton } from '@/components/league/LeagueTabSkeleton'
import { prefetchLeagueViews } from '@/components/league/prefetchLeagueViews'
import { useLeagueScreenState } from '@/hooks/use-league-screen-state'
import { LEAGUE_TABS, type LeagueSection } from '@/lib/league/tabs'
import { LeaguePlayoffs } from '@/components/league/LeaguePlayoffs'
import { LeagueHistory } from '@/components/league/LeagueHistory'
import { ActivityFeed } from '@/components/league/LeagueActivityFeed'
import { DraftPanel } from '@/components/league/DraftSetupPanels'
import { MockRoomsPanel } from '@/components/league/MockRoomsPanel'
import { SettingsPanel } from '@/components/league/SettingsPanel'
import { LeagueSchedule } from '@/components/league/LeagueSchedule'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import styles from './league.module.css'

const LEAGUE_TAB_LABELS = Object.fromEntries(
    LEAGUE_TABS.map((tab) => [tab.key, tab.label]),
) as Record<(typeof LEAGUE_TABS)[number]['key'], string>

const PRIMARY_TABS: readonly { value: LeagueSection; label: string }[] = [
    { value: 'results', label: 'Standings' },
    { value: 'schedule', label: 'Schedule' },
    { value: 'bracket', label: 'Playoffs' },
]

function isPrimarySection(tab: LeagueSection) {
    return PRIMARY_TABS.some((option) => option.value === tab)
}

function LeagueScreen() {
    const screen = useLeagueScreenState()
    const session = useSessionGeneration()
    const lockView = useScreenView<RosterView>(screen.tab === 'picks' && screen.current && screen.currentLeague && sessionOwner()
        ? screenScope('roster', screen.currentLeague.id, screen.current.id, {}, sessionOwner()!) : null)
    const leagueId = screen.currentLeague?.id
    const memberId = screen.current?.id
    useEffect(() => {
        if (leagueId && memberId) return prefetchLeagueViews(leagueId, memberId)
    }, [leagueId, memberId])
    if (!screen.current) {
        if (screen.leagueLoading) {
            return <Page title="League"><LoadingState /></Page>
        }
        return <NoLeagueState />
    }

    const owner = JSON.stringify([session, sessionOwner(), leagueId, memberId])
    return <LeaguePage key={owner} owner={owner} screen={screen} locks={lockView.data?.lockedAssets} />
}

function LeaguePage({ owner, screen, locks }: {
    owner: string
    screen: ReturnType<typeof useLeagueScreenState>
    locks?: RosterView['lockedAssets']
}) {
    const { width } = useWindowDimensions()
    const phone = width > 0 && width < breakpoints.phone
    const visit = useStandingsVisit(owner)
    const back = useRef<HTMLButtonElement>(null)
    const returnTo = useRef<LeagueSection | null>(null)
    const primary = isPrimarySection(screen.tab)
    const activePanelId = `league-panel-${screen.tab}`
    const activeTabId = `league-tab-${screen.tab}`
    const activeTabLabel = LEAGUE_TAB_LABELS[screen.tab]
    const offline = screen.isTabLoaded && !screen.isOnline
    const offlineLabel = `Offline. Showing saved ${activeTabLabel} data.`
    // From 560 px up PageHeader has room beside the tabs; on phones Schedule shows its notice inside its card header.
    const headerOffline = offline && ((phone && screen.tab === 'draft') || (!phone && screen.tab === 'schedule'))
    const scheduleInlineOffline = offline && phone && screen.tab === 'schedule'
    const inlineOffline = headerOffline || scheduleInlineOffline
    // Back can interrupt the live announcement. Orca also suppresses descriptions too similar to “League sections”.
    const announcementId = phone ? 'league-section-announcement' : undefined

    useLayoutEffect(() => {
        if (!phone) return
        if (!primary) back.current?.focus({ preventScroll: true })
        if (screen.tab === 'results' && returnTo.current) {
            document.getElementById(`league-tool-${returnTo.current}`)?.focus({ preventScroll: true })
        }
        returnTo.current = null
    }, [phone, primary, screen.tab])

    function backToStandings() {
        if (phone) returnTo.current = screen.tab
        screen.handleTabChange('results')
    }

    function renderTabContent() {
        if (screen.tab === 'results') {
            return (
                <StandingsTable
                    playoffEntrants={screen.currentLeague?.playoff_entrants}
                    standings={screen.standings}
                    leagueStatus={screen.currentLeague?.status}
                    loading={screen.isTabLoading}
                    myMemberId={screen.current?.id}
                    onSelectTeam={screen.openTeamRoster}
                    onOpenBracket={screen.openBracket}
                    visit={visit}
                    footer={phone ? null : <LeagueMoreCard activeTab={screen.tab} onSelect={screen.handleTabChange} />}
                />
            )
        }

        if (screen.tab === 'seasons') {
            return <LeagueHistory key={screen.currentLeague?.id} seasons={screen.seasons} trades={screen.trades} tradeCounts={screen.tradeCounts} tradeSeasons={screen.tradeSeasons} />
        }

        if (screen.tab === 'draft') {
            return (
                <DraftPanel
                    activeDraft={screen.activeDraft}
                    activeDraftLoading={screen.activeDraftLoading && !screen.activeDraftLoaded}
                    currentLeagueStatus={screen.currentLeague?.status}
                    isCommissioner={screen.isCommissioner}
                    draftLoading={screen.draftLoading}
                    draftChanging={screen.draftChanging}
                    activeDraftError={screen.activeDraftError}
                    onRetryActiveDraft={screen.retryActiveDraft}
                    nominationMode={screen.nominationMode}
                    onNominationModeChange={screen.setNominationMode}
                    draftTimerSeconds={screen.draftTimerSeconds}
                    onDraftTimerSecondsChange={screen.setDraftTimerSeconds}
                    onStartDraft={screen.handleStartDraft}
                    onJoinDraft={screen.handleJoinDraftRoom}
                    onReseedRookiePicks={screen.handleReseedRookiePicks}
                    rookieRounds={screen.rookieRounds}
                    onRookieRoundsChange={screen.setRookieRounds}
                    rookieTimerExpiryBehavior={screen.rookieTimerExpiryBehavior}
                    onRookieTimerExpiryBehaviorChange={screen.setRookieTimerExpiryBehavior}
                    onStartRookieDraft={screen.handleStartRookieDraft}
                >
                    <MockRoomsPanel
                        embedded
                        roomName={screen.roomName}
                        onRoomNameChange={screen.setRoomName}
                        roomDraftType={screen.roomDraftType}
                        onRoomDraftTypeChange={screen.setRoomDraftType}
                        roomScheduledAt={screen.roomScheduledAt}
                        onRoomScheduledAtChange={screen.setRoomScheduledAt}
                        roomSubmitting={screen.roomSubmitting}
                        draftLoading={screen.draftLoading}
                        sendingRooms={screen.sendingRooms}
                        rooms={screen.mockRooms}
                        nominationMode={screen.mockNominationMode}
                        onNominationModeChange={screen.setMockNominationMode}
                        draftTimerSeconds={screen.mockDraftTimerSeconds}
                        onDraftTimerSecondsChange={screen.setMockDraftTimerSeconds}
                        rookieRounds={screen.mockRookieRounds}
                        onRookieRoundsChange={screen.setMockRookieRounds}
                        rookieTimerExpiryBehavior={screen.mockRookieTimerExpiryBehavior}
                        onRookieTimerExpiryBehaviorChange={screen.setMockRookieTimerExpiryBehavior}
                        onCreateRoom={screen.handleCreateMockRoom}
                        onOpenRoom={screen.openDraftRoom}
                        onJoinRoom={screen.handleJoinMockRoom}
                        onLeaveRoom={screen.handleLeaveMockRoom}
                        onStartRoom={screen.handleStartMockRoom}
                        onDeleteRoom={screen.handleDeleteMockRoom}
                    />
                </DraftPanel>
            )
        }

        if (screen.tab === 'picks') {
            return (
                <PicksBankList
                    picks={screen.currentLeaguePicks}
                    locks={locks}
                    loading={screen.isTabLoading}
                    myMemberId={screen.current?.id}
                />
            )
        }

        if (screen.tab === 'schedule') {
            return (
                <LeagueSchedule
                    rows={screen.schedule}
                    onOpenMatchup={screen.openMatchup}
                    visit={visit}
                    offlineNotice={scheduleInlineOffline ? offlineLabel : undefined}
                />
            )
        }

        if (screen.tab === 'settings') {
            return (
                <SettingsPanel
                    settings={screen.settings}
                    inviteCode={screen.currentLeague?.invite_code}
                    isCommissioner={screen.isCommissioner}
                    waiverOrder={screen.waiverOrder}
                    myMemberId={screen.current?.id}
                    onShareInviteCode={screen.shareInviteCode}
                    onOpenBracket={screen.openBracket}
                    onOpenCommissionerSettings={screen.openCommissionerSettings}
                />
            )
        }

        return (
            <ActivityFeed
                transactions={screen.transactions}
                myMemberId={screen.current?.id}
                onLoadMore={screen.handleLoadMoreActivity}
                onRefresh={screen.retryCurrentTab}
                refreshing={screen.isTabRefreshing}
                hasMore={screen.activityHasMore && !screen.activityLoadingMore}
                loading={screen.isTabLoading}
                loadingMore={screen.activityLoadingMore}
                loadMoreError={screen.activityLoadMoreError}
            />
        )
    }

    function renderPanel(children: ReactNode) {
        return (
            <DeferredContent
                key={screen.tab}
                ready={screen.isTabLoaded && (screen.tab !== 'draft' || screen.activeDraftLoaded)}
                busy={screen.isTabRefreshing || screen.isTabLoading}
                fallback={<LeagueTabSkeleton label={activeTabLabel} />}
            >
                {children}
            </DeferredContent>
        )
    }

    function renderBracketPanel(children: ReactNode, bracketStatus: 'loading' | 'ready' | 'error') {
        const showOffline = bracketStatus === 'ready' && !screen.isOnline
        return (
            <>
                <DeferredContent
                    key={bracketStatus === 'loading' && !screen.isTabLoaded ? 'bracket-pending' : 'bracket'}
                    ready={bracketStatus !== 'loading' || screen.isTabLoaded}
                    busy={bracketStatus === 'loading' || screen.isTabRefreshing || screen.isTabLoading}
                    fallback={<LeagueTabSkeleton label={activeTabLabel} />}
                >
                    {children}
                </DeferredContent>
                <ScreenStatusOverlay>
                    {showOffline ? (
                        <span className={styles.freshness} aria-live="polite">
                            {offlineLabel}
                        </span>
                    ) : null}
                </ScreenStatusOverlay>
            </>
        )
    }

    return (
        <Page title="League">
            <PageHeader
                title={primary ? undefined : activeTabLabel}
                showTitle={!primary}
                onBack={primary ? undefined : backToStandings}
                backRef={back}
                backDescribedBy={announcementId}
                backLabel="League sections"
                actions={headerOffline
                    ? <span className={phone ? styles.draftStatus : styles.headerStatus} role="status">{offlineLabel}</span> : null}
                tabs={primary ? (
                    <SegmentedControl
                        variant="tabs"
                        equalWidth
                        value={screen.tab}
                        onChange={screen.handleTabChange}
                        options={PRIMARY_TABS.map((tab) => ({ label: tab.label, value: tab.value }))}
                        aria-label="League sections"
                        idBase="league-tab"
                        controlledPanelId={activePanelId}
                        noWrap={!phone}
                    />
                ) : undefined}
            />
            {phone ? <span id={announcementId} className={styles.announcement} role="status">{`Viewing ${activeTabLabel}.`}</span> : null}
            <div
                id={activePanelId}
                className={styles.panel}
                role="tabpanel"
                aria-label={`${activeTabLabel} league section`}
                aria-labelledby={primary ? activeTabId : undefined}
            >
                {phone && screen.tab === 'results' ? <LeagueMoreCard phone onSelect={screen.handleTabChange} /> : null}
                {primary || screen.tab === 'settings' ? (
                    <LeaguePlayoffs
                        standings={screen.tab === 'bracket' ? screen.standings : []}
                        playoffEntrants={screen.currentLeague?.playoff_entrants}
                        renderPanel={screen.tab === 'bracket' ? renderBracketPanel : null}
                        retryStandings={screen.tab === 'bracket' || screen.tab === 'results' ? screen.retryCurrentTab : undefined}
                        online={screen.isOnline}
                        standingsError={screen.tab === 'bracket' ? Boolean(screen.tabErr && !screen.isTabLoading) : false}
                    />
                ) : null}
                {screen.tab === 'bracket' ? null : renderPanel(renderTabContent())}
            </div>
            {screen.tab === 'bracket' ? null : (
                <ScreenStatusOverlay>
                    {inlineOffline ? null : screen.tab !== 'draft' && offline ? (
                        <span className={styles.freshness} aria-live="polite">
                            {offlineLabel}
                        </span>
                    ) : screen.tabErr && !screen.isTabLoading ? (
                        <ErrorBanner
                            message={screen.isTabLoaded
                                ? `${activeTabLabel} refresh failed. Showing saved data. Select to retry.`
                                : `${activeTabLabel} could not load. Select to retry.`}
                            onRetry={screen.retryCurrentTab}
                        />
                    ) : null}
                </ScreenStatusOverlay>
            )}
        </Page>
    )
}

export default function LeagueScreenWithStatus() {
    return <ScreenStatusProvider><LeagueScreen /></ScreenStatusProvider>
}
