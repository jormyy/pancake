import { sessionOwner } from '@/lib/session-cache-registry'
import { useSyncExternalStore } from 'react'
import { mutationBadgeSnapshot, subscribeMutations } from '@/lib/cache/mutation-queue'
import styles from './PendingMutationBadge.module.css'

export function PendingMutationBadge({ rowId }: { rowId: string }) {
    const pending = useSyncExternalStore(subscribeMutations, mutationBadgeSnapshot, mutationBadgeSnapshot)
    const owner = sessionOwner()
    const selected = pending.filter(job => job.accountId === owner && job.rowIds.includes(rowId))
    if (!selected.length) return null
    return <span className={styles.meta}>{selected.some(job => job.status === 'failed' && job.permanent) ? 'Action failed' : selected.some(job => job.status === 'failed') ? 'Pending · Retry needed' : 'Pending'}</span>
}
