import { useLeagueContext } from '@/contexts/league-context'
import { ErrorBanner } from '@/components/ui'
import styles from './LeagueAccessNotice.module.css'

export function LeagueAccessNotice() {
    const { memberships, membershipError, online, refresh } = useLeagueContext()
    if (memberships.length === 0 || (online && !membershipError)) return null
    return (
        <div className={styles.overlay} role="status" aria-live="polite">
            {online ? <ErrorBanner message="League access could not be checked. Tap to retry." onRetry={() => { void refresh() }} /> : (
                <div className={styles.notice}>
                    <span className={styles.text}>Offline · showing saved data</span>
                </div>
            )}
        </div>
    )
}
