import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { usePendingMutations } from '@/hooks/use-pending-mutations'
import { cx } from '@/lib/cx'
import styles from './OfflineMutationNotice.module.css'

export function OfflineMutationNotice() {
    const { user } = useAuth()
    const { currentLeague, memberships } = useLeagueContext()
    const { pending, failed, retry, discard } = usePendingMutations(user?.id, currentLeague?.id)
    const [actionError, setActionError] = useState<string | null>(null)
    const failedId = failed?.id ?? null

    useEffect(() => { setActionError(null) }, [failedId])

    if (!failed && !pending.length) return null

    if (!failed) {
        return (
            <div className={styles.notice} role="status" aria-live="polite">
                <span className={styles.meta}>{`${pending.length} action${pending.length === 1 ? '' : 's'} pending`}</span>
            </div>
        )
    }

    const matchedLeagueName = failed.leagueId
        ? memberships.find(membership => membership.leagues.id === failed.leagueId)?.leagues.name ?? null
        : null
    const otherLeagueName = failed.leagueId && failed.leagueId !== currentLeague?.id
        ? matchedLeagueName ?? (currentLeague?.id ? 'another league' : null)
        : null
    const headline = otherLeagueName
        ? failed.permanent
            ? `Saved action in ${otherLeagueName} could not be completed.`
            : `Saved action in ${otherLeagueName} needs another try.`
        : failed.permanent
            ? 'Your saved action could not be completed.'
            : 'Your action is saved. It needs another try.'
    const otherPendingCount = pending.filter(job => job.status === 'pending').length

    const runAction = (action: () => void) => {
        setActionError(null)
        try {
            action()
        } catch (error) {
            setActionError(error instanceof Error ? error.message : 'Could not update saved action.')
        }
    }

    return (
        <div className={cx(styles.notice, styles.failed)} role="status" aria-live="polite">
            <span className={styles.headline}>{headline}</span>
            {failed.error ? <span className={styles.detail}>{failed.error}</span> : null}
            {actionError ? <span className={styles.headline}>{actionError}</span> : null}
            {otherPendingCount > 0 ? (
                <span className={styles.meta}>{`${otherPendingCount} action${otherPendingCount === 1 ? '' : 's'} pending`}</span>
            ) : null}
            <div className={styles.actions}>
                {!failed.permanent ? (
                    <Button
                        size="sm"
                        variant="outline"
                        title="Retry"
                        accessibilityLabel="Retry saved action"
                        onPress={() => runAction(() => retry(failed.id))}
                    />
                ) : null}
                <Button
                    size="sm"
                    variant={failed.permanent ? 'danger' : 'secondary'}
                    title="Discard"
                    accessibilityLabel="Discard saved action"
                    onPress={() => runAction(() => discard(failed.id))}
                />
            </div>
        </div>
    )
}
