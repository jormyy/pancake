import { View } from 'react-native'
import icon from '@/assets/images/icon.png'
import { colors, controlSize } from '@/constants/tokens'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/MaterialIcons') & typeof import('@/components/TeamLogo') & typeof import('@/components/Avatar')

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/ui/MaterialIcons')>('components/ui/MaterialIcons'),
        ...await loadBefore<typeof import('@/components/TeamLogo')>('components/TeamLogo'),
        ...await loadBefore<typeof import('@/components/Avatar')>('components/Avatar'),
    }),
    after: async () => ({ ...await import('@/components/ui/MaterialIcons'), ...await import('@/components/TeamLogo'), ...await import('@/components/Avatar') }),
    cases: [
        { name: 'icons', render: ({ default: MaterialIcons }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {(['close', 'arrow-back', 'expand-more', 'lock', 'refresh', 'star', 'style', 'swap-horiz'] as const).map((name, index) =>
                <MaterialIcons key={name} name={name} size={[12, 16, 20, 24][index % 4]} color={[colors.textPrimary, colors.primary, colors.textMuted][index % 3]} />)}
            <MaterialIcons name="search" size={18} color={colors.textMuted} style={{ marginRight: 12 }} />
            <MaterialIcons name="lock" size={controlSize.icon.sm} color={colors.textMuted} aria-hidden />
        </View> },
        { name: 'team-logos', render: ({ TeamLogo }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TeamLogo team="BOS" size={16} />
            <TeamLogo team="LAL" size={20} />
            <TeamLogo team=" gsw " size={28} />
            <TeamLogo team="FA" size={16} textStyle={{ fontSize: 12, lineHeight: 16, color: colors.textSecondary, fontWeight: '600' }} />
            <TeamLogo team="XYZ" size={16} fallback={false} />
            <TeamLogo team="A very long fallback team name" size={16} textStyle={{ fontSize: 12, lineHeight: 16, maxWidth: 80 }} />
        </View> },
        { name: 'avatar-initials', render: ({ Avatar }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Avatar name="Pancake Team" size={28} />
            <Avatar name="E2E Player" />
            <Avatar name="Long Name Here" size={44} color={colors.primaryLight} textColor={colors.primaryDark} />
            <Avatar name="Big" size={52} />
            <Avatar name="Profile Pic" size={controlSize.avatar.profile} color={colors.primary} textColor={colors.textWhite} />
        </View> },
        { name: 'avatar-image', render: ({ Avatar }) => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Avatar name="With Image" size={32} uri={icon} />
            <Avatar name="Broken" size={32} uri="/missing-avatar.png" />
        </View> },
    ],
}

export default suite
