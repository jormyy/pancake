import { useFittedText } from '@/components/ui/useFittedText'
import { ListHeader } from '@/components/ui/ListHeader'
import { Sheet } from '@/components/ui/Sheet'
import { Avatar } from '@/components/Avatar'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './ScoreBreakdownSheet.module.css'
import type { LiveStatLine } from '@/lib/games'
import type { LineupPlayer } from '@/lib/lineup'
import { formatPoints, playerHeadshotUrl, shortName } from '@/lib/format'
import { scoreBreakdown, type BreakdownRow } from '@/lib/score-breakdown'
import { computeLiveFantasyPoints } from '@/lib/scoring'

const TABLE_HEADER = { paddingInline: spacing.md }

type Side = {
    player: LineupPlayer | null
    stats?: LiveStatLine
}

function signedPoints(value: number | null): string {
    if (value == null) return '–'
    const rounded = formatPoints(value)
    if (rounded === '0') return '0'
    return `${value > 0 ? '+' : ''}${rounded}`
}

function sideTotal(side: Side, settings: Record<string, number>): number | null {
    if (!side.player || !side.stats || side.stats.didNotPlay) return null
    return computeLiveFantasyPoints(side.stats, settings)
}

function sideStatus(side: Side): string {
    if (!side.player) return 'Empty slot'
    if (!side.stats) return 'No stats yet'
    if (side.stats.didNotPlay) return 'Did not play'
    return side.stats.minutesPlayed != null ? `${side.stats.minutesPlayed} min` : 'Played'
}

function PlayerHead({ side, total, align }: { side: Side; total: number | null; align: 'left' | 'right' }) {
    const nameRef = useFittedText(side.player ? shortName(side.player.displayName) : '')
    const right = align === 'right'
    return (
        <div className={right ? styles.headRight : styles.head}>
            {side.player ? (
                <Avatar
                    name={side.player.displayName}
                    uri={playerHeadshotUrl(side.player.nbaId && /^\d+$/.test(side.player.nbaId) ? side.player.nbaId : null) ?? undefined}
                    color={colors.bgMuted}
                    textColor={colors.textSecondary}
                    size={controlSize.avatar.md}
                />
            ) : null}
            <span ref={nameRef} className={cx(styles.name, right && styles.textRight)}>
                {side.player ? shortName(side.player.displayName) : '—'}
            </span>
            <span className={cx(styles.status, right && styles.textRight)}>{sideStatus(side)}</span>
            {side.stats?.source ? <span className={cx(styles.status, right && styles.textRight)}>
                {side.stats.source === 'nba' ? 'NBA' : 'ESPN'}{side.stats.onCourt ? ' · On court' : ''}
            </span> : null}
            {total != null ? <span data-testid="score-breakdown-total" className={cx(styles.total, right && styles.textRight)}>{formatPoints(total)}</span> : null}
        </div>
    )
}

function rowFor(rows: BreakdownRow[], key: string) {
    return rows.find((row) => row.key === key)
}

export function ScoreBreakdownSheet({
    visible,
    onClose,
    slotType,
    mine,
    theirs,
    settings,
}: {
    visible: boolean
    onClose: () => void
    slotType: string
    mine: Side
    theirs: Side
    settings: Record<string, number>
}) {
    const myRows = scoreBreakdown(mine.player ? mine.stats : undefined, settings)
    const theirRows = scoreBreakdown(theirs.player ? theirs.stats : undefined, settings)
    const rulesOnly = sideTotal(mine, settings) === null && sideTotal(theirs, settings) === null

    return (
        <Sheet visible={visible} onClose={onClose} title={`${slotType} slot · Score breakdown`}>
            {rulesOnly ? null : <div className={styles.heads}>
                <PlayerHead side={mine} total={sideTotal(mine, settings)} align="left" />
                <PlayerHead side={theirs} total={sideTotal(theirs, settings)} align="right" />
            </div>}
            {rulesOnly ? <div className={styles.table} aria-label="Scoring rules">
                {myRows.map(row => <div key={row.key} className={styles.ruleRow}>
                    <span className={styles.label}>{row.label}</span>
                    <span className={styles.weight}>{`${row.weight > 0 ? '+' : ''}${row.weight} each`}</span>
                </div>)}
            </div> : <div className={styles.table} role="table" aria-label="Points by stat">
                <ListHeader style={TABLE_HEADER} role="row">
                    <span className={styles.headCellNum} role="columnheader">Stat</span>
                    <span className={styles.headCellNum} role="columnheader">FP</span>
                    <span className={styles.headCellLabel} role="columnheader">Category</span>
                    <span className={styles.headCellNum} role="columnheader">FP</span>
                    <span className={styles.headCellNum} role="columnheader">Stat</span>
                </ListHeader>
                {myRows.map((row) => {
                    const theirRow = rowFor(theirRows, row.key)
                    return (
                        <div key={row.key} className={styles.tableRow} role="row">
                            <span className={styles.cell}>{row.count ?? '–'}</span>
                            <span className={cx(styles.pointsCell, (row.points ?? 0) < 0 && styles.negative)}>
                                {signedPoints(row.points)}
                            </span>
                            <div className={styles.labelCell}>
                                <span className={cx(styles.label, styles.oneLine)}>{row.label}</span>
                                <span className={styles.weight}>{`${row.weight > 0 ? '+' : ''}${row.weight} each`}</span>
                            </div>
                            <span className={cx(styles.pointsCell, (theirRow?.points ?? 0) < 0 && styles.negative)}>
                                {signedPoints(theirRow?.points ?? null)}
                            </span>
                            <span className={styles.cell}>{theirRow?.count ?? '–'}</span>
                        </div>
                    )
                })}
            </div>}
        </Sheet>
    )
}
