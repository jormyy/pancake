import { PressButton } from '@/components/Motion'
import { cx } from '@/lib/cx'
import styles from './DraftAdminBar.module.css'

export function DraftAdminBar({
    isPaused,
    showPause = true,
    showLabel = true,
    inline = false,
    disabled = false,
    onPause,
    onResume,
    onReset,
    onStop,
    className,
}: {
    isPaused: boolean
    showPause?: boolean
    showLabel?: boolean

    inline?: boolean
    disabled?: boolean
    onPause: () => void
    onResume: () => void
    onReset: () => void
    onStop: () => void
    className?: string
}) {
    return (
        <div className={cx(inline ? styles.adminInline : styles.adminBar, className)}>
            {showLabel ? <span className={styles.adminBarLabel}>Commissioner</span> : null}
            <div className={styles.adminBarBtns}>
                {showPause ? (
                    <PressButton
                        className={cx(styles.adminBtn, styles.adminBtnPause)}
                        disabled={disabled}
                        onClick={isPaused ? onResume : onPause}
                        aria-label={isPaused ? 'Resume draft' : 'Pause draft'}
                    >
                        <span className={cx(styles.adminBtnText, styles.adminBtnPauseText)}>{isPaused ? 'Resume' : 'Pause'}</span>
                    </PressButton>
                ) : null}
                <PressButton
                    className={cx(styles.adminBtn, styles.adminBtnReset)}
                    disabled={disabled}
                    onClick={onReset}
                    aria-label="Reset draft"
                >
                    <span className={cx(styles.adminBtnText, styles.adminBtnResetText)}>Reset</span>
                </PressButton>
                <PressButton
                    className={cx(styles.adminBtn, styles.adminBtnStop)}
                    disabled={disabled}
                    onClick={onStop}
                    aria-label="Stop draft"
                >
                    <span className={cx(styles.adminBtnText, styles.adminBtnStopText)}>Stop</span>
                </PressButton>
            </div>
        </div>
    )
}
