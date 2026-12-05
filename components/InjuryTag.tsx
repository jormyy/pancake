import { memo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, fontWeight, radii, spacing, typeScale } from '@/constants/tokens'

export function injuryTagKind(status: string | null | undefined): 'out' | 'ir' | 'dtd' | null {
    if (!status) return null
    const value = status.trim().toLowerCase()
    if (value === 'out') return 'out'
    if (value === 'ir') return 'ir'
    if (value === 'day-to-day' || value === 'gtd' || value === 'dtd') return 'dtd'
    return null
}

const LARGE_AVATAR = 48

const baseTag = { ...typeScale.micro, fontWeight: fontWeight.extrabold, color: colors.textWhite, paddingHorizontal: spacing.xxs, borderRadius: radii.sm, overflow: 'hidden' as const }
const largeTag = { ...baseTag, ...typeScale.caption, paddingHorizontal: spacing.xs }

const styles = StyleSheet.create({
    anchor: { position: 'absolute', left: spacing.none, right: spacing.none, bottom: -spacing.xs, alignItems: 'center' },
    out: { ...baseTag, backgroundColor: colors.injuryTagOut },
    outLarge: { ...largeTag, backgroundColor: colors.injuryTagOut },
    dtd: { ...baseTag, backgroundColor: colors.injuryTagDtd },
    dtdLarge: { ...largeTag, backgroundColor: colors.injuryTagDtd },
})

const TAGS = {
    out: { text: 'OUT', label: 'Out', style: styles.out, largeStyle: styles.outLarge },
    ir: { text: 'IR', label: 'Injured reserve', style: styles.out, largeStyle: styles.outLarge },
    dtd: { text: 'DTD', label: 'Day-To-Day', style: styles.dtd, largeStyle: styles.dtdLarge },
} as const

export const InjuryTag = memo(function InjuryTag({ status, avatarSize }: { status: string | null | undefined; avatarSize: number }) {
    const kind = injuryTagKind(status)
    if (!kind) return null
    const tag = TAGS[kind]
    return (
        <View style={styles.anchor} pointerEvents="none">
            <Text testID="injury-tag" accessibilityLabel={tag.label} style={avatarSize >= LARGE_AVATAR ? tag.largeStyle : tag.style}>
                {tag.text}
            </Text>
        </View>
    )
})
