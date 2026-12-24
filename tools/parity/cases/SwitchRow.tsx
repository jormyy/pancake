import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/SwitchRow')

const label = <span style={{ flex: 1, fontFamily: 'var(--pancake-font-system)', fontSize: 14 }}>Auto-set lineup</span>
const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/SwitchRow'),
    after: () => import('@/components/ui/SwitchRow'),
    cases: [
        { name: 'off', render: ({ SwitchRow }) => <SwitchRow accessibilityLabel="Auto-set lineup" value={false} onValueChange={() => {}}>{label}</SwitchRow> },
        { name: 'on', render: ({ SwitchRow }) => <SwitchRow accessibilityLabel="Auto-set lineup" value onValueChange={() => {}}>{label}</SwitchRow> },
        { name: 'disabled-off', render: ({ SwitchRow }) => <SwitchRow accessibilityLabel="Auto-set lineup" value={false} disabled onValueChange={() => {}}>{label}</SwitchRow> },
        { name: 'disabled-on', render: ({ SwitchRow }) => <SwitchRow accessibilityLabel="Auto-set lineup" value disabled onValueChange={() => {}}>{label}</SwitchRow> },
        { name: 'compact-gap', render: ({ SwitchRow }) => <SwitchRow accessibilityLabel="Place on taxi" value onValueChange={() => {}} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 } as never}>{label}</SwitchRow> },
    ],
}

export default suite
