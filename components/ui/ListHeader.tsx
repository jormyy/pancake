import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './ListHeader.module.css'

type Props = {
    children?: ReactNode
    interactive?: boolean
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    testID?: string
    role?: string
    'aria-label'?: string
    accessibilityLabel?: string
}

export function ListHeader({ children, interactive = false, style, testID, role, accessibilityLabel, 'aria-label': ariaLabel }: Props) {
    return <div data-testid={testID} role={role} aria-label={ariaLabel ?? accessibilityLabel} className={cx(styles.row, interactive && styles.interactive)} style={domStyle(style)}>{children}</div>
}
