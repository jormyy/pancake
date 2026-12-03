import { StyleSheet, Text, View } from 'react-native'
import { colors, fontWeight, radii, spacing, typeScale } from '@/constants/tokens'

export function injuryTagKind(status: string | null | undefined): 'out' | 'ir' | 'dtd' | null {
    const value = status?.trim().toLowerCase()
    if (value === 'out') return 'out'
    if (value === 'ir') return 'ir'
    if (value === 'day-to-day' || value === 'gtd' || value === 'dtd') return 'dtd'
    return null
}

const TAGS = {
    out: { text: 'OUT', label: 'Out', color: colors.injuryTagOut },
    ir: { text: 'IR', label: 'Injured reserve', color: colors.injuryTagOut },
    dtd: { text: 'DTD', label: 'Day-To-Day', color: colors.injuryTagDtd },
} as const

export function InjuryTag({ status, avatarSize }: { status: string | null | undefined; avatarSize: number }) {
    const kind = injuryTagKind(status)
    if (!kind) return null
    const tag = TAGS[kind]
    return (
        <View style={styles.anchor} pointerEvents="none">
            <Text testID="injury-tag" accessibilityLabel={tag.label}
                style={[styles.tag, avatarSize >= LARGE_AVATAR && styles.tagLarge, { backgroundColor: tag.color }]}>
                {tag.text}
            </Text>
        </View>
    )
}

const LARGE_AVATAR = 48

const styles = StyleSheet.create({
    anchor: { position: 'absolute', left: spacing.none, right: spacing.none, bottom: -spacing.xs, alignItems: 'center' },
    tag: { ...typeScale.micro, fontWeight: fontWeight.extrabold, color: colors.textWhite, paddingHorizontal: spacing.xxs, borderRadius: radii.sm, overflow: 'hidden' },
    tagLarge: { ...typeScale.caption, paddingHorizontal: spacing.xs },
})
