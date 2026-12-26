import { Button } from '@/components/ui/Button'
import styles from './RosterHoldWarning.module.css'
import type { RosterHoldConflict } from '@/lib/waivers'

export function RosterHoldWarning({
    conflicts,
    onPickDrop,
    onUndoAcceptance,
    undoingTradeId = null,
    notice = null,
    'data-testid': testId = 'roster-hold-warning',
}: {
    conflicts: RosterHoldConflict[]
    onPickDrop?: () => void
    onUndoAcceptance?: (conflict: RosterHoldConflict) => void
    undoingTradeId?: string | null
    notice?: string | null
    'data-testid'?: string
}) {
    if (conflicts.length === 0 && !notice) return null
    return (
        <div className={styles.stack}>
            {notice ? (
                <div className={styles.noticeCard} aria-live="polite" role="status" data-testid={`${testId}-notice`}>
                    <span className={styles.noticeText}>{notice}</span>
                </div>
            ) : null}
            {conflicts.length > 0 ? (
                <div className={styles.card} aria-live="polite" role="status" data-testid={testId}>
                    {conflicts.map((conflict) => (
                        <div key={conflict.tradeId} className={styles.conflict}>
                            <span className={styles.message}>{conflict.message}</span>
                            <div className={styles.actions}>
                                {onPickDrop ? (
                                    <Button title="Pick a drop" size="sm" variant="secondary" onClick={onPickDrop}
                                        aria-label="Pick a drop for this pickup" />
                                ) : null}
                                {conflict.canWithdraw && onUndoAcceptance ? (
                                    <Button title="Undo acceptance" size="sm" variant="secondary"
                                        onClick={() => onUndoAcceptance(conflict)}
                                        loading={undoingTradeId === conflict.tradeId}
                                        disabled={undoingTradeId !== null}
                                        aria-label={`Undo acceptance of the trade with ${conflict.partnerTeamNames.join(', ')}`} />
                                ) : null}
                            </div>
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    )
}
