import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Input')

const noop = () => {}
const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/Input'),
    after: () => import('@/components/ui/Input'),
    cases: [
        { name: 'labelled-empty', render: ({ Input }) => <Input label="Email" placeholder="you@example.com" value="" onChangeText={noop} keyboardType="email-address" /> },
        { name: 'filled', render: ({ Input }) => <Input label="Team name" value="Maple City Pancakes" onChangeText={noop} /> },
        { name: 'icon', render: ({ Input }) => <Input label="Current password" leftIcon="lock-outline" secureTextEntry value="hunter22" onChangeText={noop} /> },
        { name: 'icon-placeholder', render: ({ Input }) => <Input leftIcon="search" placeholder="Search players" value="" onChangeText={noop} accessibilityLabel="Search players" /> },
        { name: 'error', render: ({ Input }) => <Input label="New password" value="short" onChangeText={noop} secureTextEntry error="Use at least 8 characters." /> },
        { name: 'hint', render: ({ Input }) => <Input label="New password" value="" onChangeText={noop} secureTextEntry hint="At least 8 characters." /> },
        { name: 'code-style', render: ({ Input }) => <Input label="Invite code" placeholder="16-character code" value="ABCD1234EFGH5678" onChangeText={noop} style={{ fontSize: 18, lineHeight: 24, fontWeight: '700', textAlign: 'center' }} /> },
        { name: 'container-flex', width: 300, render: ({ Input }) => <div style={{ display: 'flex', flexDirection: 'row', gap: 8 }}><Input placeholder="Left" value="" onChangeText={noop} containerStyle={{ flex: 1, minWidth: 0 }} /><Input placeholder="Right" value="" onChangeText={noop} containerStyle={{ flex: 1, minWidth: 0 }} /></div> },
        { name: 'readonly', render: ({ Input }) => <Input label="League" value="Read only" onChangeText={noop} editable={false} /> },
    ],
}

export default suite
