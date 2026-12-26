// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllMocks, mockHost } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProfileScreen from '@/components/screens/tabs/profile'
import NotificationSettingsScreen from '@/app/(modals)/notification-settings'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { SettingsRow } from '@/components/settings/SettingsGroup'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { signOut } from '@/lib/auth'
import { enableWebPush, getWebPushStatus } from '@/lib/web-push'
import { showAlert, confirmAction } from '@/lib/alert'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/settings/NotificationSettings', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/settings/NotificationSettings')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, NotificationSettings: spyComponent('NotificationSettings', original.NotificationSettings) }
})
vi.mock('@/components/ui/ScrollArea', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/ScrollArea')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, ScrollArea: spyComponent('ScrollArea', original.ScrollArea) }
})

const auth = vi.hoisted(() => ({ user: { id: 'owner-a', email: 'synthetic@example.invalid' }, ready: true, tradeEnabled: true }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }), Stack: { Screen: 'Stack.Screen' } }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => auth }))
vi.mock('expo-image-picker', () => ({}))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner'), Page: mockHost('Page'), PageHeader: mockHost('PageHeader'),
    SegmentedControl: mockHost('SegmentedControl'), usePageMetrics: () => ({ padX: 16 }),
}) })
vi.mock('@/components/settings/SettingsGroup', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    SettingsGroup: mockHost('SettingsGroup'), SettingsRow: mockHost('SettingsRow'), SettingsToggle: mockHost('SettingsToggle'),
}) })
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, currentLeague: null, loading: false, refresh: vi.fn() }) }))
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/hooks/use-profile-resource', () => ({ useProfileResource: () => ({
    profile: { display_name: 'Synthetic' }, profileLoaded: auth.ready, profileError: null,
    preferences: { tradeEnabled: auth.tradeEnabled, waiverEnabled: true, draftEnabled: true, activityEnabled: true },
    retryProfile: vi.fn(), setProfile: vi.fn(), setPreferences: vi.fn(),
}) }))
vi.mock('@/lib/auth', () => ({ updateProfile: vi.fn(), uploadAvatar: vi.fn(), signOut: vi.fn() }))
vi.mock('@/lib/league', () => ({ updateTeamName: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/notification-preferences', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/notification-preferences')>(), updateNotificationPreferences: vi.fn(),
}))
vi.mock('@/lib/theme-preference', () => ({ DEFAULT_THEME: 'light', readThemePreference: () => 'light', setThemePreference: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), showSuccess: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/web-push', () => ({
    enableWebPush: vi.fn(), disableWebPush: vi.fn(), getWebPushStatus: vi.fn(),
    getWebPushPublicKey: vi.fn(async () => 'synthetic-public-key'), sendTestWebPush: vi.fn(),
    webPushDeniedHint: vi.fn(() => 'Notifications are blocked.'),
}))

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: Error) => void
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
}
function button(renderer: RenderResult, title: string) {
    const found = findAllMocks(renderer.baseElement, 'Button').find(node => node.getAttribute('title') === title)
    if (!found) throw new Error(`Missing button: ${title}`)
    return found
}
const preferencePanels = (renderer: RenderResult) => instancesOf('NotificationSettings')
let mounted: RenderResult | undefined

afterEach(async () => {
    if (mounted) await act(async () => { mounted?.unmount() })
    mounted = undefined
})

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(enableWebPush).mockReset()
    vi.mocked(getWebPushStatus).mockReset()
    auth.user = { id: 'owner-a', email: 'synthetic@example.invalid' }
    auth.ready = true
    auth.tradeEnabled = true
    setSessionOwner('owner-a')
})

it.each(['owner-b', 'owner-a'])('refreshes a mounted notification modal push control for a new session of %s', async nextOwner => {
    const pending = deferred<'on'>()
    vi.mocked(getWebPushStatus).mockResolvedValue('off')
    vi.mocked(enableWebPush).mockReturnValueOnce(pending.promise).mockResolvedValueOnce('on')
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(NotificationSettingsScreen)); mounted = renderer })
    await act(async () => { fireEvent.click(button(renderer, 'Turn on')) })
    expect(button(renderer, 'Turn on').props.loading).toBe(true)
    setSessionOwner(null)
    setSessionOwner(nextOwner)
    auth.user = { id: nextOwner, email: 'synthetic-next@example.invalid' }
    await act(async () => { renderer.rerender(React.createElement(NotificationSettingsScreen)) })
    expect(getWebPushStatus).toHaveBeenCalledTimes(2)
    expect(button(renderer, 'Turn on').props.loading).toBe(false)
    await act(async () => { pending.reject(new Error('Previous session failed')) })
    expect(showAlert).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button(renderer, 'Turn on')) })
    expect(button(renderer, 'Turn off')).toBeDefined()
    expect(preferencePanels(renderer)).toHaveLength(1)
    await act(async () => { renderer.unmount() })
})

