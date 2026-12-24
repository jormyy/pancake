import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors } from '@/constants/tokens'
import styles from './ErrorBanner.module.css'

type Props = {
    message?: string
    onRetry: () => void
}

export function ErrorBanner({ message = 'Failed to load. Tap to retry.', onRetry }: Props) {
    return (
        <button type="button" className={styles.banner} onClick={onRetry} aria-label={message} aria-live="polite">
            <MaterialIcons name="error-outline" size={18} color={colors.dangerDark} />
            <span className={styles.message}>{message}</span>
            <span className={styles.retry}>
                <span className={styles.retryLabel}>Retry</span>
            </span>
        </button>
    )
}
