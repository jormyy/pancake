import { lazy, Suspense, useEffect } from 'react'
import { sessionOwner } from '@/lib/session-cache-registry'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import { ScreenStatusOverlay, ScreenStatusProvider } from '@/components/ui/ScreenStatusOverlay'
import { DeferredContent } from '@/components/ui/DeferredContent'
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'
import { colors, controlSize, fontWeight, radii, spacing, typeScale } from '@/constants/tokens'
import { ErrorBanner, LoadingState, Page, PageHeader, SegmentedControl, usePageMetrics } from '@/components/ui'
import { NoLeagueState } from '@/components/NoLeagueState'
import { StandingsTable } from '@/components/league/LeagueStandings'
import { LeagueMoreCard } from '@/components/league/LeagueMoreCard'
import { LeagueTabSkeleton } from '@/components/league/LeagueTabSkeleton'
import { prefetchLeagueViews } from '@/components/league/prefetchLeagueViews'
import { useLeagueScreenState } from '@/hooks/use-league-screen-state'
import { LEAGUE_TABS, type LeagueSection } from '@/lib/league/tabs'

const LeaguePlayoffs = lazy(() => import('@/components/league/LeaguePlayoffs').then(m => ({ default: m.LeaguePlayoffs })))
const LeagueHistory = lazy(() => import('@/components/league/LeagueHistory').then(m => ({ default: m.LeagueHistory })))
const ActivityFeed = lazy(() => import('@/components/league/LeagueActivityFeed').then(m => ({ default: m.ActivityFeed })))
const DraftPanel = lazy(() => import('@/components/league/DraftSetupPanels').then(m => ({ default: m.DraftPanel })))
const MockRoomsPanel = lazy(() => import('@/components/league/MockRoomsPanel').then(m => ({ default: m.MockRoomsPanel })))
const SettingsPanel = lazy(() => import('@/components/league/SettingsPanel').then(m => ({ default: m.SettingsPanel })))
const LeagueSchedule = lazy(() => import('@/components/league/LeagueSchedule').then(m => ({ default: m.LeagueSchedule })))
const PicksBankList = lazy(() => import('@/components/league/LeaguePicksBank').then(m => ({ default: m.PicksBankList })))

const LEAGUE_TAB_LABELS = Object.fromEntries(
    LEAGUE_TABS.map((tab) => [tab.key, tab.label]),
) as Record<(typeof LEAGUE_TABS)[number]['key'], string>

const PRIMARY_TABS: readonly { value: LeagueSection; label: string }[] = [
    { value: 'results', label: 'Standings' },
    { value: 'schedule', label: 'Schedule' },
    { value: 'bracket', label: 'Playoffs' },
]

const SECONDARY_SECTIONS: readonly { value: LeagueSection; label: string }[] = [
    { value: 'history', label: 'Activity' },
    { value: 'picks', label: 'Picks' },
    { value: 'seasons', label: 'History' },
    { value: 'draft', label: 'Draft' },
    { value: 'settings', label: 'Settings' },
]

function isPrimarySection(tab: LeagueSection) {
    return PRIMARY_TABS.some((option) => option.value === tab)
}

