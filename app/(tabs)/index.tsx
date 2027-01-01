import { OtherMatchups } from '@/components/OtherMatchups'
import { LineupForDay, MatchupLineupView } from '@/components/MatchupLineupView'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { MatchupForecastSummary } from '@/components/MatchupForecastSummary'
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh'

import { DeferredContent } from '@/components/ui/DeferredContent'
import { PageScrollView } from '@/components/ui/PageScrollView'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { useRouter } from '@/lib/navigation'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { WeekOffNotice } from '@/components/WeekOffNotice'
import { EmptyState } from '@/components/EmptyState'
import { ErrorBanner, Page, usePageMetrics } from '@/components/ui'
import { TabEntryContext } from '@/contexts/kept-tab'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import type { LineupPlayer } from '@/lib/lineup'
import { breakpoints, componentTokens, controlSize, layout, spacing, typeScale } from '@/constants/tokens'
import { DaySelector } from '@/components/DaySelector'
import { ScoreCard } from '@/components/ScoreCard'
import { NoLeagueState } from '@/components/NoLeagueState'
import { statLineupWidth } from '@/components/MatchupRow'
import { ScoreBreakdownSheet } from '@/components/ScoreBreakdownSheet'
import { MatchupPlayerSheet } from '@/components/player/MatchupPlayerSheet'
import { lineupStatColumns } from '@/lib/score-breakdown'
import { useMatchupData } from '@/hooks/use-matchup-data'
import { getGameDisplayState, readHomeGameDisplay, resolveHomeSurface, saveHomeGameDisplay } from '@/lib/home-surface'

import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'
import { matchupPagePadding } from '@/lib/matchup-row-layout'
import { adjacentMatchupId } from '@/lib/matchup-navigation'
import { rosterLimits } from '@/lib/roster-capacity'
import styles from './index.module.css'

type DetailsRow = { myPlayer: LineupPlayer | null; oppPlayer: LineupPlayer | null; slotType: string }

