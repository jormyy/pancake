import { useMemo, useState } from 'react'
import { useLocation } from 'react-router'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import { useMatchupData } from '@/hooks/use-matchup-data'
import { OtherMatchups } from '@/components/OtherMatchups'
import { ScoreCard } from '@/components/ScoreCard'
import { MatchupForecastSummary } from '@/components/MatchupForecastSummary'
import { LineupForDay, MatchupLineupView } from '@/components/MatchupLineupView'
import { DaySelector } from '@/components/DaySelector'
import { ScoreBreakdownSheet } from '@/components/ScoreBreakdownSheet'
import { MatchupPlayerSheet } from '@/components/player/MatchupPlayerSheet'
import { statLineupWidth } from '@/components/MatchupRow'
import { ErrorBanner, Page, PageHeader, usePageMetrics } from '@/components/ui'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { useGoBack } from '@/components/ui/useGoBack'
import { breakpoints, layout } from '@/constants/tokens'
import { getGameDisplayState } from '@/lib/home-surface'
import { lineupStatColumns } from '@/lib/score-breakdown'
import type { LineupPlayer } from '@/lib/lineup'
import { matchupPagePadding } from '@/lib/matchup-row-layout'
import { adjacentMatchupId } from '@/lib/matchup-navigation'
import { rosterLimits } from '@/lib/roster-capacity'
import styles from './matchup.module.css'

type Details = { myPlayer: LineupPlayer | null; oppPlayer: LineupPlayer | null; slotType: string }

export default function OtherMatchupScreen() {
    const { matchupId, date } = useLocalSearchParams<{ matchupId: string; date?: string }>()
    const { current, currentLeague: league, membershipValidated, membershipError, refresh: refreshMemberships } = useLeagueContext()
    const limits = useMemo(() => rosterLimits(league), [league])
    const { user } = useAuth()
    const router = useRouter()
    const back = useGoBack('/')
    const { width, height } = useWindowDimensions()
    const { padX: pagePadding, usableWidth } = usePageMetrics()
    const padX = matchupPagePadding(width, pagePadding)
    const narrow = width < breakpoints.phone
    const compact = narrow || height < 840
    const data = useMatchupData(matchupId ? current : null, user, league, membershipValidated, membershipError, refreshMemberships, matchupId, date, useLocation().key)
    const { matchup, myLineup, oppLineup, selectedDate, weekDays, forecastState, liveSnapshot } = data
    const [details, setDetails] = useState<Details | null>(null)
    const [previewPlayer, setPreviewPlayer] = useState<LineupPlayer | null>(null)
    const settings = useMemo(() => league?.scoring_settings && typeof league.scoring_settings === 'object' && !Array.isArray(league.scoring_settings) ? league.scoring_settings as Record<string, number> : {}, [league?.scoring_settings])
    const columns = useMemo(() => lineupStatColumns(settings), [settings])
    const showColumns = !narrow && usableWidth >= statLineupWidth(columns)
    const playingTeams = useMemo(() => new Set(weekDays.find(day => day.date === selectedDate)?.playingTeams ?? []), [weekDays, selectedDate])
    const { ready: gamesReady, liveTeams } = useMemo(() => getGameDisplayState(liveSnapshot.todaysGames, liveSnapshot.freshness), [liveSnapshot.todaysGames, liveSnapshot.freshness])
    const openMatchup = (id: string | null) => {
        if (id && id !== matchup?.id) router.replace({ pathname: '/(modals)/matchup', params: { matchupId: id, date: selectedDate } })
    }
    return (
        <Page title="Matchup" width="full">
            <PageHeader title="Matchup" showTitle onBack={back} />
            <ScrollArea data-testid="other-matchup-page" className={styles.scroll} contentClassName={styles.content} contentStyle={{ paddingInline: padX }}>
                <div className={styles.column} style={{ maxWidth: showColumns ? layout.statLineupMaxWidth : layout.lineupMaxWidth }}>
                    {data.error ? <ErrorBanner message={data.error} onRetry={data.refresh} /> : null}
                    {!matchupId ? <ErrorBanner message="Choose a matchup from Home." onRetry={back} /> : null}
                    {matchupId && !matchup && data.matchupLoading && !data.error ? <span className={styles.loading} role="status">Loading matchup…</span> : null}
                    {matchup ? <>
                        <ScoreCard matchup={matchup} compact={compact}
                            onPreviousMatchup={() => openMatchup(adjacentMatchupId(data.leagueMatchups, matchup.id, -1))}
                            onNextMatchup={() => openMatchup(adjacentMatchupId(data.leagueMatchups, matchup.id, 1))}>
                            <MatchupForecastSummary {...forecastState} myMemberId={matchup.myMemberId} opponentMemberId={matchup.opponentMemberId} />
                        </ScoreCard>
                        <DaySelector matchup timezone={league?.timezone} days={weekDays} selectedDate={selectedDate} onSelect={data.setSelectedDate} compact={compact} />
                        <LineupForDay key={JSON.stringify([user?.id, league?.id, current?.id, matchup.id])} failed={Boolean(data.error)} gamesReady={gamesReady}>
                            {myLineup && oppLineup ? <MatchupLineupView
                                hideSlotCounts
                                myLineup={myLineup} oppLineup={oppLineup} playingTeams={playingTeams}
                                liveStats={liveSnapshot.liveStats} liveTeams={liveTeams} onCourt={liveSnapshot.onCourt} scoringSettings={settings}
                                teamMatchups={liveSnapshot.teamMatchups} timezone={data.timezone} statColumns={showColumns ? columns : null}
                                onOpenDetails={setDetails} onOpenPlayer={setPreviewPlayer}
                                capacity={{ bench: myLineup.benchSlots, ir: limits?.irSlots ?? 0, taxi: limits?.taxiSlots ?? 0 }}
                                compact={narrow} dense={height < 620}
                            /> : null}
                        </LineupForDay>
                    </> : null}
                    <OtherMatchups currentMatchupId={matchup?.id ?? matchupId} matchups={data.leagueMatchups} onOpen={openMatchup} />
                </div>
            </ScrollArea>
            <ScoreBreakdownSheet visible={details !== null} onClose={() => setDetails(null)} slotType={details?.slotType ?? ''}
                mine={{ player: details?.myPlayer ?? null, stats: details?.myPlayer ? liveSnapshot.liveStats.get(details.myPlayer.playerId) : undefined }}
                theirs={{ player: details?.oppPlayer ?? null, stats: details?.oppPlayer ? liveSnapshot.liveStats.get(details.oppPlayer.playerId) : undefined }} settings={settings} />
            <MatchupPlayerSheet player={previewPlayer} lineups={[myLineup, oppLineup]} leagueId={league?.id} onClose={() => setPreviewPlayer(null)}
                onOpenPage={player => router.push({ pathname: '/player/[id]', params: { id: player.playerId } })} />
        </Page>
    )
}
