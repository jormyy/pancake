import type { ComponentProps } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Avatar } from '@/components/Avatar'
import { playerHeadshotUrl } from '@/lib/format'
import { playerIsBirthdayToday } from '@/lib/player-context'
import { colors, controlSize, radii, spacing, typeScale } from '@/constants/tokens'

type Props = Omit<ComponentProps<typeof Avatar>, 'uri'> & { nbaId?: string | null; birthdate?: string | null }

export function PlayerAvatar({ nbaId, birthdate, size, ...props }: Props) {
    const uri = nbaId && /^\d{3,10}$/.test(nbaId) ? playerHeadshotUrl(nbaId) : null
    const birthday = playerIsBirthdayToday(birthdate)
    const resolvedSize = size ?? controlSize.avatar.lg
    const badgeSize = resolvedSize >= controlSize.avatar.lg ? controlSize.badge.height + spacing.xxs : controlSize.badge.height
    return <View style={styles.wrap}>
        <Avatar {...props} size={size} uri={uri} />
        {birthday ? <View accessible accessibilityLabel={`${props.name}'s birthday today`} pointerEvents="none" style={[styles.badge, { width: badgeSize, height: badgeSize, borderRadius: badgeSize / 2 }]}>
            <Text style={styles.cake}>🎂</Text>
        </View> : null}
    </View>
}

const styles = StyleSheet.create({
    wrap: { flexShrink: 0 },
    badge: { position: 'absolute', right: -spacing.xs, top: -spacing.xs, alignItems: 'center', justifyContent: 'center', borderRadius: radii.full, backgroundColor: colors.warningDark },
    cake: { ...typeScale.micro },
})