export default function HomeScreen() {
    const { memberships, current, currentLeague: league, membershipValidated, membershipError, refresh: refreshMemberships, loading: leagueLoading } = useLeagueContext()
    const limits = useMemo(() => rosterLimits(league), [league])
    const { user, loading: authLoading } = useAuth()
    const router = useRouter()
    const { width, height } = useWindowDimensions()
    const { padX: pagePadding, usableWidth } = usePageMetrics()
    const padX = matchupPagePadding(width, pagePadding)

    const narrow = width < breakpoints.phone
    const compact = narrow || height < 840
    const dense = height < 620
    const { openDraftRoom } = useDraftRoomLauncher(league?.id, { notifyOnError: true })

    const { matchup, leagueMatchups, weekDays, selectedDate, setSelectedDate, myLineup, oppLineup, matchupLoading, matchupRefreshing, lineupLoading, lineupError, loadLineups, error, refresh, emptyConfirmed, forecastState, liveSnapshot, timezone } = useMatchupData(current, user, league, membershipValidated, membershipError, refreshMemberships, undefined, undefined, useContext(TabEntryContext))
    const homeSurface = resolveHomeSurface({ leagueStatus: league?.status, hasMatchup: Boolean(matchup), loading: matchupLoading, error, emptyConfirmed })

    const gameScope = JSON.stringify([user?.id, league?.id, current?.id, matchup?.seasonId, matchup?.id])
    const livePlayerIds = useMemo(() => [myLineup, oppLineup].flatMap(lineup => lineup ? [
        ...lineup.starters.flatMap(slot => slot.player ? [slot.player.playerId] : []),
        ...lineup.bench.map(player => player.playerId),
        ...lineup.ir.map(player => player.playerId),
        ...lineup.taxi.map(player => player.playerId),
    ] : []), [myLineup, oppLineup])
    const gamePlayers = useMemo(() => JSON.stringify([...new Set(livePlayerIds)].sort()), [livePlayerIds])
    const { todaysGames: gameRows = [], liveStats: gameStats, startedTeams: gameStartedTeams, teamMatchups: gameMatchups, freshness = 'fresh' } = liveSnapshot
    const gameSnapshot = useMemo(() => ({ todaysGames: gameRows, liveStats: gameStats, startedTeams: gameStartedTeams, teamMatchups: gameMatchups }), [gameRows, gameStats, gameStartedTeams, gameMatchups])
    const savedGames = useMemo(() => matchup ? readHomeGameDisplay(gameScope, selectedDate, gamePlayers) : null, [matchup, gameScope, selectedDate, gamePlayers])
    const { todaysGames = [], liveStats, teamMatchups } = !gameRows.length && freshness !== 'fresh' && savedGames ? savedGames : gameSnapshot
    useEffect(() => {
        if (matchup?.id && freshness === 'fresh') saveHomeGameDisplay(gameScope, selectedDate, gamePlayers, gameSnapshot)
    }, [matchup?.id, freshness, gameScope, selectedDate, gamePlayers, gameSnapshot])
    const { ready: gamesReady, liveTeams } = useMemo(() => getGameDisplayState(todaysGames, freshness), [todaysGames, freshness])

    const pageRef = useRef<VirtualListRef>(null)
    const pageScroll = useScrollRestoration(JSON.stringify([user?.id, league?.id, current?.id, selectedDate]), pageRef)
    // Pull-to-refresh reads the scroll offset through restoration's handler, so a drag mid-page only scrolls.
    const pullRefresh = usePullToRefresh(refresh, matchupRefreshing, pageScroll.onScroll)

    const todayPlayingTeams = useMemo(
        () => new Set(weekDays.find((d) => d.date === selectedDate)?.playingTeams ?? []),
        [weekDays, selectedDate],
    )

    const scoringSettings = useMemo(
        () =>
            league?.scoring_settings &&
            typeof league.scoring_settings === 'object' &&
            !Array.isArray(league.scoring_settings)
                ? (league.scoring_settings as Record<string, number>)
                : {},
        [league?.scoring_settings],
    )

    const statColumns = useMemo(() => lineupStatColumns(scoringSettings), [scoringSettings])
    const showStatColumns = !narrow && usableWidth >= statLineupWidth(statColumns)
    // Count only guaranteed height: phone bars or desktop row padding, week, arrows, score, forecast, days, starters and total.
    const { rowHeight, paddingVertical } = componentTokens.matchupRow
    const aboveReserves = (narrow ? layout.shell.topbarHeight + layout.shell.bottomBarHeight : 0)
        + typeScale.micro.lineHeight + typeScale.small.lineHeight + 2 * (controlSize.minTouch + typeScale.score.lineHeight + spacing.lg)
        + componentTokens.sectionBand.minHeight + (myLineup?.starters.length ?? 0) * (rowHeight + (narrow || dense ? 0 : 2 * paddingVertical))

    // The same players can trade slots without changing the set used by the live game cache.
    const detailsOwner = useMemo(() => {
        const slots = [myLineup, oppLineup].map(lineup => lineup && [
            lineup.starters.map(slot => [slot.slotType, slot.player?.playerId]),
            lineup.bench.map(player => player.playerId),
            lineup.ir.map(player => player.playerId),
            lineup.taxi.map(player => player.playerId),
        ])
        return JSON.stringify([gameScope, selectedDate, slots])
    }, [gameScope, selectedDate, myLineup, oppLineup])
    const [detailsRow, setDetailsRow] = useState<(DetailsRow & { owner: string }) | null>(null)
    if (detailsRow && detailsRow.owner !== detailsOwner) setDetailsRow(null)
    const [previewPlayer, setPreviewPlayer] = useState<LineupPlayer | null>(null)
    const openMatchup = (id: string | null) => {
        if (id && id !== matchup?.id) router.push({ pathname: '/(modals)/matchup', params: { matchupId: id, date: selectedDate } })
    }

    if (authLoading || (leagueLoading && memberships.length === 0)) {
        return <div className={styles.blank} />
    }
    if (!user) return <NoLeagueState />
    if (memberships.length === 0) return <NoLeagueState />

    return (
        <Page title="Matchup" width="full">
            <PageScrollView {...pullRefresh} onViewportResize={pageScroll.onViewportResize} onContentResize={pageScroll.onContentResize} ref={pageRef}
                data-testid="matchup-page-scroll" className={styles.scroll} contentClassName={styles.content}>

            {error && homeSurface !== 'error' && <ErrorBanner onRetry={refresh} />}

            {lineupError && matchup ? <ErrorBanner message="Couldn't load this day. Tap to retry." onRetry={() => { void loadLineups(matchup, selectedDate) }} /> : null}
            <DeferredContent key={JSON.stringify([user.id, league?.id, current?.id])} ready={homeSurface !== 'loading'} busy={matchupRefreshing || lineupLoading}>
            {matchup ? (
                <div className={styles.playSurface} style={{ paddingLeft: padX, paddingRight: padX }}>
                    <div className={styles.mainColumn} style={{ maxWidth: showStatColumns ? layout.statLineupMaxWidth : layout.lineupMaxWidth }}>

                    <ScoreCard matchup={matchup} compact={compact}
                        onPreviousMatchup={() => openMatchup(adjacentMatchupId(leagueMatchups, matchup.id, -1))}
                        onNextMatchup={() => openMatchup(adjacentMatchupId(leagueMatchups, matchup.id, 1))}>
                        <MatchupForecastSummary {...forecastState} myMemberId={matchup.myMemberId} opponentMemberId={matchup.opponentMemberId} />
                    </ScoreCard>

                    {weekDays.length > 0 && <DaySelector matchup timezone={league?.timezone} days={weekDays} selectedDate={selectedDate} onSelect={setSelectedDate} compact={compact} />}
                    <LineupForDay key={gameScope} failed={lineupError} gamesReady={gamesReady}>
                        {myLineup && oppLineup && <MatchupLineupView
                            reservesBelowFold={!pageScroll.restoring && weekDays.length > 0 && height <= aboveReserves}
                            myLineup={myLineup} oppLineup={oppLineup} playingTeams={todayPlayingTeams}
                            liveStats={liveStats} liveTeams={liveTeams} onCourt={liveSnapshot.onCourt}
                            scoringSettings={scoringSettings} teamMatchups={teamMatchups} timezone={timezone}
                            statColumns={showStatColumns ? statColumns : null}
                            onOpenDetails={row => setDetailsRow({ ...row, owner: detailsOwner })} onOpenPlayer={setPreviewPlayer}
                            capacity={{ bench: myLineup.benchSlots ?? 0, ir: limits?.irSlots ?? 0, taxi: limits?.taxiSlots ?? 0 }}
                            compact={narrow} dense={dense}
                        />}
                    </LineupForDay>
                    <OtherMatchups matchups={leagueMatchups} currentMatchupId={matchup.id} onOpen={openMatchup} />
                    </div>
                </div>
            ) : homeSurface === 'draft' ? (
                <div className={styles.playSurface}>
                    <EmptyState
                        fullScreen={false}
                        framed
                        icon="flash-on"
                        message="Your draft is live"
                        description="The auction draft is underway — nominate players and build your roster before the season tips off."
                        actionLabel="Go to Draft Room"
                        onAction={() => { void openDraftRoom() }}
                    />
                </div>
            ) : homeSurface === 'error' ? (

                <div className={styles.playSurface}>
                    <EmptyState
                        fullScreen={false}
                        framed
                        icon="cloud-off"
                        message="Couldn't load your matchup"
                        description="Check your connection and try again. Nothing here is stale data."
                        actionLabel="Retry"
                        onAction={refresh}
                    />
                </div>
            ) : (
                <div className={styles.playSurface}>
                    <div className={styles.view}>
                        <WeekOffNotice leagueId={league?.id} onBrowse={() => router.push('/players')} />
                    </div>
                </div>
            )}

            </DeferredContent>
            </PageScrollView>

            <ScoreBreakdownSheet
                visible={detailsRow != null}
                onClose={() => setDetailsRow(null)}
                slotType={detailsRow?.slotType ?? ''}
                mine={{ player: detailsRow?.myPlayer ?? null, stats: detailsRow?.myPlayer ? liveStats.get(detailsRow.myPlayer.playerId) : undefined }}
                theirs={{ player: detailsRow?.oppPlayer ?? null, stats: detailsRow?.oppPlayer ? liveStats.get(detailsRow.oppPlayer.playerId) : undefined }}
                settings={scoringSettings}
            />

            <MatchupPlayerSheet player={previewPlayer} lineups={[myLineup, oppLineup]} leagueId={league?.id} onClose={() => setPreviewPlayer(null)}
                onOpenPage={player => router.push({ pathname: '/player/[id]', params: { id: player.playerId } })} />

        </Page>
    )
}
