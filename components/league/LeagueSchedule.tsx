import { useLayoutEffect, useRef } from 'react'
import type { StandingsVisit } from '@/hooks/use-standings-visit'
import { ScreenStatusScrollView } from '@/components/ui/ScreenStatusOverlay'
import { ListHeader } from '@/components/ui/ListHeader'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/EmptyState'
import { usePageMetrics } from '@/components/ui'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { PressButton } from '@/components/Motion'
import { colors, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import tableStyles from '@/components/league/leagueTable.module.css'
import styles from './LeagueSchedule.module.css'
import { formatPoints } from '@/lib/format-points'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'

const CONTENT = { paddingTop: spacing.md, paddingBottom: spacing.md }
const CARD = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden', containerType: 'inline-size' } as const
const TABLE = { ...CARD, fontSize: 'var(--pancake-type-small-size)' } as const
const HEADER = { paddingInline: spacing.none }
const BAND_LABEL = { color: colors.textSecondary }

const OUTCOME: Partial<Record<LeagueScheduleRow['status'], string>> = { win: 'W', loss: 'L', tie: 'T', live: 'Live' }
const STATUS: Partial<Record<LeagueScheduleRow['status'], string>> = { skipped: 'Skipped', playoffs: 'Playoffs', pending: 'Pending', upcoming: 'Upcoming' }

function resultLabel(row: LeagueScheduleRow) {
    const score = `${formatPoints(row.myPoints ?? 0)}–${formatPoints(row.opponentPoints ?? 0)}`
    if (row.status === 'live') return score
    return OUTCOME[row.status] ? `${OUTCOME[row.status]} ${score}` : STATUS[row.status] ?? 'Upcoming'
}

// League keeps the same visit across section changes and matchup Back, but not a fresh entry or another member.
const positions = new WeakMap<StandingsVisit, { offset: number; focusWeek?: number }>()

export function LeagueSchedule({ rows, onOpenMatchup, visit, offlineNotice }: {
    rows: LeagueScheduleRow[]
    onOpenMatchup?: (matchupId: string) => void
    visit?: StandingsVisit
    offlineNotice?: string
}) {
    const { padX } = usePageMetrics()
    const currentRow = useRef<HTMLDivElement>(null)
    const list = useRef<HTMLDivElement>(null)
    const hasRows = rows.length > 0
    const notice = offlineNotice ? <span className={styles.offlineNotice} role="status">{offlineNotice}</span> : undefined
    useLayoutEffect(() => {
        if (!hasRows || !list.current) return
        const position = visit && positions.get(visit)
        if (!position) {
            currentRow.current?.scrollIntoView({ block: 'nearest' })
            return
        }
        list.current.scrollTop = position.offset
        if (position.focusWeek != null) {
            list.current.querySelector<HTMLButtonElement>(`[data-week="${position.focusWeek}"] button`)?.focus({ preventScroll: true })
            delete position.focusWeek
        }
    }, [hasRows, visit])
    if (!rows.length) {
        return (
            <ScreenStatusScrollView contentContainerStyle={{ ...CONTENT, paddingInline: padX }}>
                <Card padding="none" elevated="none" style={CARD}>
                    <SectionBand label="Schedule" detail={notice} />
                    <EmptyState message="No schedule yet." description="Your matchups appear when the season schedule is ready." fullScreen={false} />
                </Card>
            </ScreenStatusScrollView>
        )
    }
    return (
        <ScreenStatusScrollView ref={list} contentContainerStyle={{ ...CONTENT, paddingInline: padX }}
            onScroll={({ offset }) => { if (visit && offset >= 0) positions.set(visit, { offset }) }}>
            <Card padding="none" elevated="none" style={TABLE}>
            <SectionBand label="Schedule" labelStyle={BAND_LABEL} detail={notice} />
            <ListHeader style={HEADER}>
                <div className={styles.columns}>
                    <span className={styles.heading}>Week</span>
                    <span className={styles.heading}>Opponent</span>
                    <span className={cx(styles.heading, styles.resultHeader)}>Result</span>
                </div>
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
                        <div key={row.weekNumber} data-week={row.weekNumber} ref={row.isCurrent ? currentRow : undefined} role="listitem" aria-label={label}
                            className={cx(styles.row, row.isCurrent && tableStyles.rowMe)}>
                            {row.matchupId && onOpenMatchup ? (
                                <PressButton aria-label={`Open ${label}`} className={styles.columns} onClick={event => {
                                    if (visit && list.current) positions.set(visit, { offset: list.current.scrollTop, focusWeek: event.detail === 0 ? row.weekNumber : undefined })
                                    onOpenMatchup(row.matchupId!)
                                }}>{content}</PressButton>
                            ) : <div className={styles.columns}>{content}</div>}
                        </div>
                    )
                })}
            </div>
            </Card>
        </ScreenStatusScrollView>
    )
}
