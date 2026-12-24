import { cx } from '@/lib/cx'
import styles from './Spinner.module.css'

type Props = {
    color: string
    size?: 'small' | 'large' | number
    accessibilityLabel?: string
    className?: string
}

/** react-native-web's ActivityIndicator: a progressbar with a spinning arc. */
export function Spinner({ color, size = 'small', accessibilityLabel, className }: Props) {
    const dimension = typeof size === 'number' ? size : size === 'large' ? 36 : 20
    return (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={1} aria-label={accessibilityLabel} className={cx(styles.container, className)}>
            <div className={styles.indicator} style={{ width: dimension, height: dimension }}>
                <svg height="100%" viewBox="0 0 32 32" width="100%">
                    <circle cx="16" cy="16" fill="none" r="14" strokeWidth="4" style={{ stroke: color, opacity: 0.2 }} />
                    <circle cx="16" cy="16" fill="none" r="14" strokeWidth="4" style={{ stroke: color, strokeDasharray: 80, strokeDashoffset: 60 }} />
                </svg>
            </div>
        </div>
    )
}
