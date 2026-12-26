import { memo, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import { formatStat } from '@/lib/format'
import styles from './StatCell.module.css'

type Props = {
    value?: number | string | null
    highlight?: boolean
    integer?: boolean
    variant?: 'table' | 'summary'
    numberOfLines?: number
    style?: CSSProperties
    'aria-label'?: string
    'data-testid'?: string
}

export const StatCell = memo(function StatCell({ value, highlight = false, integer = false, variant = 'table', numberOfLines, style, 'aria-label': ariaLabel, 'data-testid': testId }: Props) {
    const display = typeof value === 'string' ? value : value != null && integer ? String(Math.round(Number(value))) : formatStat(value)
    return <span aria-label={ariaLabel} data-testid={testId} style={style}
        className={cx(variant === 'summary' ? styles.summary : styles.table, highlight && styles.highlight, numberOfLines === 1 && styles.oneLine)}>{display}</span>
})
