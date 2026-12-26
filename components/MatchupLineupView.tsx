import { useMemo, type ReactNode } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { SectionBand } from '@/components/ui/SectionBand'
import { MatchupColumnHeader, MatchupRow, type MatchupGame } from '@/components/MatchupRow'
import type { LineupPlayer, LineupMoveData } from '@/lib/lineup'
import type { LiveStatLine } from '@/lib/games'
import type { StatColumn } from '@/lib/score-breakdown'
import { formatPoints } from '@/lib/format'
import { matchupDailyTotal } from '@/lib/matchup-daily-total'
import { compactPlayerTextWidth } from '@/lib/matchup-row-layout'
import { colors } from '@/constants/tokens'
import styles from './MatchupLineupView.module.css'

type DetailsRow = { myPlayer: LineupPlayer | null; oppPlayer: LineupPlayer | null; slotType: string }

function LineupHeading() {
    return (
        <span className={styles.srOnly} role="heading" aria-level={2}>
            Lineup
        </span>
    )
}

export function MatchupLineupView({
    myLineup,
    oppLineup,
    playingTeams,
    liveStats,
    liveTeams,
    onCourt,
    scoringSettings,
    teamMatchups,
    timezone,
    statColumns,
    onOpenDetails,
    onOpenPlayer,
    capacity,
    compact,
    dense,
    daySelector,
    footer,
    hideSlotCounts = false,
    projections,
}: {
    myLineup: Required<LineupMoveData>
    oppLineup: Required<LineupMoveData>
    playingTeams: Set<string>
    liveStats: Map<string, LiveStatLine>
    liveTeams: Set<string>
    onCourt?: Set<string>
    scoringSettings: Record<string, number>
    teamMatchups: Map<string, MatchupGame>
    timezone?: string
    statColumns: StatColumn[] | null
    onOpenDetails: (row: DetailsRow) => void
    onOpenPlayer: (player: LineupPlayer) => void

    capacity: { bench: number; ir: number; taxi: number }
    compact: boolean
    dense: boolean
    daySelector?: ReactNode
    hideSlotCounts?: boolean
    footer?: ReactNode

    projections?: Map<string, number>
}) {
    const { width } = useWindowDimensions()
    const compactTextWidth = compact ? compactPlayerTextWidth(width) : undefined
    const noStarters = !myLineup.starters.some((slot) => slot.player) && !oppLineup.starters.some((slot) => slot.player)
    const maxBench = Math.max(myLineup.bench.length, oppLineup.bench.length, capacity.bench)
    const maxIR = Math.max(myLineup.ir.length, oppLineup.ir.length, capacity.ir)
    const maxTaxi = Math.max(myLineup.taxi.length, oppLineup.taxi.length, capacity.taxi)
    const sections = useMemo(
        () => [
            {
                key: 'starters' as const,
                label: 'Starters',
                count: myLineup.starters.length,
                used: `${myLineup.starters.filter((slot) => slot.player).length}/${myLineup.starters.length}`,
                color: colors.primaryDark,
                rows: myLineup.starters.map((slot, i) => ({
                    key: `s${i}`,
                    myPlayer: slot.player,
                    oppPlayer: oppLineup.starters[i]?.player ?? null,
                    slotType: slot.slotType,
                    slotIndex: i,
                    isExtraOppRow: false,
                })),
            },
            {
                key: 'bench' as const,
                label: 'Bench',
                count: maxBench,
                used: myLineup.starters.some(slot => slot.player) && myLineup.bench.length <= capacity.bench
                    ? `${myLineup.bench.length}/${capacity.bench}` : null,
                color: colors.textMuted,
                rows: Array.from({ length: maxBench }, (_, i) => ({
                    key: `b${i}`,
                    myPlayer: myLineup.bench[i] ?? null,
                    oppPlayer: oppLineup.bench[i] ?? null,
                    slotType: 'BE',
                    slotIndex: i,

                    isExtraOppRow: i >= Math.max(myLineup.bench.length, capacity.bench),
                })),
            },
            {
                key: 'ir' as const,
                label: 'Injured Reserve',
                count: maxIR,
                used: `${myLineup.ir.length}/${capacity.ir}`,
                color: colors.danger,
                rows: Array.from({ length: maxIR }, (_, i) => ({
                    key: `ir${i}`,
                    myPlayer: myLineup.ir[i] ?? null,
                    oppPlayer: oppLineup.ir[i] ?? null,
                    slotType: 'IR',
                    slotIndex: i,
                    isExtraOppRow: false,
                })),
            },
            {
                key: 'taxi' as const,
                label: 'Taxi Squad',
                count: maxTaxi,
                used: `${myLineup.taxi.length}/${capacity.taxi}`,
                color: colors.textMuted,
                rows: Array.from({ length: maxTaxi }, (_, i) => ({
                    key: `tx${i}`,
                    myPlayer: myLineup.taxi[i] ?? null,
                    oppPlayer: oppLineup.taxi[i] ?? null,
                    slotType: 'TX',
                    slotIndex: i,
                    isExtraOppRow: false,
                })),
            },
        ].filter((section) => section.count > 0),
        [capacity.bench, capacity.ir, capacity.taxi, maxBench, maxIR, maxTaxi, myLineup, oppLineup],
    )

    return (
        <div className={styles.lineupContainer}>
            <LineupHeading />
            {daySelector}

            <div className={styles.lineupRowsContent}>
                {sections.map((section) => (
                    <div key={section.key} className={styles.lineupSection}>

                        <SectionBand label={section.label}
                            variant="matchup"
                            labelStyle={{ color: section.color }}
                            detail={section.used !== null && !hideSlotCounts ? <span className={styles.lineupSectionCount}>{section.used}</span> : undefined}
                        />
                        {section.key === 'starters' && noStarters ? (
                            <span className={styles.noStarters} aria-label="No lineups set this day">No lineups set this day</span>
                        ) : (
                            <>
                                {statColumns ? <MatchupColumnHeader columns={statColumns} /> : null}
                                {section.rows.map((row, i) => (
                                    <MatchupRow
                                        key={row.key}
                                        myPlayer={row.myPlayer}
                                        oppPlayer={row.oppPlayer}
                                        slotType={row.slotType}
                                        slotIndex={row.slotIndex}
                                        playingTeams={playingTeams}
                                        liveStats={liveStats}
                                        liveTeams={liveTeams}
                                        onCourt={onCourt}
                                        scoringSettings={scoringSettings}
                                        teamMatchups={teamMatchups}
                                        timezone={timezone}
                                        isExtraOppRow={row.isExtraOppRow}
                                        compact={compact}
                                        compactTextWidth={compactTextWidth}
                                        dense={dense}
                                        motionDelay={i * 18}
                                        statColumns={statColumns}
                                        onOpenDetails={onOpenDetails}
                                        onOpenPlayer={onOpenPlayer}
                                        projections={projections}
                                    />
                                ))}
                            </>
                        )}
                        {section.key === 'starters' ? (
                            <div data-testid="matchup-daily-total" className={styles.dailyTotal}>
                                <span data-testid="matchup-daily-total-left" className={styles.dailyTotalScore}>
                                    {formatPoints(matchupDailyTotal(myLineup.starters, liveStats, scoringSettings) ?? 0)}
                                </span>
                                <span className={styles.dailyTotalLabel}>Daily Total</span>
                                <span data-testid="matchup-daily-total-right" className={styles.dailyTotalScore}>
                                    {formatPoints(matchupDailyTotal(oppLineup.starters, liveStats, scoringSettings) ?? 0)}
                                </span>
                            </div>
                        ) : null}
                    </div>
                ))}
                {footer ? <div className={styles.lineupFooter}>{footer}</div> : null}
            </div>
        </div>
    )
}
