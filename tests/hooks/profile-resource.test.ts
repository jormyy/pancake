// @vitest-environment happy-dom
import React from 'react'
import { act, fireEvent, type RenderResult } from '@testing-library/react'
import NotificationSettingsScreen from '@/components/screens/modals/notification-settings'
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from '@/lib/notification-preferences'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { fixtureProject } from '../helpers/auth-session'
import { createMutationFetch } from '@/lib/api-client'
import { queuedRpcFetch } from '@/lib/cache/rpc-queue'
import { discardMutation, pendingMutations } from '@/lib/cache/mutation-queue'
import { clearScreenViews, saveScreenView } from '@/lib/cache/screen-cache'

const state = vi.hoisted(() => ({ owner: 'a', generation: 0, read: vi.fn(), rpc: vi.fn(), alert: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: state.alert }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: state.owner } }) }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/WebPushSettings', () => ({ WebPushSettings: () => null }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: () => state.owner, sessionGeneration: () => state.generation, onSessionCachesCleared: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: state.owner }, access_token: state.owner } } }) },
} }))
const profile = (id: string) => ({ id, username: id, display_name: id, avatar_url: null, created_at: '' })
const preferences = { tradeEnabled: false, waiverEnabled: true, draftEnabled: true, activityEnabled: false }
const payload = (id: string) => ({ profile: profile(id), preferences })
let renderer: RenderResult | undefined
let latest: ReturnType<typeof useProfileResource>
const snapshots: { requested: string; profileId?: string; loaded: boolean }[] = []
const Probe = ({ userId = 'a', type = 'profile' }: { userId?: string; type?: 'profile' | 'preferences' }) => {
    state.owner = userId
    latest = useProfileResource(userId, type)
    snapshots.push({ requested: userId, profileId: latest.profile?.id, loaded: latest.profileLoaded })
    return null
}
beforeEach(() => {
    state.owner = 'a'; state.generation += 1; state.read.mockReset(); clearScreenViews(); snapshots.length = 0
    state.alert.mockReset(); state.rpc.mockReset()
    state.read.mockImplementation(async (id: string) => payload(id))
    queuedRpcFetch(createMutationFetch(async (input, init) => {
        const { error } = await state.rpc(String(input).split('/').at(-1), JSON.parse(String(init?.body)))
        return error ? Response.json(error, { status: 409 }) : new Response(null, { status: 204 })
    }), fixtureProject, 'public')
    vi.stubGlobal('fetch', vi.fn(async (_input: string, init: RequestInit) => new Response(JSON.stringify(await state.read(init.headers && new Headers(init.headers).get('Authorization')?.replace('Bearer ', ''))))))
})
afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
    for (const job of pendingMutations()) discardMutation(job.id)
    vi.unstubAllGlobals()
})

