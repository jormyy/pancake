import { createContext, useContext, useDeferredValue, type ReactNode } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { DeferredContent } from '@/components/ui/DeferredContent'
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

const LoadingDay = createContext(false)
const noTeams = new Set<string>()
const noStats = new Map<string, LiveStatLine>()

export function LineupForDay({ children, failed, gamesReady = true }: { children: ReactNode; failed: boolean; gamesReady?: boolean }) {
    // The retained lineup is inert. Label its opponents as previous and withdraw clocks, projections and totals.
    const waiting = !failed && (!children || !gamesReady)
    return <LoadingDay value={waiting}>
        <DeferredContent ready={!waiting} style={{ flex: 'none', minHeight: 0 }}
            fallback={<span className={styles.noStarters} role="status">Loading lineup…</span>}>
            {children}
        </DeferredContent>
    </LoadingDay>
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
    reservesBelowFold = false,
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
    reservesBelowFold?: boolean
    footer?: ReactNode

    projections?: Map<string, number>
}) {
    const loadingDay = useContext(LoadingDay)
    // Mark the previous section once: repeating the label beside each opponent wraps narrow lines.
    const opponents = loadingDay ? new Map(Array.from(teamMatchups, ([team, { opponent, isHome }]) =>
        [team, { opponent, isHome }] as const)) : teamMatchups
    const { width } = useWindowDimensions()
    const compactTextWidth = compact ? compactPlayerTextWidth(width) : undefined
    const starters = myLineup.starters.filter(slot => slot.player).length
    const noStarters = !starters && !oppLineup.starters.some(slot => slot.player)
    // Only the initial offscreen reserve DOM is lower priority. All data and every starter stay synchronous.
    const includeReserves = useDeferredValue(true, !reservesBelowFold || noStarters)
    function reserve(key: 'bench' | 'ir' | 'taxi', label: string, slotType: string) {
        const mine = myLineup[key], theirs = oppLineup[key], slots = capacity[key]
        return {
            key, label, color: key === 'ir' ? colors.danger : colors.textMuted,
            used: key === 'bench' && (!starters || mine.length > slots) ? null : `${mine.length}/${slots}`,
            rows: Array.from({ length: Math.max(mine.length, theirs.length, slots) }, (_, i) => ({
                myPlayer: mine[i] ?? null, oppPlayer: theirs[i] ?? null, slotType,
                isExtraOppRow: key === 'bench' && i >= Math.max(mine.length, slots),
            })),
        }
    }
    const sections = [{
        key: 'starters', label: 'Starters', color: colors.primaryDark, used: `${starters}/${myLineup.starters.length}`,
        rows: myLineup.starters.map((slot, i) => ({
            myPlayer: slot.player, oppPlayer: oppLineup.starters[i]?.player ?? null, slotType: slot.slotType, isExtraOppRow: false,
        })),
    }, ...(includeReserves ? [reserve('bench', 'Bench', 'BE'), reserve('ir', 'Injured Reserve', 'IR'), reserve('taxi', 'Taxi Squad', 'TX')] : [])]

    return (
        <div className={styles.lineupContainer}>
            <span className={styles.srOnly} role="heading" aria-level={2}>Lineup</span>
            {daySelector}

            <div className={styles.lineupRowsContent}>
                {sections.filter(section => section.rows.length).map(section => (
                    <div key={section.key} className={styles.lineupSection}>

                        <SectionBand label={loadingDay ? section.key === 'starters' ? 'Loading lineup…' : `Previous ${section.label}` : section.label}
                            variant="matchup"
                            labelStyle={{ color: section.color }}
                            detail={loadingDay && section.key === 'starters' ? <span className={styles.lineupSectionCount}>Previous starters</span>
                                : !loadingDay && section.used !== null && !hideSlotCounts ? <span className={styles.lineupSectionCount}>{section.used}</span> : undefined}
                        />
                        {section.key === 'starters' && noStarters ? (
                            <span className={styles.noStarters} aria-label="No lineups set this day">No lineups set this day</span>
                        ) : (
                            <>
                                {statColumns ? <MatchupColumnHeader columns={statColumns} /> : null}
                                {section.rows.map((row, i) => (
                                    <MatchupRow
                                        key={i}
                                        {...row}
                                        slotIndex={i}
                                        playingTeams={loadingDay ? noTeams : playingTeams}
                                        liveStats={loadingDay ? noStats : liveStats}
                                        liveTeams={loadingDay ? noTeams : liveTeams}
                                        onCourt={loadingDay ? undefined : onCourt}
                                        scoringSettings={scoringSettings}
                                        teamMatchups={opponents}
                                        timezone={timezone}
                                        compact={compact}
                                        compactTextWidth={compactTextWidth}
                                        dense={dense}
                                        motionDelay={i * 18}
                                        statColumns={statColumns}
                                        onOpenDetails={onOpenDetails}
                                        onOpenPlayer={onOpenPlayer}
                                        projections={loadingDay ? undefined : projections}
                                    />
                                ))}
                            </>
                        )}
                        {section.key === 'starters' ? (
                            <div data-testid="matchup-daily-total" className={styles.dailyTotal}>
                                <span data-testid="matchup-daily-total-left" className={styles.dailyTotalScore}>
                                    {loadingDay ? '—' : formatPoints(matchupDailyTotal(myLineup.starters, liveStats, scoringSettings) ?? 0)}
                                </span>
                                <span className={styles.dailyTotalLabel}>Daily Total</span>
                                <span data-testid="matchup-daily-total-right" className={styles.dailyTotalScore}>
                                    {loadingDay ? '—' : formatPoints(matchupDailyTotal(oppLineup.starters, liveStats, scoringSettings) ?? 0)}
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