function LeagueScreen() {
    const screen = useLeagueScreenState()
    const lockView = useScreenView<RosterView>(screen.tab === 'picks' && screen.current && screen.currentLeague && sessionOwner()
        ? screenScope('roster', screen.currentLeague.id, screen.current.id, {}, sessionOwner()!) : null)
    const leagueId = screen.currentLeague?.id
    const memberId = screen.current?.id
    useEffect(() => {
        if (leagueId && memberId) prefetchLeagueViews(leagueId, memberId)
    }, [leagueId, memberId])
    const primary = isPrimarySection(screen.tab)
    const { padX } = usePageMetrics()
    const activePanelId = `league-panel-${screen.tab}`
    const activeTabId = `league-tab-${screen.tab}`
    const activeTabLabel = LEAGUE_TAB_LABELS[screen.tab]

    if (!screen.current) {
        if (screen.leagueLoading) {
            return <Page title="League"><LoadingState /></Page>
        }
        return <NoLeagueState />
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
                    footer={<LeagueMoreCard activeTab={screen.tab} onSelect={screen.handleTabChange} />}
                />
            )
        }

        if (screen.tab === 'bracket') return <LeaguePlayoffs key={screen.currentLeague?.id} standings={screen.standings} playoffEntrants={screen.currentLeague?.playoff_entrants} />

        if (screen.tab === 'seasons') {
            return <LeagueHistory key={screen.currentLeague?.id} seasons={screen.seasons} trades={screen.trades} tradeCounts={screen.tradeCounts} tradeSeasons={screen.tradeSeasons} onRefresh={screen.retryCurrentTab} refreshing={screen.isTabRefreshing} />
        }

        if (screen.tab === 'draft') {
            return (
                <DraftPanel
                    activeDraft={screen.activeDraft}
                    activeDraftLoading={screen.activeDraftLoading && !screen.activeDraftLoaded}
                    currentLeagueStatus={screen.currentLeague?.status}
                    isCommissioner={screen.isCommissioner}
                    draftLoading={screen.draftLoading}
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
                    locks={lockView.data?.lockedAssets}
                    loading={screen.isTabLoading}
                    myMemberId={screen.current?.id}
                />
            )
        }

        if (screen.tab === 'schedule') return <LeagueSchedule rows={screen.schedule} onOpenMatchup={screen.openMatchup} />

        if (screen.tab === 'settings') {
            return (
                <SettingsPanel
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

    return (
        <Page title="League">
            <PageHeader
                title={primary ? undefined : activeTabLabel}
                showTitle={!primary}
                onBack={primary ? undefined : () => screen.handleTabChange('results')}
                backLabel="League sections"
                tabs={primary ? (
                    <SegmentedControl
                        variant="tabs"
                        equalWidth
                        value={screen.tab}
                        onChange={screen.handleTabChange}
                        options={PRIMARY_TABS.map((tab) => ({ label: tab.label, value: tab.value }))}
                        accessibilityLabel="League sections"
                        idBase="league-tab"
                        controlledPanelId={activePanelId}
                        style={styles.tabs}
                    />
                ) : undefined}
            />
            {primary ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.quickNavScroll}
                    contentContainerStyle={[styles.quickNav, { paddingHorizontal: padX }]}
                >
                    {SECONDARY_SECTIONS.map((item) => (
                        <Pressable
                            key={item.value}
                            onPress={() => screen.handleTabChange(item.value)}
                            accessibilityRole="button"
                            accessibilityLabel={`Open ${item.label}`}
                            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                                styles.quickNavChip,
                                hovered && styles.quickNavChipHovered,
                                pressed && styles.quickNavChipPressed,
                            ]}
                        >
                            <Text style={styles.quickNavChipText}>{item.label}</Text>
                        </Pressable>
                    ))}
                </ScrollView>
            ) : null}
            <View
                nativeID={activePanelId}
                style={styles.panel}
                role="tabpanel"
                aria-label={`${activeTabLabel} league section`}
                aria-labelledby={primary ? activeTabId : undefined}
                accessibilityLabel={`${activeTabLabel} league section`}
            >
                <DeferredContent key={screen.tab} ready={screen.isTabLoaded && (screen.tab !== 'draft' || screen.activeDraftLoaded)} busy={screen.isTabRefreshing || screen.isTabLoading} fallback={<LeagueTabSkeleton label={activeTabLabel} />}><Suspense fallback={<LeagueTabSkeleton label={activeTabLabel} />}>{renderTabContent()}</Suspense></DeferredContent>
            </View>
            <ScreenStatusOverlay>
                {screen.tab !== 'draft' && screen.isTabLoaded && !screen.isOnline ? (
                    <Text style={styles.freshness} accessibilityLiveRegion="polite">
                        {`Offline. Showing saved ${activeTabLabel} data.`}
                    </Text>
                ) : screen.tabErr && !screen.isTabLoading ? (
                    <ErrorBanner
                        message={screen.isTabLoaded
                            ? `${activeTabLabel} refresh failed. Showing saved data. Select to retry.`
                            : `${activeTabLabel} could not load. Select to retry.`}
                        onRetry={screen.retryCurrentTab}
                    />
                ) : null}
            </ScreenStatusOverlay>
        </Page>
    )
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bgScreen },
    freshness: { ...typeScale.small, color: colors.textSecondary, padding: spacing.md },
    panel: { flex: 1, minHeight: 0 },
    tabs: { flexWrap: 'nowrap' },
    quickNavScroll: { flexGrow: 0, flexShrink: 0 },
    quickNav: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingTop: spacing.xs,
        paddingBottom: spacing.md,
    },
    quickNavChip: {
        minHeight: controlSize.button.sm.height,
        paddingHorizontal: spacing.lg,
        borderRadius: radii.full,
        borderWidth: 1,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
        alignItems: 'center',
        justifyContent: 'center',
    },
    quickNavChipHovered: {
        borderColor: colors.primaryBorder,
        backgroundColor: colors.primaryLight,
    },
    quickNavChipPressed: { opacity: 0.85 },
    quickNavChipText: {
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
    },
})

export { ScreenErrorFallback as ErrorBoundary } from '@/components/ScreenErrorFallback'

export default function LeagueScreenWithStatus() {
    return <ScreenStatusProvider><LeagueScreen /></ScreenStatusProvider>
}
