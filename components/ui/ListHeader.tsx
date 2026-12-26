import type { ReactNode, CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import styles from './ListHeader.module.css'

type Props = {
    children?: ReactNode
    interactive?: boolean
    style?: CSSProperties
    testID?: string
    role?: string
    'aria-label'?: string
    accessibilityLabel?: string
}

export function ListHeader({ children, interactive = false, style, testID, role, accessibilityLabel, 'aria-label': ariaLabel }: Props) {
    return <div data-testid={testID} role={role} aria-label={ariaLabel ?? accessibilityLabel} className={cx(styles.row, interactive && styles.interactive)} style={style}>{children}</div>
}
