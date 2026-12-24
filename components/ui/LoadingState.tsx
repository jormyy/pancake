import { cx } from '@/lib/cx'
import styles from './LoadingState.module.css'

/** Skeleton cards shown while a screen's first read is in flight. */
export function LoadingState({ className }: { className?: string }) {
    return (
        <div className={cx(styles.wrap, className)} aria-busy="true">
            <div className={styles.card}>
                <div className={cx(styles.bar, styles.wide)} />
                <div className={cx(styles.bar, styles.mid)} />
                <div className={cx(styles.bar, styles.short)} />
            </div>
            <div className={styles.card}>
                <div className={cx(styles.bar, styles.full)} />
                <div className={cx(styles.bar, styles.mid)} />
            </div>
        </div>
    )
}
