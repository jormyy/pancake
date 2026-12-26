import { colors, shadows, textStyles } from '@/constants/tokens'
import { Text, typeStyle, View } from '../layout'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Card') & typeof import('@/components/ui/SectionBand') & typeof import('@/components/ui/ListHeader') & typeof import('@/components/ui/StatCell')

const body = <Text style={typeStyle(textStyles.body)}>Card body text</Text>
const detail = <Text style={{ ...typeStyle(textStyles.meta), color: colors.primaryDark }}>5/10 · today</Text>

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/ui/Card')>('components/ui/Card'),
        ...await loadBefore<typeof import('@/components/ui/SectionBand')>('components/ui/SectionBand'),
        ...await loadBefore<typeof import('@/components/ui/ListHeader')>('components/ui/ListHeader'),
        ...await loadBefore<typeof import('@/components/ui/StatCell')>('components/ui/StatCell'),
    }),
    after: async () => ({
        ...await import('@/components/ui/Card'), ...await import('@/components/ui/SectionBand'),
        ...await import('@/components/ui/ListHeader'), ...await import('@/components/ui/StatCell'),
    }),
    cases: [
        { name: 'cards', render: ({ Card }) => <View style={{ gap: 12, padding: 12 }}>
            <Card>{body}</Card>
            <Card elevated="none" padding="none" radius="md">{body}</Card>
            <Card elevated="md" surface="muted" bordered={false}>{body}</Card>
            <Card elevated="lg" surface="subtle" padding={6} radius="sm">{body}</Card>
            <Card surface="screen" elevated="none" style={{ paddingInline: 24, marginInline: 8, gap: 4 }}>{body}{body}</Card>
            <Card onPress={() => {}} accessibilityLabel="Open card">{body}</Card>
            <Card elevated="none" style={{ borderColor: colors.primary, boxShadow: shadows.sm }}>{body}</Card>
        </View> },
        { name: 'section-bands', render: ({ SectionBand }) => <View style={{ gap: 8 }}>
            <SectionBand label="Starters" detail={detail} />
            <SectionBand label="Starters" tone="starters" />
            <SectionBand label="Taxi squad" tone="taxi" detail={detail} />
            <SectionBand label="Matchup" variant="matchup" detail={detail} />
            <SectionBand label="Auto-set" variant="action" detail={detail} />
            <SectionBand label="Plain label" variant="plain" />
            <SectionBand label="Decorative" decorative />
            <SectionBand label="A very long section label that has to be cut to one line before the detail" detail={detail} />
            <SectionBand label="Styled" style={{ paddingInline: 4 }} labelStyle={{ color: colors.primary }} />
        </View> },
        { name: 'list-headers', render: ({ ListHeader }) => <View style={{ gap: 8 }}>
            <ListHeader><Text style={typeStyle(textStyles.tableHeader)}>Player</Text></ListHeader>
            <ListHeader interactive style={{ gap: 12, paddingInline: 20 }}><Text style={typeStyle(textStyles.tableHeader)}>FP</Text><Text style={typeStyle(textStyles.tableHeader)}>MIN</Text></ListHeader>
        </View> },
        { name: 'stat-cells', render: ({ StatCell }) => <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row' }}><StatCell value={42.2} /><StatCell value={null} /><StatCell value={0} /><StatCell value={12.6} integer /><StatCell value="DNP" /><StatCell value={30.5} highlight /></View>
            <View style={{ flexDirection: 'row' }}>{[[42.2, true], [7, false], [30, false]].map(([value, lead], index) =>
                <View key={index} style={{ flexBasis: '33%', maxWidth: '33%', alignItems: 'center' }}><StatCell variant="summary" value={value as number} highlight={lead as boolean} /></View>)}</View>
            <View style={{ flexDirection: 'row', overflow: 'hidden' }}>{Array.from({ length: 10 }, (_, index) => <StatCell key={index} value={index * 3.3} style={{ width: 44, textAlign: 'center' }} />)}</View>
            <View style={{ flexDirection: 'row' }}><StatCell value={1234.56} numberOfLines={1} style={{ width: 30 }} /><StatCell value={5} style={{ color: colors.success, textAlign: 'left' }} /></View>
        </View> },
    ],
}

export default suite
