import { formatLeagueDateTime } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { useRef, useState } from 'react'
import { getPlayerTransactionHistory } from '@/lib/players'
import type { TransactionHistoryEntry } from '@/lib/players'
import styles from './TransactionHistory.module.css'

const PAGE_SIZE = 20

type Props = {
    playerId: string
    leagueId: string
    transactions: TransactionHistoryEntry[]
    showHeading?: boolean
}

export function TransactionHistory({ playerId, leagueId, transactions: initial, showHeading = true }: Props) {
    const timezone = useLeagueTimezone()
    // A refresh replaces the first array even when the same events still precede the next page.
    const resourceKey = JSON.stringify([leagueId, playerId, initial.map(entry => entry.id)])
    const firstPage = {
        key: resourceKey,
        extra: [] as TransactionHistoryEntry[],
        hasMore: initial.length === PAGE_SIZE,
        loading: false,
        failed: false,
    }
    const [resource, setResource] = useState(firstPage)
    const activeKey = useRef(resourceKey)
    const requestToken = useRef<{ key: string; token: symbol } | null>(null)
    activeKey.current = resourceKey
    const current = resource.key === resourceKey ? resource : firstPage
    const transactions = [...initial, ...current.extra]

    async function loadMore() {
        if (current.loading || requestToken.current?.key === resourceKey) return
        const token = Symbol('transaction-history-page')
        const requestKey = resourceKey
        requestToken.current = { key: requestKey, token }
        setResource({ ...current, loading: true, failed: false })
        let failed = false
        try {
            const next = await getPlayerTransactionHistory(
                playerId,
                leagueId,
                PAGE_SIZE,
                transactions.length,
            )
            if (activeKey.current !== requestKey) return
            setResource((latest) => latest.key === requestKey ? {
                ...latest,
                extra: [...latest.extra, ...next],
                hasMore: next.length === PAGE_SIZE,
                loading: false,
            } : latest)
        } catch {
            failed = true
        } finally {
            if (requestToken.current?.token === token) requestToken.current = null
            if (activeKey.current === requestKey) {
                setResource((latest) => latest.key === requestKey ? { ...latest, loading: false, failed } : latest)
            }
        }
    }

    if (transactions.length === 0) {
        return (
            <div className={styles.section}>
                {showHeading ? <span className={styles.heading} role="heading" aria-level={2}>League History</span> : null}
                <span className={styles.noData}>No transactions yet.</span>
            </div>
        )
    }

    return (
        <div className={styles.section}>
            {showHeading ? <span className={styles.heading} role="heading" aria-level={2}>League History</span> : null}
            {transactions.map((tx) => (
                <div key={tx.id} className={styles.row}>
                    <div className={styles.left}>
                        <span className={styles.label}>{tx.label}</span>
                        <span className={styles.team}>{tx.teamName}</span>
                    </div>
                    <span className={styles.date}>{formatLeagueDateTime(tx.occurredAt, timezone)}</span>
                </div>
            ))}
            {current.failed && <span role="alert" className={styles.team}>Could not load more history.</span>}
            {current.hasMore && (
                <button type="button" className={styles.loadMore} onClick={loadMore} disabled={current.loading} aria-busy={current.loading}>
                    <span className={styles.loadMoreText}>{current.loading ? 'Loading…' : current.failed ? 'Retry loading history' : 'Load More'}</span>
                </button>
            )}
        </div>
    )
}
