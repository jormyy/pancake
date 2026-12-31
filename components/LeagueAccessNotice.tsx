import { useRef } from 'react'
import { useMeasuredHeightVar } from '@/hooks/use-measured-height-var'
import { useLeagueContext } from '@/contexts/league-context'
import { ErrorBanner } from '@/components/ui'
import styles from './LeagueAccessNotice.module.css'

export function LeagueAccessNotice() {
    const { memberships, membershipError, online, refresh } = useLeagueContext()
    const overlay = useRef<HTMLDivElement>(null)
    const visible = memberships.length > 0 && (!online || !!membershipError)
    useMeasuredHeightVar(overlay, '--pancake-league-notice-height', visible)
    if (!visible) return null
    return (
        <div ref={overlay} className={styles.overlay} role="status" aria-live="polite">
            {online ? <ErrorBanner message="League access could not be checked. Tap to retry." onRetry={() => { void refresh() }} /> : (
                <div className={styles.notice}>
                    <span className={styles.text}>Offline · showing saved data</span>
                </div>
            )}
        </div>
    )
}
