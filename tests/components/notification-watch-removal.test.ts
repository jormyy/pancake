// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { DEFAULT_NOTIFICATION_PREFERENCES } from '@/lib/notification-preferences'
import { findByLabel, labelOf, press, pressables } from '../helpers/dom-tree'

vi.mock('@/components/settings/SettingsGroup', () => ({ SettingsGroup: 'SettingsGroup', SettingsRow: 'SettingsRow', SettingsToggle: 'SettingsToggle' }))

it('keeps player alerts without offering watched-player drop alerts', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(NotificationSettings, { preferences: DEFAULT_NOTIFICATION_PREFERENCES, disabled: false, onChange: vi.fn() })) })
    const heading = findByLabel(screen.baseElement, 'Players events')
    await act(async () => await press(heading))
    const labels = pressables(screen.baseElement).map(node => labelOf(node) as string | undefined)
    expect(labels.some(label => label?.startsWith('Players:'))).toBe(true)
    expect(labels.some(label => label?.includes('Watched player dropped'))).toBe(false)
    await act(async () => screen.unmount())
})

it('shows the Trades: Needs attention toggle enabled by default and updates event preferences', async () => {
    const onChange = vi.fn()
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(NotificationSettings, { preferences: DEFAULT_NOTIFICATION_PREFERENCES, disabled: false, onChange })) })
    const toggle = findByLabel(screen.baseElement, 'Trades: Needs attention')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => await press(toggle))
    expect(onChange).toHaveBeenCalledTimes(1)
    const updated = onChange.mock.calls[0][0](DEFAULT_NOTIFICATION_PREFERENCES)
    expect(updated.events?.trade_needs_attention).toBe(false)
    await act(async () => screen.unmount())
})