describe('profile view ownership and readiness', () => {
    it.each(['profile', 'preferences'] as const)('does not restore a stale sibling patch when updating %s after refresh', async field => {
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => {
            if (field === 'profile') latest.setPreferences(previous => ({ ...previous, tradeEnabled: true }))
            else latest.setProfile(previous => previous ? { ...previous, display_name: 'old local name' } : previous)
        })
        const fresh = { profile: { ...profile('a'), display_name: 'fresh server name' }, preferences: { ...preferences, tradeEnabled: false } }
        state.read.mockResolvedValueOnce(fresh)
        await act(async () => { await latest.retryProfile() })
        expect(latest.profile?.display_name).toBe('fresh server name')
        expect(latest.preferences.tradeEnabled).toBe(false)
        await act(async () => {
            if (field === 'profile') latest.setProfile(previous => previous ? { ...previous, display_name: 'new local name' } : previous)
            else latest.setPreferences(previous => ({ ...previous, tradeEnabled: true }))
        })
        if (field === 'profile') expect(latest.preferences).toEqual(fresh.preferences)
        else expect(latest.profile).toEqual(fresh.profile)
    })

    it.each(['late reply', 'reopen'] as const)('keeps both opt-outs across separate saves after a %s', async scenario => {
        vi.stubGlobal('requestAnimationFrame', undefined)
        let saved = DEFAULT_NOTIFICATION_PREFERENCES
        const snapshot = () => ({ profile: profile('a'), preferences: saved })
        const stale = snapshot()
        const read = Promise.withResolvers<typeof stale>()
        state.read.mockImplementation(async () => snapshot())
        state.rpc.mockImplementation(async (_name: string, { p_kind, p_settings }: { p_kind: string; p_settings: NotificationPreferences }) => {
            saved = p_kind === 'notifications' ? p_settings : { ...saved, ...p_settings, events: { ...saved.events, ...p_settings.events } }
            return { error: null }
        })
        const open = async () => { await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) }) }
        const tap = async (label: string) => { await act(async () => { fireEvent.click(renderer!.getByLabelText(label)) }) }
        saveScreenView({ accountId: 'a', screen: 'profile' }, stale, '0')
        if (scenario === 'late reply') state.read.mockReturnValueOnce(read.promise)
        await open()
        expect(state.read).toHaveBeenCalledOnce()
        if (scenario === 'late reply') {
            await tap('Trades: New offer')
            expect(saved.events?.trade_offered).toBe(false)
            await act(async () => { read.resolve(stale) })
            expect(renderer!.getByLabelText('Trades: New offer').getAttribute('aria-checked')).toBe('false')
            await tap('Trades: Counteroffer')
            expect(state.rpc).toHaveBeenLastCalledWith('save_client_settings_atomic', {
                p_kind: 'notification_patch', p_settings: { userId: 'a', events: { trade_countered: false } },
            })
            expect(saved.events).toEqual({ trade_offered: false, trade_countered: false })
        } else {
            await tap('All notifications')
            expect(saved.masterEnabled).toBe(false)
            expect(state.rpc).toHaveBeenCalledWith('save_client_settings_atomic', {
                p_kind: 'notification_patch', p_settings: { userId: 'a', masterEnabled: false },
            })
            await act(async () => renderer!.unmount())
            state.read.mockClear().mockReturnValueOnce(read.promise)
            await open()
            expect(state.read).toHaveBeenCalledOnce()
            await tap('Trades: New offer')
            expect(saved.masterEnabled).toBe(false)
            expect(state.rpc).toHaveBeenCalledOnce()
            await act(async () => { read.resolve(snapshot()) })
        }
    })

    it.each([
        ['All trades notifications', { categories: { trade: false } }],
        ['Trades: Counteroffer', { events: { trade_countered: false } }],
    ] as const)('sends only %s from a stale second device', async (label, patch) => {
        const stale = { ...DEFAULT_NOTIFICATION_PREFERENCES, categories: { lineup: true }, events: { trade_offered: true } }
        state.read.mockResolvedValue({ profile: profile('a'), preferences: stale })
        state.rpc.mockResolvedValue({ error: null })
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        await act(async () => { fireEvent.click(renderer!.getByLabelText(label)) })
        expect(state.rpc).toHaveBeenCalledExactlyOnceWith('save_client_settings_atomic', {
            p_kind: 'notification_patch', p_settings: { userId: 'a', ...patch },
        })
    })

    it.each(['rejected after return', 'reply lost after another device opted out', 'still visible', 'legacy activity off after return'] as const)(
        'never copies a failed or already committed opt-in into the next patch: %s', async scenario => {
            vi.stubGlobal('requestAnimationFrame', undefined)
            const first = Promise.withResolvers<{ error: { message: string } }>()
            const legacy = scenario === 'legacy activity off after return'
            let offered = false, countered = true
            state.read.mockImplementation(async () => ({ profile: profile('a'), preferences: {
                ...DEFAULT_NOTIFICATION_PREFERENCES, events: { trade_offered: offered, trade_countered: countered },
                // Older activity opt-outs could leave an individual category stored as on.
                ...(legacy && { activityEnabled: false, categories: { matchup: true } }),
            } }))
            const retry = scenario === 'still visible'
            state.rpc.mockReturnValueOnce(first.promise).mockImplementation(async (_name, { p_settings }) => {
                if (p_settings.events.trade_countered === false) countered = false
                if (retry && p_settings.events.trade_offered) offered = true
                return { error: null }
            })
            await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
            const firstChoice = () => renderer!.getByLabelText(legacy ? 'All matchups notifications' : 'Trades: New offer')
            const counter = () => renderer!.getByLabelText('Trades: Counteroffer')
            await act(async () => { fireEvent.click(firstChoice()) })
            expect(firstChoice().getAttribute('aria-checked')).toBe('true')
            const lost = scenario === 'reply lost after another device opted out'
            if (!retry) {
                const visibility = vi.spyOn(document, 'visibilityState', 'get')
                const show = async (value: DocumentVisibilityState) => {
                    visibility.mockReturnValue(value)
                    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
                }
                try {
                    await show('hidden')
                    if (lost) {
                        // The first write committed, but another device reversed it before the response arrived.
                        offered = true
                        await show('visible')
                        expect(firstChoice().getAttribute('aria-checked')).toBe('true')
                        await show('hidden')
                        offered = false
                    }
                    await show('visible')
                    // The durable tap still owns the switch until its refusal or receipt.
                    expect(firstChoice().getAttribute('aria-checked')).toBe('true')
                } finally { visibility.mockRestore() }
            }
            await act(async () => { fireEvent.click(counter()) })
            expect(state.rpc).toHaveBeenCalledOnce()
            await act(async () => {
                if (lost || retry) first.reject(new TypeError('Connection lost'))
                else first.resolve({ error: { message: 'Change refused' } })
            })
            expect(state.rpc).toHaveBeenCalledTimes(lost || retry ? 3 : 2)
            if (lost || retry) expect(state.rpc.mock.calls[1]).toEqual(state.rpc.mock.calls[0])
            expect(state.rpc.mock.calls.at(-1)![1].p_settings).toEqual({ userId: 'a', events: { trade_countered: false } })
            expect(firstChoice().getAttribute('aria-checked')).toBe(String(retry))
            expect(counter().getAttribute('aria-checked')).toBe('false')
        },
    )

    it('does not send synthetic sibling opt-outs when restoring a legacy activity switch', async () => {
        const stale = { ...DEFAULT_NOTIFICATION_PREFERENCES, activityEnabled: false, categories: { player: true, matchup: true } }
        state.read.mockResolvedValue({ profile: profile('a'), preferences: stale })
        state.rpc.mockResolvedValue({ error: null })
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        await act(async () => { fireEvent.click(renderer!.getByLabelText('All matchups notifications')) })
        expect(state.rpc).toHaveBeenCalledExactlyOnceWith('save_client_settings_atomic', {
            p_kind: 'notification_patch', p_settings: { userId: 'a', categories: { matchup: true } },
        })
    })

    it('restores the switch and reports an old server rejection even before a retry read returns', async () => {
        const initial = payload('a')
        const held = Promise.withResolvers<typeof initial>()
        state.read.mockResolvedValueOnce(initial).mockReturnValueOnce(held.promise)
        state.rpc.mockResolvedValue({ error: { code: '22023', message: 'Unknown settings kind.' } })
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        const master = () => renderer!.getByLabelText('All notifications')
        await act(async () => { fireEvent.click(master()) })
        expect(master().getAttribute('aria-checked')).toBe('true')
        expect(state.alert).toHaveBeenCalledExactlyOnceWith('Notification change not saved', 'Please try again in a few minutes.')
        expect(state.rpc).toHaveBeenCalledOnce()
        await act(async () => { held.resolve(initial) })
        expect(master().getAttribute('aria-checked')).toBe('true')
    })

    it('does not cache a rejected change when the settings screen closes before the server replies', async () => {
        vi.stubGlobal('requestAnimationFrame', undefined)
        const save = Promise.withResolvers<{ error: { message: string } }>()
        state.rpc.mockReturnValue(save.promise)
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        await act(async () => { fireEvent.click(renderer!.getByLabelText('All notifications')) })
        await act(async () => renderer!.unmount())
        await act(async () => { save.resolve({ error: { message: 'Unknown settings kind.' } }) })
        const held = Promise.withResolvers<ReturnType<typeof payload>>()
        state.read.mockReturnValueOnce(held.promise)
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        expect(renderer!.getByLabelText('All notifications').getAttribute('aria-checked')).toBe('true')
        await act(async () => { held.resolve(payload('a')) })
    })

    it('hides the previous user immediately and ignores its late completion', async () => {
        let resolve!: (value: ReturnType<typeof payload>) => void
        const held = new Promise<ReturnType<typeof payload>>(done => { resolve = done })
        state.read.mockImplementation((id: string) => id === 'a' ? held : Promise.resolve(payload(id)))
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { renderer!.rerender(React.createElement(Probe, { userId: 'b' })) })
        expect(snapshots.find(row => row.requested === 'b')).toEqual({ requested: 'b', profileId: undefined, loaded: false })
        expect(latest.profile?.id).toBe('b')
        await act(async () => { resolve(payload('a')); await held })
        expect(latest.profile?.id).toBe('b')
    })
    it.each(['profile', 'preferences'] as const)('keeps %s inactive after a failed view and restores it on retry', async type => {
        state.read.mockRejectedValueOnce(new Error('view offline'))
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { type })) })
        expect(latest.profileLoaded).toBe(false)
        expect(latest.profileError).toBe('view offline')
        await act(async () => { await latest.retryProfile() })
        expect(latest.profileLoaded).toBe(true)
        expect(latest.profileError).toBeNull()
        expect(latest.profile?.id).toBe('a')
        expect(latest.preferences).toEqual(preferences)
    })
    it('keeps All trades visibly off when a pre-save profile arrives after confirmation', async () => {
        // A correct save is not enough: an older profile used to switch the control back on until the next read.
        vi.stubGlobal('requestAnimationFrame', undefined)
        const stale = { profile: profile('a'), preferences: DEFAULT_NOTIFICATION_PREFERENCES }
        const read = Promise.withResolvers<typeof stale>()
        saveScreenView({ accountId: 'a', screen: 'profile' }, stale, '0')
        state.read.mockReturnValueOnce(read.promise)
        state.rpc.mockReset().mockResolvedValue({ error: null })
        await act(async () => { renderer = renderDetached(React.createElement(NotificationSettingsScreen)) })
        const trades = () => renderer!.getByLabelText('All trades notifications')
        expect(state.read).toHaveBeenCalledOnce()
        expect(trades().getAttribute('aria-checked')).toBe('true')
        await act(async () => { fireEvent.click(trades()) })
        expect(state.rpc).toHaveBeenCalledExactlyOnceWith('save_client_settings_atomic', expect.objectContaining({
            p_settings: expect.objectContaining({ categories: { trade: false } }),
        }))
        expect(trades().getAttribute('aria-checked')).toBe('false')
        await act(async () => { read.resolve(stale) })
        expect(trades().getAttribute('aria-checked')).toBe('false')
        expect(renderer!.getByLabelText('Trades: New offer')).toHaveProperty('disabled', true)
    })
    it('renders saved profile and preferences before the fresh view completes', async () => {
        saveScreenView({ accountId: 'a', screen: 'profile' }, payload('a'), '0')
        state.read.mockReturnValue(new Promise(() => {}))
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(snapshots[0]).toEqual({ requested: 'a', profileId: 'a', loaded: true })
        expect(latest.preferences).toEqual(preferences)
    })
    // The saved name stayed on screen for two frames and 100 ms before Profile was even read.
    it('reads Profile as soon as it reopens, showing a name saved on another device', async () => {
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
        saveScreenView({ accountId: 'a', screen: 'profile' }, payload('a'), '0')
        state.read.mockResolvedValue({ profile: { ...profile('a'), display_name: 'June Maple' }, preferences })
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(snapshots[0]).toEqual({ requested: 'a', profileId: 'a', loaded: true })
        expect(latest.profile?.display_name).toBe('June Maple')
        expect(state.read).toHaveBeenCalledOnce()
    })

    it.each(['hidden', 'offline'])('defers a %s view until one resume', async mode => {
        const browser = new EventTarget(), page = new EventTarget()
        let hidden = mode === 'hidden', online = mode !== 'offline'
        Object.defineProperty(page, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
        vi.stubGlobal('window', browser); vi.stubGlobal('document', page); vi.stubGlobal('navigator', { get onLine() { return online } })
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(state.read).not.toHaveBeenCalled()
        hidden = false; online = true
        await act(async () => { page.dispatchEvent(new Event('visibilitychange')); browser.dispatchEvent(new Event('online')) })
        expect(state.read).toHaveBeenCalledOnce()
        expect(latest.profileLoaded).toBe(true)
    })
})
