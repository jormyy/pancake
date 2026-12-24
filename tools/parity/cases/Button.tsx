import { Text, View } from 'react-native'
import { colors } from '@/constants/tokens'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Button')

const variants = ['primary', 'secondary', 'outline', 'danger', 'ghost'] as const
const row = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const }

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/Button'),
    after: () => import('@/components/ui/Button'),
    cases: [
        ...(['lg', 'md', 'sm', 'inline'] as const).map((size) => ({
            name: `size-${size}`,
            render: ({ Button }: Module) => <View style={row}>{variants.map((variant) => <Button key={variant} title={variant} variant={variant} size={size} />)}</View>,
        })),
        { name: 'icons', render: ({ Button }) => <View style={row}>
            <Button title="Propose trade" icon="swap-horiz" />
            <Button title="Next" iconRight="chevron-right" variant="outline" size="sm" />
            <Button icon="refresh" variant="ghost" size="sm" accessibilityLabel="Refresh" />
            <Button title="Auto-set" icon="auto-fix-high" size="inline" variant="outline" />
        </View> },
        { name: 'states', render: ({ Button }) => <View style={row}>
            <Button title="Disabled" disabled />
            <Button title="Loading" loading variant="secondary" />
            <Button title="Inline off" size="inline" disabled />
            <Button title="Danger off" variant="danger" disabled />
        </View> },
        { name: 'layout', render: ({ Button }) => <View style={{ gap: 8 }}>
            <Button title="Full width" fullWidth />
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button title="Flex one" style={{ flex: 1 }} variant="secondary" />
                <Button title="Keeps size with a long label" variant="outline" />
            </View>
            <Button title="Styled" style={{ alignSelf: 'flex-start', paddingHorizontal: 30 }} labelStyle={{ color: colors.primary }} variant="secondary" />
            <Button variant="ghost" size="sm"><Text style={{ color: colors.primaryDark }}>Custom child</Text></Button>
            <View style={{ width: 120 }}><Button title="A very long label that has to truncate" size="sm" /></View>
        </View> },
    ],
}

export default suite
