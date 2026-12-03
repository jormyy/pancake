import { View, Text, StyleSheet, type StyleProp, type ViewStyle, type TextStyle } from 'react-native'
import { colors, componentTokens, radii, spacing, textStyles } from '@/constants/tokens'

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
    style?: StyleProp<ViewStyle>
    textStyle?: StyleProp<TextStyle>
    maxWidth?: number
}

const SOLID_BG_CACHE = new Map<string, ViewStyle>()
const SOFT_BG_CACHE = new Map<string, StyleProp<ViewStyle>>()
const FG_COLOR_CACHE = new Map<string, TextStyle>()

function solidBg(color: string): ViewStyle {
    let v = SOLID_BG_CACHE.get(color)
    if (!v) { v = { backgroundColor: color }; SOLID_BG_CACHE.set(color, v) }
    return v
}

function softBg(color: string): StyleProp<ViewStyle> {
    let v = SOFT_BG_CACHE.get(color)
    if (!v) { v = [StyleSheet.absoluteFill, { backgroundColor: color, opacity: componentTokens.badge.tintOpacity }]; SOFT_BG_CACHE.set(color, v) }
    return v
}

function fgStyle(color: string): TextStyle {
    let v = FG_COLOR_CACHE.get(color)
    if (!v) { v = { color }; FG_COLOR_CACHE.set(color, v) }
    return v
}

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
        <View
            accessibilityLabel={accessibilityLabel}
            accessible={Boolean(accessibilityLabel)}
            style={[
                styles.badge,
                inline && styles.inline,
                size === 'compact' && styles.compact,
                inline && String(label ?? '').length === 1 && styles.inlineCircle,
                variant === 'solid' && solidBg(color),
                size === 'count' && styles.count,
                size === 'status' && componentTokens.badge.status,
                size === 'small' && componentTokens.badge.small,
                size === 'outlined' && componentTokens.badge.outlined,
                size === 'ownership' && styles.ownership,
                maxWidth ? { maxWidth } : undefined,
                style,
            ]}
        >

            {variant === 'soft' ? (
                <View style={softBg(color)} />
            ) : null}
            <Text style={[styles.text, inline && styles.inlineText, size === 'compact' && styles.compactText, (size === 'count' || size === 'small') && styles.countText, fgStyle(fg), textStyle]} numberOfLines={size === 'ownership' ? 1 : undefined}>
                {label}
            </Text>
        </View>
    )
}

const styles = StyleSheet.create({
    badge: {
        ...componentTokens.badge.standard,
        borderCurve: 'continuous',
        overflow: 'hidden',
    },
    compact: { minHeight: compactBadgeTokens.minHeight, paddingHorizontal: compactBadgeTokens.paddingHorizontal, paddingVertical: compactBadgeTokens.paddingVertical, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
    compactText: { fontSize: compactBadgeTokens.fontSize, lineHeight: compactBadgeTokens.lineHeight },
    inline: { ...componentTokens.badge.inline, justifyContent: 'center', flexShrink: 0 },
    inlineCircle: { minWidth: componentTokens.badge.inline.minHeight, paddingHorizontal: spacing.none, borderRadius: radii.full, alignItems: 'center' },
    ownership: { minHeight: componentTokens.badge.ownership.minHeight, paddingHorizontal: componentTokens.badge.ownership.paddingHorizontal, paddingVertical: componentTokens.badge.ownership.paddingVertical, borderRadius: componentTokens.badge.ownership.borderRadius, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
    count: { ...componentTokens.badge.count, justifyContent: 'center', alignItems: 'center' },
    countText: { ...componentTokens.badge.countLabel },
    inlineText: { lineHeight: textStyles.meta.lineHeight },
    text: {
        ...componentTokens.badge.label,
    },
})
