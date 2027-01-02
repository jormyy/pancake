// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { labelOf, press, pressables } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMockByProps } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProfileScreen from '@/components/screens/tabs/profile'
import * as resources from '@/hooks/use-profile-resource'
import { queuedRpcFetch } from '@/lib/cache/rpc-queue'
import { discardMutation, pendingMutations } from '@/lib/cache/mutation-queue'
import { clearScreenViews } from '@/lib/cache/screen-cache'
import { unanswered } from '@/lib/shared/errors'
import { fixtureProject } from '../helpers/auth-session'
import NotificationSettingsScreen from '@/components/screens/modals/notification-settings'

const mocks = vi.hoisted(() => ({
    userId: 'user', memberId: 'member', teamName: 'Team', serverTeam: 'Team', platform: 'web',
    retryProfile: vi.fn(), refresh: vi.fn(),
    receiveProfile: null as null | ((profile: { display_name: string; username: string; avatar_url: null }) => void),
    getPreferences: vi.fn(),
    teamRenders: [] as { memberId: string; value: unknown }[],
    pickImage: vi.fn(), uploadAvatar: vi.fn(),
    saveNames: vi.fn(), success: vi.fn(), alert: vi.fn(), session: 1,
    profile: { display_name: 'Manager', username: 'manager', avatar_url: null },
    preferences: { tradeEnabled: true, waiverEnabled: true, draftEnabled: true, activityEnabled: true },
}))
vi.mock('@/lib/navigation', async () => { return ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }), Stack: { Screen: 'Stack.Screen' } }) })
vi.mock('@/components/ui/TextField', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return {
        TextField: (props: Record<string, unknown>) => {
            if (props['aria-label'] === 'Team name') mocks.teamRenders.push({ memberId: mocks.memberId, value: props.value })
            return React.createElement(mockHost('TextField'), props)
        },
    }
})
vi.mock('@/lib/pick-image', () => ({ pickImage: mocks.pickImage }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: mocks.userId } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: mocks.memberId, team_name: mocks.teamName }, currentLeague: { id: `league-${mocks.memberId}` }, refresh: mocks.refresh }) }))
vi.mock('@/hooks/use-profile-resource', () => ({ useProfileResource: function useProfileResource() {
    const [preferences, setPreferences] = React.useState(mocks.preferences)
    const [profile, setProfile] = React.useState(mocks.profile)
    mocks.receiveProfile = setProfile
    return {
        profile, profileLoaded: true, preferences, setProfile, setPreferences,
        retryProfile: async () => { mocks.retryProfile(); setProfile(mocks.profile); setPreferences(await mocks.getPreferences()) },
    }
} }))
vi.mock('@/lib/auth', () => ({ saveProfileNames: mocks.saveNames, signOut: vi.fn(), uploadAvatar: mocks.uploadAvatar }))
vi.mock('@/lib/supabase', () => ({ supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' }, access_token: 'fixture' } } }) },
} }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionGeneration: () => mocks.session, sessionOwner: () => 'user', onSessionCachesCleared: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: mocks.success, confirmAction: vi.fn() }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner'), Page: mockHost('Page'), SegmentedControl: mockHost('SegmentedControl'), usePageMetrics: () => ({ padX: 16 }),
    PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('div', null, actions),
}) })
vi.mock('@/components/settings/SettingsGroup', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    SettingsGroup: mockHost('SettingsGroup'), SettingsToggle: mockHost('SettingsToggle'),
    SettingsRow: (props: { accessory?: React.ReactNode }) => React.createElement(mockHost('SettingsRow'), props, props.accessory),
}) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/components/WebPushSettings', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ WebPushSettings: mockHost('WebPushSettings') }) })
vi.mock('@/components/ScreenErrorFallback', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenErrorFallback: mockHost('ScreenErrorFallback') }) })

let screen: RenderResult
const button = (title: string) => findAllMocks(screen.baseElement, 'Button').find((node) => node.props.title === title)!
const input = (label: string) => findMockByProps(screen.baseElement, { 'aria-label': label })
const textValues = () => [...screen.baseElement.querySelectorAll<HTMLElement>('span')]
    .map((node) => node.textContent)
    .filter((value): value is string => typeof value === 'string')
