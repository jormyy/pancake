import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './ScreenFrame.module.css'

export function ScreenFrame({ children, style, className }: {
    children: ReactNode
    className?: string
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
}) {
    return <div className={cx(styles.frame, className)} style={domStyle(style)}>{children}</div>
}
