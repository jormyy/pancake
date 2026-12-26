import type { ReactNode, CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import styles from './ListHeader.module.css'

type Props = {
    children?: ReactNode
    interactive?: boolean
    style?: CSSProperties
    'data-testid'?: string
    role?: string
    'aria-label'?: string
}

export function ListHeader({ children, interactive = false, style, 'data-testid': testId, role, 'aria-label': ariaLabel }: Props) {
    return <div data-testid={testId} role={role} aria-label={ariaLabel} className={cx(styles.row, interactive && styles.interactive)} style={style}>{children}</div>
}
