import { useEffect, useRef } from 'react'
import { ScreenStatusScrollView } from '@/components/ui/ScreenStatusOverlay'
import { ListHeader } from '@/components/ui/ListHeader'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/EmptyState'
import { usePageMetrics } from '@/components/ui'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { MotionPressable } from '@/components/Motion'
import { colors, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import tableStyles from '@/components/league/leagueTable.module.css'
import styles from './LeagueSchedule.module.css'
import { formatPoints } from '@/lib/format-points'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'

/** React Native styles for the converted Card, ListHeader and status scroll view, which still take them. */
const CONTENT = { paddingTop: spacing.md, paddingBottom: spacing.md }
const CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden' } as const
const HEADER = { paddingHorizontal: spacing.lg }

const OUTCOME: Partial<Record<LeagueScheduleRow['status'], string>> = { win: 'W', loss: 'L', tie: 'T', live: 'Live' }
const STATUS: Partial<Record<LeagueScheduleRow['status'], string>> = { skipped: 'Skipped', playoffs: 'Playoffs', pending: 'Pending', upcoming: 'Upcoming' }

function resultLabel(row: LeagueScheduleRow) {
    const score = `${formatPoints(row.myPoints ?? 0)}–${formatPoints(row.opponentPoints ?? 0)}`
    if (row.status === 'live') return score
    return OUTCOME[row.status] ? `${OUTCOME[row.status]} ${score}` : STATUS[row.status] ?? 'Upcoming'
}

export function LeagueSchedule({ rows, onOpenMatchup }: { rows: LeagueScheduleRow[]; onOpenMatchup?: (matchupId: string) => void }) {
    const { padX } = usePageMetrics()
    const currentRow = useRef<HTMLDivElement>(null)
    const hasRows = rows.length > 0
    useEffect(() => {
        if (hasRows) currentRow.current?.scrollIntoView({ block: 'nearest' })
    }, [hasRows])
    if (!rows.length) {
        return (
            <ScreenStatusScrollView contentContainerStyle={[CONTENT, { paddingHorizontal: padX }]}>
                <Card padding="none" elevated="none" style={CARD}>
                    <SectionBand label="Schedule" />
                    <EmptyState message="No schedule yet." description="Your matchups appear when the season schedule is ready." fullScreen={false} />
                </Card>
            </ScreenStatusScrollView>
        )
    }
    return (
        <ScreenStatusScrollView contentContainerStyle={[CONTENT, { paddingHorizontal: padX }]}>
            <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="Schedule" />
            <ListHeader style={HEADER}>
                <span className={styles.weekHeader}>Week</span>
                <span className={styles.opponentHeader}>Opponent</span>
                <span className={styles.resultHeader}>Result</span>
            </ListHeader>
            <div className={styles.list} role="list" aria-label="Your season schedule">
                {rows.map(row => {
                    const result = resultLabel(row)
                    const outcome = OUTCOME[row.status]
                    const label = row.status === 'skipped' ? `Week ${row.weekNumber}, skipped` : `Week ${row.weekNumber}${row.isCurrent ? ', current week' : ''}${row.opponentTeamName ? `, ${row.opponentTeamName}` : ''}, ${row.status === 'live' ? 'Live ' : ''}${result}`
                    const content = <>
                        <span className={cx(styles.weekCell, row.isCurrent && tableStyles.textMe)}>{row.weekNumber}</span>
                        <div className={styles.opponent}>
                            <span className={cx(styles.opponentName, row.status === 'skipped' && styles.placeholder)}>{row.status === 'skipped' ? 'No matchup' : row.opponentTeamName ?? (row.status === 'playoffs' ? '—' : 'To be decided')}</span>
                            {row.isCurrent ? <Badge label="Now" size="small" variant="solid" color={colors.primary} /> : null}
                        </div>
                        {outcome ? (
                            <div className={styles.result}>
                                <span className={cx(styles.outcome, row.status === 'win' && styles.win, row.status === 'loss' && styles.loss, row.status === 'live' && styles.live)}>{outcome}</span>
                                <span className={cx(styles.score, row.status === 'win' && styles.win)}>{formatPoints(row.myPoints ?? 0)}</span>
                                <span className={styles.score}>{formatPoints(row.opponentPoints ?? 0)}</span>
                            </div>
                        ) : <span className={styles.status}>{result}</span>}
                    </>
                    return (
                        <div key={row.weekNumber} ref={row.isCurrent ? currentRow : undefined} role="listitem" aria-label={label}
                            className={cx(styles.row, row.isCurrent && tableStyles.rowMe)}>
                            {row.matchupId && onOpenMatchup ? <MotionPressable accessibilityLabel={`Open ${label}`} className={styles.action} onPress={() => onOpenMatchup(row.matchupId!)}>{content}</MotionPressable> : content}
                        </div>
                    )
                })}
            </div>
            </Card>
        </ScreenStatusScrollView>
    )
}
