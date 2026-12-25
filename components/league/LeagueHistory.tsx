import { formatPoints } from '@/lib/format-points'
import { useMemo, useState } from 'react'
import { EmptyState } from '@/components/EmptyState'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { ListHeader } from '@/components/ui/ListHeader'
import { LeagueTradeHistory } from '@/components/league/LeagueTradeHistory'
import { SegmentedControl, usePageMetrics } from '@/components/ui'
import { ScreenStatusScrollView } from '@/components/ui/ScreenStatusOverlay'
import { spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './LeagueHistory.module.css'
import type { CompletedTradeHistory, HistoryStanding, ManagerTradeCount, SeasonHistory, TradeSeason } from '@/lib/league-history'

type HistoryView = 'winners' | 'trades'

/** React Native styles for the converted Button, Card, ListHeader and status scroll view, which still take them. */
const CONTENT = { paddingTop: spacing.md, paddingBottom: spacing.md }
const BACK = { alignSelf: 'flex-start' } as const
const SUMMARY = { gap: spacing.sm }
const TABLE = { overflow: 'hidden' } as const
const HEADER_ROW = { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, gap: spacing.xs } as const

const VIEW_OPTIONS: { label: string; value: HistoryView }[] = [
    { label: 'Winners', value: 'winners' },
    { label: 'Trade History', value: 'trades' },
]

function seasonLabel(year: number) {
    return `${year - 1}–${String(year).slice(-2)}`
}

function recordLabel(team: HistoryStanding) {
    return `${team.wins}-${team.losses}-${team.ties}`
}

export function LeagueHistory({ seasons, trades, tradeCounts, tradeSeasons }: {
    seasons: SeasonHistory[]
    trades?: CompletedTradeHistory[]
    tradeCounts?: ManagerTradeCount[]
    tradeSeasons?: TradeSeason[]
}) {
    const { padX } = usePageMetrics()
    const [view, setView] = useState<HistoryView>('winners')
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const ordered = useMemo(() => [...seasons].sort((a, b) => b.year - a.year), [seasons])
    const selected = ordered.find(season => season.id === selectedId)

    return (
        <ScreenStatusScrollView contentContainerStyle={[CONTENT, { paddingHorizontal: padX }]}>
            <div className={styles.column}>
                <SegmentedControl variant="tabs" equalWidth options={VIEW_OPTIONS} value={view} onChange={setView}
                    accessibilityLabel="History views" idBase="history-view" controlledPanelId="history-view-panel" />
                <div id="history-view-panel" role="group" aria-label={view === 'winners' ? 'Winners' : 'Trade History'} className={styles.panel}>
                    {view === 'trades' ? (
                        <LeagueTradeHistory trades={trades} tradeCounts={tradeCounts} tradeSeasons={tradeSeasons} />
                    ) : !ordered.length ? (
                        <EmptyState icon="emoji-events" message="No completed seasons yet." description="Your league's completed Pancake seasons appear here." />
                    ) : selected ? (
                        <>
                            <Button title="All seasons" icon="arrow-back" variant="ghost" onPress={() => setSelectedId(null)} style={BACK} />
                            <Card elevated="none" style={SUMMARY}>
                                <span className={styles.sectionLabel}>Completed season</span>
                                <span role="heading" aria-level={1} className={styles.pageTitle}>{seasonLabel(selected.year)}</span>
                                {selected.champion ? <span className={cx(styles.rowTitle, styles.oneLine)}>{selected.champion.teamName} · Champion</span> : null}
                                <div className={styles.stats}>
                                    <div className={styles.stat}>
                                        <span className={styles.pageTitle}>{selected.stats.teams}</span>
                                        <span className={styles.meta}>Teams</span>
                                    </div>
                                    <div className={styles.stat}>
                                        <span className={styles.pageTitle}>{selected.stats.games}</span>
                                        <span className={styles.meta}>Regular-season matchups</span>
                                    </div>
                                    <div className={styles.stat}>
                                        <span className={styles.pageTitle}>{formatPoints(selected.stats.pointsFor)}</span>
                                        <span className={styles.meta}>Regular-season points</span>
                                    </div>
                                </div>
                            </Card>
                            <div className={styles.copy}>
                                <span role="heading" aria-level={1} className={styles.rowTitle}>Final standings</span>
                                <span className={styles.meta}>Record and points are from the regular season.</span>
                                <span className={styles.meta}>Teams out in the same round follow regular-season order.</span>
                            </div>
                            <Card padding="none" elevated="none" style={TABLE}>
                                <ListHeader style={HEADER_ROW}>
                                    <span className={styles.rankHeader} aria-label="Final place">#</span>
                                    <span className={styles.teamHeader}>Team</span>
                                    <span className={styles.recordHeader} aria-label="Regular-season record">W-L-T</span>
                                    <span className={styles.pointsHeader} aria-label="Points for">PF</span>
                                    <span className={styles.pointsHeader} aria-label="Points against">PA</span>
                                </ListHeader>
                                <div className={styles.list} role="list" aria-label="Final season standings">
                                    {selected.standings.map(team => (
                                        <div key={team.memberId} role="listitem"
                                            aria-label={`Place ${team.finalRank}, ${team.teamName}, ${team.playoffResult}, record ${recordLabel(team)}, ${formatPoints(team.pointsFor)} points for, ${formatPoints(team.pointsAgainst)} points against`}
                                            className={cx(styles.standing, team.finalRank === 1 && styles.champion)}>
                                            <span className={styles.rankCell}>{team.finalRank}</span>
                                            <div className={styles.team}>
                                                <span className={cx(styles.rowTitle, styles.oneLine)}>{team.teamName}</span>
                                                <span className={cx(styles.meta, styles.oneLine)}>{team.playoffResult}</span>
                                            </div>
                                            <span className={styles.recordCell}>{recordLabel(team)}</span>
                                            <span className={styles.pointsCell}>{formatPoints(team.pointsFor)}</span>
                                            <span className={styles.pointsCell}>{formatPoints(team.pointsAgainst)}</span>
                                        </div>
                                    ))}
                                </div>
                            </Card>
                        </>
                    ) : (
                        <>
                            <div className={styles.copy}>
                                <span role="heading" aria-level={1} className={styles.pageTitle}>League history</span>
                                <span className={styles.meta}>Completed Pancake seasons</span>
                            </div>
                            {ordered.map(season => (
                                <Card key={season.id} elevated="none" onPress={() => setSelectedId(season.id)}
                                    accessibilityLabel={`Open ${seasonLabel(season.year)} season${season.champion ? `, champion ${season.champion.teamName}` : ''}`}>
                                    <div className={styles.seasonRow}>
                                        <div className={styles.seasonCopy}>
                                            <span className={styles.pageTitle}>{seasonLabel(season.year)}</span>
                                            <span className={cx(styles.body, styles.oneLine)}>{season.champion ? `${season.champion.teamName} · Champion` : 'Season complete'}</span>
                                            <span className={styles.meta}>{season.stats.teams} teams · {season.stats.games} regular-season matchups</span>
                                        </div>
                                        <span className={styles.chevron} aria-hidden>›</span>
                                    </div>
                                </Card>
                            ))}
                        </>
                    )}
                </div>
            </div>
        </ScreenStatusScrollView>
    )
}
