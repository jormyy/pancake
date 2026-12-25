import '../helpers/native-component-mocks'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { DEFAULT_NOTIFICATION_PREFERENCES } from '@/lib/notification-preferences'
import { findByLabel, labelOf, press, pressables } from '../helpers/host-tree'

vi.mock('@/components/settings/SettingsGroup', () => ({ SettingsGroup: 'SettingsGroup', SettingsRow: 'SettingsRow', SettingsToggle: 'SettingsToggle' }))

it('keeps player alerts without offering watched-player drop alerts', async () => {
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(NotificationSettings, { preferences: DEFAULT_NOTIFICATION_PREFERENCES, disabled: false, onChange: vi.fn() })) })
    const heading = findByLabel(screen.root, 'Players events')
    await act(async () => press(heading))
    const labels = pressables(screen.root).map(node => labelOf(node) as string | undefined)
    expect(labels.some(label => label?.startsWith('Players:'))).toBe(true)
    expect(labels.some(label => label?.includes('Watched player dropped'))).toBe(false)
    await act(async () => screen.unmount())
})

it('shows the Trades: Needs attention toggle enabled by default and updates event preferences', async () => {
    const onChange = vi.fn()
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(NotificationSettings, { preferences: DEFAULT_NOTIFICATION_PREFERENCES, disabled: false, onChange })) })
    const toggle = findByLabel(screen.root, 'Trades: Needs attention')
    expect(toggle.props['aria-checked']).toBe(true)
    await act(async () => press(toggle))
    expect(onChange).toHaveBeenCalledTimes(1)
    const updated = onChange.mock.calls[0][0](DEFAULT_NOTIFICATION_PREFERENCES)
    expect(updated.events?.trade_needs_attention).toBe(false)
    await act(async () => screen.unmount())
})