it('hides the old subscription preferences while the next owner status is unresolved', async () => {
    const nextStatus = deferred<'off'>()
    auth.tradeEnabled = false
    vi.mocked(getWebPushStatus).mockResolvedValueOnce('on').mockReturnValueOnce(nextStatus.promise)
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(NotificationSettingsScreen)); mounted = renderer })
    expect(preferencePanels(renderer)).toHaveLength(1)
    expect(preferencePanels(renderer)[0].props.preferences.tradeEnabled).toBe(false)
    auth.ready = false
    setSessionOwner('owner-b')
    auth.user = { id: 'owner-b', email: 'synthetic-next@example.invalid' }
    await act(async () => { renderer.rerender(React.createElement(NotificationSettingsScreen)) })
    expect(preferencePanels(renderer)).toHaveLength(0)
    expect(findAllMocks(renderer.baseElement, 'Button').some(node => node.getAttribute('title') === 'Turn off')).toBe(false)
    auth.ready = true
    auth.tradeEnabled = true
    await act(async () => { nextStatus.resolve('off'); renderer.rerender(React.createElement(NotificationSettingsScreen)) })
    expect(button(renderer, 'Turn on')).toBeDefined()
    expect(preferencePanels(renderer)).toHaveLength(1)
    expect(preferencePanels(renderer)[0].props.preferences.tradeEnabled).toBe(true)
    await act(async () => { renderer.unmount() })
})


it('does not show a failed old logout on the next owner screen', async () => {
    const pending = deferred<{ serverSignOutConfirmed: boolean }>()
    vi.mocked(signOut).mockReturnValueOnce(pending.promise)
    vi.mocked(getWebPushStatus).mockResolvedValue('off')
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProfileScreen)); mounted = renderer })
    await act(async () => { fireEvent.click(findAllMocks(renderer.baseElement, 'SettingsRow').find(node => node.props.label === 'Sign out')!) })
    let action!: Promise<unknown>
    await act(async () => { action = Promise.resolve(vi.mocked(confirmAction).mock.calls.at(-1)![2]()) })
    setSessionOwner('owner-b')
    auth.user = { id: 'owner-b', email: 'synthetic-next@example.invalid' }
    await act(async () => { renderer.rerender(React.createElement(ProfileScreen)) })
    await act(async () => { pending.reject(new Error('Your account changed')); await action })
    expect(showAlert).not.toHaveBeenCalled()
})

it('does not confirm logout for an account that replaced the confirmation owner', async () => {
    vi.mocked(getWebPushStatus).mockResolvedValue('off')
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProfileScreen)); mounted = renderer })
    await act(async () => { fireEvent.click(findAllMocks(renderer.baseElement, 'SettingsRow').find(node => node.props.label === 'Sign out')!) })
    setSessionOwner('owner-b')
    auth.user = { id: 'owner-b', email: 'synthetic-next@example.invalid' }
    await act(async () => { renderer.rerender(React.createElement(ProfileScreen)) })
    await act(async () => { await vi.mocked(confirmAction).mock.calls.at(-1)![2]() })
    expect(signOut).not.toHaveBeenCalled()
})

it('keeps the local-only logout warning after the initiating account signs out', async () => {
    vi.mocked(signOut).mockImplementationOnce(async () => { setSessionOwner(null); return { serverSignOutConfirmed: false } })
    vi.mocked(getWebPushStatus).mockResolvedValue('off')
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProfileScreen)); mounted = renderer })
    await act(async () => { fireEvent.click(findAllMocks(renderer.baseElement, 'SettingsRow').find(node => node.props.label === 'Sign out')!) })
    await act(async () => { await vi.mocked(confirmAction).mock.calls.at(-1)![2]() })
    expect(showAlert).toHaveBeenCalledWith('Signed out on this device', expect.stringContaining('Other sessions may still be signed in'))
})

it('marks the visible screen frame busy, not the hidden content, while the profile loads', async () => {
    auth.ready = false
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProfileScreen)); mounted = renderer })
    const content = instanceOf('ScrollArea')
    expect(content.props['aria-hidden']).toBe(true)
    expect(content.props['aria-busy']).toBeUndefined()
    const frame = renderer.container.querySelector('.scroll')!
    expect(frame.getAttribute('aria-busy')).toBe('true')
    expect(frame.hasAttribute('aria-hidden')).toBe(false)
    auth.ready = true
})

it('reveals profile content without waiting for device controls on the notification screen', async () => {
    const pending = deferred<'off'>()
    vi.mocked(getWebPushStatus).mockReturnValueOnce(pending.promise)
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(ProfileScreen)); mounted = renderer })
    const content = () => instanceOf('ScrollArea')
    expect(content().props['aria-hidden']).toBe(false)
    expect(renderer.container.querySelector('.scroll')!.getAttribute('aria-busy')).toBe('false')
    // pendingContent hides the content and turns off its pointer events until it is ready.
    expect(content().props.className).toBeUndefined()
    expect(getWebPushStatus).not.toHaveBeenCalled()
    expect(findAllMocks(renderer.baseElement, 'SettingsRow').some(node => node.props.label === 'Notification settings')).toBe(true)
})