beforeEach(async () => {
    vi.clearAllMocks()
    mocks.getPreferences.mockResolvedValue(mocks.preferences)
    mocks.platform = 'web'
    mocks.userId = 'user'
    mocks.memberId = 'member'
    mocks.teamName = 'Team'
    mocks.serverTeam = 'Team'
    mocks.profile = { display_name: 'Manager', username: 'manager', avatar_url: null }
    mocks.refresh.mockImplementation(async () => { mocks.teamName = mocks.serverTeam })
    mocks.teamRenders = []
    mocks.pickImage.mockResolvedValue({ uri: 'fixture.png', width: 1, height: 1, mimeType: 'image/png', fileSize: 1 })
    mocks.uploadAvatar.mockResolvedValue('http://127.0.0.1/avatar.png')
    mocks.saveNames.mockResolvedValue(undefined)
    await act(async () => { screen = render(React.createElement(ProfileScreen)) })
    await act(async () => button('Edit').props.onClick())
})
afterEach(async () => { await act(async () => screen?.unmount()) })

it('admits one save when the keyboard and button submit during the same pending request', async () => {
    let finish!: () => void
    mocks.saveNames.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
    const keyboard = input('Team name').props.onSubmit
    let pending!: Promise<void>
    await act(async () => { pending = keyboard(); void button('Save').props.onClick() })
    await act(async () => { void keyboard() })
    const requests = mocks.saveNames.mock.calls.length
    await act(async () => { finish(); await pending })
    expect(requests).toBe(1)
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('holds the form still while a save is in flight', async () => {
    let finish!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = button('Save').props.onClick() })
    expect(button('Save').props.loading).toBe(true)
    expect(button('Cancel').props.disabled).toBe(true)
    expect(input('Display name').props.readOnly).toBe(true)
    expect(input('Team name').props.readOnly).toBe(true)
    await act(async () => { finish(); await pending })
    expect(button('Edit').props.disabled).toBe(false)
})

it('shows an earlier save as in progress after leaving and coming back, and says how it ended', async () => {
    let finish!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    await act(async () => input('Team name').props.onChange('New team'))
    let pending!: Promise<void>
    await act(async () => { pending = input('Team name').props.onSubmit() })
    screen.unmount()
    await act(async () => { screen = render(React.createElement(ProfileScreen)) })
    const edit = button('Edit').props.disabled
    await act(async () => { mocks.serverTeam = 'New team'; finish(); await pending })
    expect(edit).toBe(true)
    expect(button('Edit').props.disabled).toBe(false)
    expect(mocks.saveNames).toHaveBeenCalledOnce()
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith('Saved', 'Your profile has been updated.')
    expect(mocks.refresh).toHaveBeenCalled()
})

it('keeps a cleared team name editable without writing or reporting success', async () => {
    await act(async () => input('Team name').props.onChange('   '))
    await act(async () => button('Save').props.onClick())
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith('Invalid', 'Team name cannot be empty.')
    expect(mocks.saveNames).not.toHaveBeenCalled()
    await act(async () => input('Team name').props.onChange('  Maple City  '))
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.saveNames).toHaveBeenCalledExactlyOnceWith('user', 'Manager', { memberId: 'member', name: 'Maple City' })
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('allows correction after validation and another save after a server failure', async () => {
    await act(async () => input('Display name').props.onChange(''))
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.saveNames).not.toHaveBeenCalled()
    await act(async () => input('Display name').props.onChange('Corrected'))
    mocks.saveNames.mockRejectedValueOnce(new Error('Save failed'))
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.alert).toHaveBeenLastCalledWith('Not saved', 'Save failed')
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.saveNames).toHaveBeenCalledTimes(2)
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('does not leave the next account saving while an old account request is pending', async () => {
    let finish!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    let pending!: Promise<void>
    await act(async () => { pending = input('Team name').props.onSubmit() })
    mocks.userId = 'next-user'
    mocks.session += 1
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    await act(async () => button('Edit').props.onClick())
    const busy = button('Save').props.loading
    await act(async () => { finish(); await pending })
    expect(busy).toBe(false)
    expect(button('Save').props.loading).toBe(false)
    expect(mocks.success).not.toHaveBeenCalled()
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.saveNames).toHaveBeenLastCalledWith('next-user', 'Manager', undefined)
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('keeps the next account save guarded after the old account request finishes', async () => {
    let finishOld!: () => void
    let finishNew!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finishOld = resolve }))
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finishNew = resolve }))
    let oldRequest!: Promise<void>
    let newRequest!: Promise<void>
    const oldSubmit = input('Team name').props.onSubmit
    await act(async () => { oldRequest = oldSubmit() })
    mocks.userId = 'next-user'
    mocks.session += 1
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    await act(async () => button('Edit').props.onClick())
    const newSubmit = input('Team name').props.onSubmit
    await act(async () => { newRequest = newSubmit() })
    await act(async () => { finishOld(); await oldRequest })
    await act(async () => { void newSubmit() })
    const writes = mocks.saveNames.mock.calls.length
    await act(async () => { finishNew(); await newRequest })
    expect(writes).toBe(2)
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('keeps a returning account guarded until its original save completes', async () => {
    let finishOld!: () => void
    let finishNew!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finishOld = resolve }))
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((resolve) => { finishNew = resolve }))
    let oldRequest!: Promise<void>
    let newRequest!: Promise<void>
    await act(async () => { oldRequest = input('Team name').props.onSubmit() })
    mocks.userId = 'next-user'
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    await act(async () => button('Edit').props.onClick())
    await act(async () => { newRequest = input('Team name').props.onSubmit() })
    mocks.getPreferences.mockResolvedValue(mocks.preferences)
    mocks.platform = 'web'
    mocks.userId = 'user'
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    await act(async () => button('Edit').props.onClick())
    const busy = button('Save').props.loading
    await act(async () => { void input('Team name').props.onSubmit() })
    const writes = mocks.saveNames.mock.calls.length
    await act(async () => { finishOld(); finishNew(); await Promise.all([oldRequest, newRequest]) })
    expect(busy).toBe(true)
    expect(writes).toBe(2)
})


