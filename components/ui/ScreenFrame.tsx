import type { ReactNode, CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import styles from './ScreenFrame.module.css'

export function ScreenFrame({ children, style, className }: {
    children: ReactNode
    className?: string
    style?: CSSProperties
}) {
    return <div className={cx(styles.frame, className)} style={style}>{children}</div>
}
