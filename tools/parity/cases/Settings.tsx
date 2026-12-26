import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/settings/SettingsGroup') & typeof import('@/components/settings/NotificationSettings')

const noop = () => {}
const preferences = (overrides: object) => ({
    masterEnabled: true, tradeEnabled: true, waiverEnabled: true, draftEnabled: true, activityEnabled: true, categories: {}, events: {}, ...overrides,
}) as never

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/settings/SettingsGroup')>('components/settings/SettingsGroup'),
        ...await loadBefore<typeof import('@/components/settings/NotificationSettings')>('components/settings/NotificationSettings'),
    }),
    after: async () => ({ ...await import('@/components/settings/SettingsGroup'), ...await import('@/components/settings/NotificationSettings') }),
    cases: [
        { name: 'settings-group', render: ({ SettingsGroup, SettingsRow, SettingsToggle }) => <SettingsGroup title="Account" footer="Signed in as e2e@example.com">
            <SettingsRow label="Change password" onClick={noop} />
            <SettingsRow label="Display name" value="E2E Team 1" onClick={noop} />
            <SettingsRow label="Push notifications" detail="Turn on to hear about trades" role="switch" checked onClick={noop} accessory={<SettingsToggle on />} />
            <SettingsRow label="Off switch" role="switch" checked={false} onClick={noop} accessory={<SettingsToggle on={false} />} />
            <SettingsRow label="A very long row label that wraps onto a second line and then has to be clamped there" value="Reserved" reserveValue />
            <SettingsRow label="Sign out" tone="danger" onClick={noop} />
            <SettingsRow label="Disabled" disabled onClick={noop} />
        </SettingsGroup> },
        { name: 'notification-settings', portal: { width: 390, height: 1400 }, render: ({ NotificationSettings }) =>
            <div style={{ padding: 16 }}><NotificationSettings preferences={preferences({})} disabled={false} onChange={noop} /></div> },
        { name: 'notification-settings-off', portal: { width: 390, height: 1400 }, render: ({ NotificationSettings }) =>
            <div style={{ padding: 16 }}><NotificationSettings preferences={preferences({ masterEnabled: false, tradeEnabled: false })} disabled={false} onChange={noop} /></div> },
    ],
}

export default suite
