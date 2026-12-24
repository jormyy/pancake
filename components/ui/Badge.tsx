import { colors, componentTokens, spacing, textStyles } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './Badge.module.css'

export const compactBadgeTokens = {
    minHeight: textStyles.tableHeader.lineHeight,
    paddingHorizontal: spacing.xxs,
    paddingVertical: spacing.none,
    fontSize: 9,
    lineHeight: textStyles.tableHeader.lineHeight,
}

type Variant = 'solid' | 'soft'

type Props = {
    label: string | number | undefined
    accessibilityLabel?: string
    color?: string
    textColor?: string
    variant?: Variant
    inline?: boolean
    size?: 'compact' | 'standard' | 'inline' | 'count' | 'status' | 'ownership' | 'small' | 'outlined'
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    textStyle?: Parameters<typeof domStyle>[0]
    maxWidth?: number
}

const compactText = { fontSize: compactBadgeTokens.fontSize, lineHeight: `${compactBadgeTokens.lineHeight}px` }

export function Badge({
    label,
    accessibilityLabel,
    color = colors.bgMuted,
    textColor,
    variant = 'soft',
    maxWidth,
    inline = false,
    size,
    style,
    textStyle,
}: Props) {
    inline = size ? size === 'inline' : inline
    const fg = textColor ?? (variant === 'solid' ? colors.textWhite : color)

    return (
        <div
            aria-label={accessibilityLabel}
            className={cx(
                styles.badge,
                inline && styles.inline,
                size === 'compact' && styles.compact,
                inline && String(label ?? '').length === 1 && styles.inlineCircle,
                size === 'count' && styles.count,
                size === 'status' && styles.status,
                size === 'small' && styles.small,
                size === 'outlined' && styles.outlined,
                size === 'ownership' && styles.ownership,
            )}
            style={{ ...(variant === 'solid' ? { backgroundColor: color } : null), ...(maxWidth ? { maxWidth } : null), ...domStyle(style) }}
        >
            {variant === 'soft' ? (
                <span className={styles.tint} style={{ backgroundColor: color, opacity: componentTokens.badge.tintOpacity }} />
            ) : null}
            <span
                className={cx(styles.text, inline && styles.inlineText, (size === 'count' || size === 'small') && styles.countText, size === 'ownership' && styles.oneLine)}
                style={{ ...(size === 'compact' ? compactText : null), color: fg, ...domStyle(textStyle) }}
            >
                {label}
            </span>
        </div>
    )
}
