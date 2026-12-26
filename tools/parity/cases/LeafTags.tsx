import { Text, typeStyle, View } from '../layout'
import { componentTokens, colors, textStyles } from '@/constants/tokens'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Badge') & typeof import('@/components/PosTag') & typeof import('@/components/InjuryTag')
    & typeof import('@/components/PickSlotText') & typeof import('@/components/ItemSeparator')

const load = async (): Promise<Module> => ({
    ...await loadBefore<typeof import('@/components/ui/Badge')>('components/ui/Badge'),
    ...await loadBefore<typeof import('@/components/PosTag')>('components/PosTag'),
    ...await loadBefore<typeof import('@/components/InjuryTag')>('components/InjuryTag'),
    ...await loadBefore<typeof import('@/components/PickSlotText')>('components/PickSlotText'),
    ...await loadBefore<typeof import('@/components/ItemSeparator')>('components/ItemSeparator'),
})

const row = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const }
const avatar = (size: number) => ({ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.bgMuted })

const suite: ParitySuite<Module> = {
    before: load,
    after: async () => ({
        ...await import('@/components/ui/Badge'), ...await import('@/components/PosTag'), ...await import('@/components/InjuryTag'),
        ...await import('@/components/PickSlotText'), ...await import('@/components/ItemSeparator'),
    }),
    cases: [
        { name: 'badge-sizes', render: ({ Badge }) => <View style={row}>
            <Badge label="Default" />
            <Badge label="Soft" color={colors.primary} />
            <Badge label="Solid" variant="solid" color={colors.primary} />
            <Badge label="R" inline color={colors.primary} />
            <Badge label="Yr 4" size="inline" color={colors.primary} />
            <Badge label="DTD" size="compact" variant="solid" color={colors.warning} accessibilityLabel="Day-To-Day" />
            <Badge label={12} size="count" variant="solid" color={colors.primary} />
            <Badge label={3} size="count" variant="solid" color={colors.bgCard} textColor={colors.textSecondary} />
            <Badge label="Accepted" size="status" variant="solid" color={colors.successLight} textColor={colors.successDark} />
            <Badge label="You" size="small" variant="solid" color={colors.primary} />
            <Badge label="Drafting" size="outlined" variant="solid" color={colors.bgSubtle} textColor={colors.textSecondary} />
            <Badge label="Rostered by a very long team name" size="ownership" variant="solid" color={colors.bgMuted} textColor={colors.textSecondary} style={{ width: componentTokens.badge.ownership.width }} />
            <Badge label="Max" maxWidth={40} />
        </View> },
        { name: 'badge-native-styles', render: ({ Badge }) => <View style={row}>
            <Badge size="outlined" variant="solid" label="FINAL" color={colors.primaryLight} textColor={colors.primaryDark}
                style={{ paddingBlock: componentTokens.badge.outlinedCompact.paddingVertical, borderColor: colors.primary }}
                textStyle={{ letterSpacing: componentTokens.badge.scoreLetterSpacing, ...typeStyle(componentTokens.badge.countLabel) }} />
            <Badge size="count" variant="solid" label={0} color={colors.primary} style={{ minWidth: 20 }} />
            <Badge size="count" variant="solid" label={undefined} color={colors.primary} style={{ minWidth: 20, opacity: 0 }} />
            <Badge label="Pad" style={{ paddingInline: 20, paddingLeft: 4 }} />
        </View> },
        { name: 'pos-tags', render: ({ PosTag }) => <View style={row}>{['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL', 'BE', 'IR', 'TX'].map((p) => <PosTag key={p} position={p} />)}</View> },
        { name: 'injury-tags', render: ({ InjuryTag }) => <View style={{ ...row, gap: 20, paddingBottom: 12 }}>
            {(['Out', 'IR', 'Day-To-Day', 'GTD', 'Probable'] as const).map((status) => <View key={status} style={avatar(32)}><InjuryTag status={status} avatarSize={32} /></View>)}
            {(['Out', 'DTD'] as const).map((status) => <View key={status} style={avatar(52)}><InjuryTag status={status} avatarSize={52} /></View>)}
        </View> },
        { name: 'pick-slot', render: ({ pickSlotText }) => <View style={{ gap: 6 }}>
            <Text style={typeStyle(textStyles.rowTitle)}>2026 Round 1{pickSlotText({ round: 1, draftSlot: 4 })}</Text>
            <Text style={typeStyle(textStyles.body)}>2027 Round 2{pickSlotText({ round: 2, projectedSlot: 11 }, ' · ')}</Text>
            <Text style={typeStyle(textStyles.body)}>No slot{pickSlotText({ round: 1 })}</Text>
        </View> },
        { name: 'separator', render: ({ ItemSeparator }) => <View style={{ paddingBlock: 8 }}><Text>Above</Text><ItemSeparator /><Text>Below</Text></View> },
    ],
}

export default suite
