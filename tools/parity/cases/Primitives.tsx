import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { colors, textStyles } from '@/constants/tokens'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/lineup/IrNotices') & {
    Spinner: (props: { color: string; size?: 'small' | 'large' | number }) => React.ReactNode
    Scroll: (props: { children: React.ReactNode }) => React.ReactNode
}

const notices = [
    { playerId: 'a', playerName: 'E2E Player001', reason: 'no_open_ir_slot' },
    { playerId: 'b', playerName: 'E2E Player002', reason: 'injury_cleared' },
] as never

const rows = Array.from({ length: 12 }, (_, index) => <Text key={index} style={[textStyles.body, { paddingVertical: 6 }]}>Row {index + 1}</Text>)

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/lineup/IrNotices')>('components/lineup/IrNotices'),
        Spinner: ({ color, size }) => <ActivityIndicator color={color} size={size} />,
        Scroll: ({ children }) => <ScrollView style={{ height: 120 }} contentContainerStyle={{ padding: 8, gap: 4 }}>{children}</ScrollView>,
    }),
    after: async () => {
        const { Spinner } = await import('@/components/ui/Spinner')
        const { ScrollArea } = await import('@/components/ui/ScrollArea')
        return {
            ...await import('@/components/lineup/IrNotices'),
            Spinner: ({ color, size }) => <Spinner color={color} size={size} />,
            Scroll: ({ children }) => <ScrollArea style={{ height: 120 }} contentStyle={{ padding: 8, gap: 4 }}>{children}</ScrollArea>,
        }
    },
    cases: [
        { name: 'ir-notices', render: ({ IrNotices }) => <IrNotices notices={notices} /> },
        { name: 'spinners', render: ({ Spinner }) => <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Spinner color={colors.primary} /><Spinner color={colors.textMuted} size="large" /><Spinner color={colors.success} size={12} />
        </View> },
        { name: 'scroll-area', render: ({ Scroll }) => <View style={{ height: 120 }}><Scroll>{rows}</Scroll></View> },
    ],
}

export default suite