// A click starts an async handler; settle lets its awaited work finish before the test reads the result.
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const photo = () => [...screen.baseElement.querySelectorAll<HTMLElement>('button')]
    .find((node) => node.getAttribute('aria-label') === 'Change profile photo')!

it('does not leave the next account photo control busy after an old upload', async () => {
    let finish!: (url: string) => void
    mocks.uploadAvatar.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve }))
    await act(async () => { fireEvent.click(photo()) })
    expect(photo().getAttribute('aria-busy')).toBe('true')
    mocks.userId = 'next-user'
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    const busy = (photo() as HTMLButtonElement).disabled
    await act(async () => { finish('http://127.0.0.1/old-avatar.png'); await settle() })
    expect(busy).toBe(false)
    expect((photo() as HTMLButtonElement).disabled).toBe(false)
    expect(photo().getAttribute('aria-busy')).toBe('false')
    await act(async () => fireEvent.click(photo()))
    expect(mocks.uploadAvatar).toHaveBeenLastCalledWith('next-user', expect.any(Object))
})

it('does not upload a photo selected after its account is replaced', async () => {
    let choose!: (value: { uri: string; width: number; height: number; mimeType: string; fileSize: number }) => void
    mocks.pickImage.mockReturnValueOnce(new Promise((resolve) => { choose = resolve }))
    await act(async () => { fireEvent.click(photo()) })
    mocks.userId = 'next-user'
    mocks.session += 1
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    await act(async () => { choose({ uri: 'old.png', width: 1, height: 1, mimeType: 'image/png', fileSize: 1 }); await settle() })
    expect(mocks.uploadAvatar).not.toHaveBeenCalled()
    expect((photo() as HTMLButtonElement).disabled).toBe(false)
})

it('admits one photo picker while the picker is open', async () => {
    let cancel!: (value: null) => void
    mocks.pickImage.mockReturnValue(new Promise((resolve) => { cancel = resolve }))
    await act(async () => { fireEvent.click(photo()); fireEvent.click(photo()) })
    const prompts = mocks.pickImage.mock.calls.length
    await act(async () => { cancel(null); await settle() })
    expect(prompts).toBe(1)
    expect((photo() as HTMLButtonElement).disabled).toBe(false)
    expect(mocks.uploadAvatar).not.toHaveBeenCalled()
})


it('uses the selected league form value when two teams share a saved name', async () => {
    await act(async () => input('Team name').props.onChange('Unsaved first league name'))
    mocks.memberId = 'next-member'
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    expect(input('Team name').props.value).toBe('Team')
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.saveNames).toHaveBeenCalledExactlyOnceWith('user', 'Manager', undefined)
})


it('hides old league form text before the membership effect runs', async () => {
    await act(async () => input('Team name').props.onChange('Unsaved first league name'))
    mocks.memberId = 'next-member'
    await act(async () => { screen.rerender(React.createElement(ProfileScreen)) })
    const renders = mocks.teamRenders.filter((value) => value.memberId === 'next-member')
    expect(renders.length).toBeGreaterThan(0)
    expect(renders.every((value) => value.value === 'Team')).toBe(true)
})


