import { sessionOwner } from '@/lib/session-cache-registry'
import { usePendingMutations } from '@/hooks/use-pending-mutations'
import styles from './PendingMutationBadge.module.css'

export function PendingMutationBadge({ rowId }: { rowId: string }) {
    const { pending } = usePendingMutations(sessionOwner())
    const selected = pending.filter(job => job.rowIds.includes(rowId))
    if (!selected.length) return null
    return <span className={styles.meta}>{selected.some(job => job.status === 'failed' && job.permanent) ? 'Action failed' : selected.some(job => job.status === 'failed') ? 'Pending · Retry needed' : 'Pending'}</span>
}
