import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui'
import { SectionBand } from '@/components/ui/SectionBand'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './TradeNeedsCard.module.css'

export function TradeNeedsCard({
    incoming,
    awaitingVote,
    outgoing,
    proposeDisabled,
    proposeLabel = 'Propose trade',
    onPropose,
}: {
    incoming: number
    awaitingVote: number
    outgoing: number
    proposeDisabled: boolean
    proposeLabel?: string
    onPropose: () => void
}) {
    const total = incoming + awaitingVote + outgoing
    const rows = [
        { key: 'incoming', count: incoming, label: incoming === 1 ? 'offer to answer' : 'offers to answer' },
        { key: 'vote', count: awaitingVote, label: awaitingVote === 1 ? 'trade awaiting your vote' : 'trades awaiting your vote' },
        { key: 'outgoing', count: outgoing, label: outgoing === 1 ? 'pending offer' : 'pending offers' },
    ].filter((row) => row.count > 0)

    return (
        <div className={styles.card}>
            <SectionBand
                label="Needs you now"
                detail={total > 0
                    ? <Badge size="count" variant="solid" label={total} color={colors.primary} textColor={colors.textWhite} />
                    : <span className={styles.clear}>All clear</span>}
            />
            {rows.length > 0 ? rows.map((row, index) => (
                <div key={row.key} className={cx(styles.row, index > 0 && styles.rowDivider)} aria-label={`${row.count} ${row.label}`}>
                    <span className={styles.count}>{row.count}</span>
                    <span className={styles.rowLabel}>{row.label}</span>
                </div>
            )) : (
                <div className={styles.empty}>
                    <span className={styles.emptyTitle}>All caught up</span>
                    <span className={styles.emptyCopy}>No offers are waiting on you. Start one any time.</span>
                </div>
            )}
            <div className={styles.action}>
                <Button
                    title={proposeLabel}
                    icon="swap-horiz"
                    size="lg"
                    fullWidth
                    onPress={onPropose}
                    disabled={proposeDisabled}
                    accessibilityLabel="Propose trade"
                />
            </div>
        </div>
    )
}