it.each([[false, false], [true, false], [false, true], [true, true]])(
    'reconciles queued preferences when saves succeed as %s then %s', async (firstSucceeds, secondSucceeds) => {
        const real = await vi.importActual<typeof resources>('@/hooks/use-profile-resource')
        const resource = vi.spyOn(resources, 'useProfileResource').mockImplementation(real.useProfileResource)
        clearScreenViews()
        const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>()
        const send = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
        queuedRpcFetch(send, fixtureProject, 'public')
        const stored = { ...mocks.preferences }
        vi.stubGlobal('fetch', async () => Response.json({ profile: mocks.profile, preferences: stored }))
        const reply = (ok: boolean) => ok ? Response.json({ ok }) : Response.json({ message: 'Refused' }, { status: 409 })
        try {
            await act(async () => { screen.rerender(React.createElement(NotificationSettingsScreen)) })
            const setting = (category: string) => pressables(screen.baseElement)
                .find(node => labelOf(node) === `All ${category.toLowerCase()} notifications`)!
            await act(async () => { await press(setting('Trades')); press(setting('Waivers')) })
            expect(send).toHaveBeenCalledOnce()
            expect(setting('Trades').getAttribute('aria-checked')).toBe('false')
            expect(setting('Waivers').getAttribute('aria-checked')).toBe('false')
            if (firstSucceeds) stored.tradeEnabled = false
            await act(async () => first.resolve(reply(firstSucceeds)))
            expect(send).toHaveBeenCalledTimes(2)
            // A refused category cannot be smuggled into the second save under a fresh request ID.
            expect(JSON.parse(send.mock.calls[1][1].body).p_settings.categories).toEqual({ waiver: false })
            if (secondSucceeds) stored.waiverEnabled = false
            await act(async () => second.resolve(reply(secondSucceeds)))
            expect(setting('Trades').getAttribute('aria-checked')).toBe(String(!firstSucceeds))
            expect(setting('Waivers').getAttribute('aria-checked')).toBe(String(!secondSucceeds))
        } finally {
            await act(async () => screen.unmount())
            resource.mockRestore()
            vi.unstubAllGlobals()
            for (const job of pendingMutations()) discardMutation(job.id)
        }
    },
)


it('shows a stored display name and keeps the team name that was not saved', async () => {
    mocks.saveNames.mockImplementationOnce(async () => {
        mocks.profile = { ...mocks.profile, display_name: 'Committed name' }
        throw new Error('Team save failed')
    })
    await act(async () => { input('Display name').props.onChange('Committed name'); input('Team name').props.onChange('Unsaved team') })
    await act(async () => input('Team name').props.onSubmit())
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenLastCalledWith('Not saved', 'Team save failed')
    expect(textValues()).toContain('Committed name')
    expect(input('Team name').props.value).toBe('Unsaved team')
    await act(async () => button('Cancel').props.onClick())
    await act(async () => button('Edit').props.onClick())
    expect(input('Display name').props.value).toBe('Committed name')
    expect(input('Team name').props.value).toBe('Team')
})

it('shows names that were stored although the response was lost', async () => {
    mocks.saveNames.mockImplementationOnce(async () => {
        mocks.serverTeam = 'Committed team'
        throw new Error('Failed to fetch')
    })
    await act(async () => input('Team name').props.onChange('Committed team'))
    await act(async () => input('Team name').props.onSubmit())
    await act(async () => button('Cancel').props.onClick())
    await act(async () => button('Edit').props.onClick())
    expect(input('Team name').props.value).toBe('Committed team')
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenLastCalledWith('Not saved', 'Failed to fetch')
})

it('tells the next account only that an earlier change was not confirmed, and reads nothing for it', async () => {
    let fail!: (error: Error) => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject }))
    let pending!: Promise<void>
    await act(async () => { pending = input('Team name').props.onSubmit() })
    mocks.userId = 'next-user'
    mocks.session += 1
    await act(async () => screen.rerender(React.createElement(ProfileScreen)))
    await act(async () => { fail(new Error('Old save failed')); await pending })
    expect(mocks.retryProfile).not.toHaveBeenCalled()
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Check your last change', 'Your account changed before we could confirm it.')
})


it('closes the form only once the saved team name has been read back', async () => {
    let finish!: () => void
    mocks.refresh.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    await act(async () => input('Team name').props.onChange('New team'))
    let pending!: Promise<void>
    await act(async () => { pending = input('Team name').props.onSubmit() })
    const open = input('Team name').props.value
    const early = mocks.success.mock.calls.length
    await act(async () => { mocks.teamName = 'New team'; finish(); await pending })
    expect(open).toBe('New team')
    expect(early).toBe(0)
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(findAllMocks(screen.baseElement, 'SettingsRow').find(node => node.props.label === 'Team name')?.props.value).toBe('New team')
})


