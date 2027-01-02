import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui'
import { SectionBand } from '@/components/ui/SectionBand'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { OfferCounts } from '@/lib/trade-offers'
import styles from './TradeNeedsCard.module.css'

export function TradeNeedsCard({
    counts,
    memberVote = false,
    saved = false,
    checking = false,
    proposeDisabled,
    proposeLabel = 'Propose trade',
    onPropose,
}: {
    counts?: OfferCounts
    memberVote?: boolean
    saved?: boolean
    checking?: boolean
    proposeDisabled: boolean
    proposeLabel?: string
    onPropose: () => void
}) {
    const rows = counts ? [
        { count: counts.incoming, label: counts.incoming === 1 ? 'offer to answer' : 'offers to answer' },
        { count: counts.vetoes, label: memberVote ? (counts.vetoes === 1 ? 'trade to vote on' : 'trades to vote on')
            : counts.vetoes === 1 ? 'veto available' : 'vetoes available' },
        { count: counts.fixes, label: counts.fixes === 1 ? 'roster fix' : 'roster fixes' },
    ].filter(row => row.count > 0) : []
    const total = rows.reduce((sum, row) => sum + row.count, 0)
    const known = counts && [counts.incoming, counts.vetoes, counts.fixes, counts.waiting, counts.review]
        .every(count => Number.isInteger(count) && count >= 0)
    const confirmed = known && !saved && !checking && !total
    const clear = confirmed && (counts.waiting > 0 || counts.review > 0)
    const title = checking && !total ? 'Checking offers…'
        : !known ? 'Decision totals unavailable.'
        : saved ? 'Saved decisions'
        : confirmed && !clear ? 'No open offers' : 'Needs you now'
    const announcement = [title, clear ? 'All clear' : null, ...rows.map(row => `${row.count} ${row.label}`),
        counts?.waiting ? `${counts.waiting} waiting on others` : null].filter(Boolean).join('. ')
    return (
        <div className={styles.card}>
            <span className={styles.spoken} role="status" aria-atomic="true">{announcement}</span>
            <SectionBand label={title} labelStyle={{ whiteSpace: 'normal', lineHeight: 'normal', color: colors.textSecondary }}
                aria-label={clear ? `${title}, All clear` : total ? `${title}, ${total}` : title}
                detail={total && !saved ? <Badge size="count" variant="solid" label={total} color={colors.primary} textColor={colors.textWhite} />
                    : clear ? <span className={styles.clear}>All clear</span> : null} />
            {rows.map((row, index) => (
                <div key={row.label} className={cx(styles.row, index > 0 && styles.rowDivider)} role="group" aria-label={`${row.count} ${row.label}`}>
                    <span className={styles.count}>{row.count}</span>
                    <span className={styles.rowLabel}>{row.label}</span>
                </div>
            ))}
            <div className={styles.action}>
                <Button title={proposeLabel} icon="swap-horiz" size="lg" fullWidth onClick={onPropose}
                    disabled={proposeDisabled} aria-label="Propose trade" />
            </div>
        </div>
    )
}
