import { memo } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import { formatStat } from '@/lib/format'
import styles from './StatCell.module.css'

type Props = {
    value?: number | string | null
    highlight?: boolean
    integer?: boolean
    variant?: 'table' | 'summary'
    numberOfLines?: number
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    accessibilityLabel?: string
    testID?: string
}

export const StatCell = memo(function StatCell({ value, highlight = false, integer = false, variant = 'table', numberOfLines, style, accessibilityLabel, testID }: Props) {
    const display = typeof value === 'string' ? value : value != null && integer ? String(Math.round(Number(value))) : formatStat(value)
    return <span aria-label={accessibilityLabel} data-testid={testID} style={domStyle(style)}
        className={cx(variant === 'summary' ? styles.summary : styles.table, highlight && styles.highlight, numberOfLines === 1 && styles.oneLine)}>{display}</span>
})