it('reserves both identity lines and leaves unknown account values blank', async () => {
    await act(async () => mocks.receiveProfile?.({ display_name: '', username: '', avatar_url: null }))
    // The name and username classes each keep one line's minimum height while empty.
    const names = [...screen.baseElement.querySelectorAll<HTMLElement>('span')]
        .filter(node => ['name', 'username'].some(name => String(node.className).split(' ').includes(name)))
    expect(names).toHaveLength(2)
    expect(names.every(node => node.textContent === '')).toBe(true)
    const nameRow = findAllMocks(screen.baseElement, 'SettingsRow').find(node => node.props.label === 'Name')
    await act(async () => button('Cancel').props.onClick())
    expect(nameRow).toBeDefined()
    const accountRows = findAllMocks(screen.baseElement, 'SettingsRow').filter(node => ['Name', 'Email'].includes(node.props.label))
    expect(accountRows.every(node => node.props.value === '')).toBe(true)
})


it('leaves an unknown team name blank until the membership supplies it', async () => {
    mocks.teamName = null as unknown as string
    await act(async () => screen.rerender(React.createElement(ProfileScreen)))
    await act(async () => button('Cancel').props.onClick())
    const row = findAllMocks(screen.baseElement, 'SettingsRow').find(node => node.props.label === 'Team name')
    expect(row?.props.value).toBe('')
})

it('saves a display-name change without rewriting the unchanged team name', async () => {
    await act(async () => input('Display name').props.onChange('New Manager'))
    await act(async () => input('Team name').props.onChange('  Team  '))
    await act(async () => button('Save').props.onClick())
    expect(mocks.saveNames).toHaveBeenCalledExactlyOnceWith('user', 'New Manager', undefined)
    expect(mocks.refresh).not.toHaveBeenCalled()
})

it('saves a changed team name once', async () => {
    await act(async () => input('Team name').props.onChange('  New Team  '))
    await act(async () => button('Save').props.onClick())
    expect(mocks.saveNames).toHaveBeenCalledExactlyOnceWith('user', 'Manager', { memberId: 'member', name: 'New Team' })
    expect(mocks.refresh).toHaveBeenCalledOnce()
})

it('sends both changed names in one save', async () => {
    await act(async () => { input('Display name').props.onChange('  New Manager  '); input('Team name').props.onChange('New Team') })
    await act(async () => button('Save').props.onClick())
    expect(mocks.saveNames).toHaveBeenCalledExactlyOnceWith('user', 'New Manager', { memberId: 'member', name: 'New Team' })
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('does not show a new display name as saved while the save is pending', async () => {
    let finish!: () => void
    mocks.saveNames.mockReturnValueOnce(new Promise<void>(resolve => { finish = () => {
        mocks.receiveProfile?.({ ...mocks.profile, display_name: 'New Manager' })
        resolve()
    } }))
    await act(async () => input('Display name').props.onChange('New Manager'))
    let pending!: Promise<void>
    await act(async () => { pending = button('Save').props.onClick() })
    expect(textValues()).toContain('Manager')
    expect(textValues()).not.toContain('New Manager')
    expect(mocks.success).not.toHaveBeenCalled()
    await act(async () => { finish(); await pending })
    expect(textValues()).toContain('New Manager')
    expect(mocks.success).toHaveBeenCalledOnce()
})

it('keeps both names in the open form when nobody knows whether they were saved', async () => {
    mocks.saveNames.mockRejectedValueOnce(unanswered())
    await act(async () => { input('Display name').props.onChange('Hopeful'); input('Team name').props.onChange('Hopeful team') })
    await act(async () => { await button('Save').props.onClick() })
    expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Check your last change', 'We tried to save your profile, but no answer came back. It may have gone through. Check before you try again.')
    expect(mocks.success).not.toHaveBeenCalled()
    expect(textValues()).toContain('Manager')
    expect(textValues()).not.toContain('Hopeful')
    expect(input('Display name').props.value).toBe('Hopeful')
    expect(input('Team name').props.value).toBe('Hopeful team')
    await act(async () => button('Save').props.onClick())
    expect(mocks.saveNames).toHaveBeenLastCalledWith('user', 'Hopeful', { memberId: 'member', name: 'Hopeful team' })
})


it('limits team names to the server maximum while editing', () => {
    expect(input('Team name').props.maxLength).toBe(40)
})
