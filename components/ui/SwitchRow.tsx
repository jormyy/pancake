import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'
import styles from './SwitchRow.module.css'

type Props = {
    accessibilityLabel: string
    value: boolean
    onValueChange: (value: boolean) => void
    disabled?: boolean
    children: ReactNode
    /** The space between the label and the switch, for callers still styled with React Native objects. */
    style?: { gap?: number }
}

/** A full-row switch: the row is the control, and the drawn switch is decoration. */
export function SwitchRow({ accessibilityLabel, value, onValueChange, disabled = false, children, style }: Props) {
    return (
        <button type="button" role="switch" aria-checked={value} aria-label={accessibilityLabel} disabled={disabled}
            className={styles.row} style={style?.gap != null ? { gap: style.gap } : undefined} onClick={() => onValueChange(!value)}>
            {children}
            <span className={cx(styles.switch, value && styles.on, disabled && styles.disabled)} aria-hidden>
                <span className={styles.track} />
                <span className={styles.thumb} />
            </span>
        </button>
    )
}
