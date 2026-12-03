import { memo } from 'react'
import { Text, type TextProps, type TextStyle } from 'react-native'
import { componentTokens } from '@/constants/tokens'
import { formatStat } from '@/lib/format'

type Props = TextProps & {
    value?: number | string | null
    highlight?: boolean
    integer?: boolean
    variant?: 'table' | 'summary'
}

const TABLE_STYLE: TextStyle[] = [{ width: componentTokens.statCell.width }, componentTokens.statCell.text]
const TABLE_HIGHLIGHT_STYLE: TextStyle[] = [{ width: componentTokens.statCell.width }, componentTokens.statCell.text, componentTokens.statCell.highlight]
const SUMMARY_STYLE = componentTokens.statCell.summary
const SUMMARY_HIGHLIGHT_STYLE: TextStyle[] = [componentTokens.statCell.summary, componentTokens.statCell.highlight]

export const StatCell = memo(function StatCell({ value, highlight = false, integer = false, variant = 'table', style, ...props }: Props) {
    const display = typeof value === 'string' ? value : value != null && integer ? String(Math.round(Number(value))) : formatStat(value)
    const baseStyle = variant === 'summary'
        ? (highlight ? SUMMARY_HIGHLIGHT_STYLE : SUMMARY_STYLE)
        : (highlight ? TABLE_HIGHLIGHT_STYLE : TABLE_STYLE)
    return <Text {...props} style={style ? [baseStyle, style] : baseStyle}>{display}</Text>
})
