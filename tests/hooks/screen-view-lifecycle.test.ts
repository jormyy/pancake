// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useScreenView } from '@/hooks/use-screen-view'
import { clearScreenViews, saveScreenView, invalidateScreenViews, readScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
const state = vi.hoisted(() => ({ online: false, focused: true, generation: 0, requests: vi.fn(), clears: [] as (() => void)[] }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => state.focused }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionGeneration: () => state.generation, sessionOwner: () => 'account', onSessionCachesCleared: (callback: () => void) => state.clears.push(callback) }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'account' }, access_token: 'fixture' } } }) } }, readStoredAuthState: () => ({ session: null, status: 'missing' }) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {}, compareLeagueVersions: () => 0, leagueVersionSnapshot: () => ({ version: '1', changes: [] }), seedLeagueVersion: (_league: string, value: unknown) => String(value), readLeagueVersion: async () => { await state.requests(); return { version: '1', changes: [] } } }))
const scope: ScreenScope = { accountId: 'account', leagueId: 'league', memberId: 'member', seasonId: 'season', screen: 'roster' }
beforeEach(() => { clearScreenViews(); state.online = false; state.focused = true; state.requests.mockClear(); vi.stubGlobal('navigator', { onLine: false }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
it('renders the cached text on its first render while offline', async () => {
    saveScreenView(scope, { text: 'Accepted trade and awarded claim' }, '1')
    const renders: string[] = []
    let renderer!: RenderResult
    const Probe = () => { const view = useScreenView<{ text: string }>(scope); renders.push(`${view.data?.text}|${view.loading}|${view.offline}`); return React.createElement('span', null, view.data?.text) }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    expect(renders[0]).toBe('Accepted trade and awarded claim|false|true'); expect(state.requests).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
})
it('never exposes the previous league during the first render after a switch', async () => {
    saveScreenView(scope, { text: 'Private first league' }, '1')
    const next = { ...scope, leagueId: 'other' }
    saveScreenView(next, { text: 'Second league' }, '1')
    const renders: string[] = []
    let renderer!: RenderResult
    const Probe = ({ selected }: { selected: ScreenScope }) => { const view = useScreenView<{ text: string }>(selected); renders.push(view.data?.text ?? 'empty'); return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe, { selected: scope })) })
    renders.length = 0
    await act(async () => { renderer.rerender(React.createElement(Probe, { selected: next })) })
    expect(renders).not.toContain('Private first league'); expect(renders[0]).toBe('Second league')
    await act(async () => { renderer.unmount() })
})
it('does no network work for an inactive screen', async () => {
    state.online = true; state.focused = false
    let renderer!: RenderResult
    const Probe = () => { useScreenView(scope); return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    expect(state.requests).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
})

it('skips version revalidation on a cold home miss', async () => {
    state.online = true
    vi.stubGlobal('navigator', { onLine: true })
    const fetch = vi.fn().mockReturnValue(new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetch)
    const home: ScreenScope = { ...scope, screen: 'home' }
    let refresh!: (force?: boolean, checkVersion?: boolean) => Promise<boolean>
    let renderer!: RenderResult
    const Probe = () => { refresh = useScreenView<{ text: string }>(home).refresh; return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { void refresh(); await Promise.resolve(); await Promise.resolve() })
    expect(state.requests).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
})

it.each(['home', 'roster', 'players', 'waivers', 'trades-offers', 'trades-block', 'trades-history', 'league'])('paints the saved %s view before background validation', async screen => {
    state.online = true
    vi.stubGlobal('navigator', { onLine: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const selected: ScreenScope = { ...scope, screen: screen.startsWith('trades') ? screen === 'trades-block' ? 'trade-block' : 'trades' : screen === 'waivers' ? 'roster' : screen as ScreenScope['screen'], params: { section: screen } }
    saveScreenView(selected, { text: '20 players · 2026–2027 adds' }, '1')
    invalidateScreenViews('league')
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ text: 'Updated in background' })))
    vi.stubGlobal('fetch', fetch)
    const renders: { text?: string; loading: boolean }[] = []
    let renderer!: RenderResult
    const Probe = () => {
        const view = useScreenView<{ text: string }>(selected)
        renders.push({ text: view.data?.text, loading: view.loading })
        return React.createElement('span', null, view.data?.text)
    }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    // A dirty Players list must paint immediately without enabling Claim on unverified eligibility.
    expect(renders[0]).toEqual({ text: '20 players · 2026–2027 adds', loading: screen === 'players' })
    expect(state.requests).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => {
        frames.shift()!(0)
        frames.shift()!(0)
        await vi.advanceTimersToNextTimerAsync()
    })
    expect(state.requests).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    expect(renders.at(-1)).toEqual({ text: 'Updated in background', loading: false })
    await act(async () => renderer.unmount())
})
// PANC-630: a check asked for before the planned one ran was followed by a second, which could bring back an error.
it.each([
    ['runs no second check after one asked for before the planned one', undefined],
    ['still runs the planned check after a read that skipped the version', false],
] as const)('%s', async (_name, checkVersion) => {
    state.online = true
    vi.stubGlobal('navigator', { onLine: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const frames = new Map<number, FrameRequestCallback>()
    let handle = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++handle, callback); return handle })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    const paint = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(0) } }
    saveScreenView(scope, { text: 'Saved roster' }, '1')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ text: 'Saved roster' }))))
    let view!: ReturnType<typeof useScreenView<{ text: string }>>
    let renderer!: RenderResult
    const Probe = () => { view = useScreenView<{ text: string }>(scope); return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { await view.refresh(false, checkVersion) })
    expect(state.requests).toHaveBeenCalledTimes(checkVersion === false ? 0 : 1)
    await act(async () => { paint(); paint(); await vi.advanceTimersByTimeAsync(1000) })
    expect(state.requests).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
})

// A reply read elsewhere ended the refreshing state while Home's own version check was still unanswered.
it('shows a reply that lands during the Home check as refreshing until the check answers', async () => {
    state.online = true
    vi.stubGlobal('navigator', { onLine: true })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    const selected: ScreenScope = { ...scope, screen: 'home' }
    saveScreenView(selected, { text: 'Before the trade' }, '1')
    invalidateScreenViews('league')
    let reply!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { reply = resolve })))
    let fail!: (cause: Error) => void
    state.requests.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    const earlier = readScreenView(selected, { checkVersion: false })
    let shown: { text?: string; refreshing: boolean; error?: string } | undefined
    let renderer!: RenderResult
    const Probe = () => {
        const view = useScreenView<{ text: string }>(selected)
        shown = { text: view.data?.text, refreshing: view.refreshing, error: view.error?.message }
        return null
    }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(state.requests).toHaveBeenCalledOnce()
    await act(async () => { reply(Response.json({ text: 'After the trade' })); await earlier })
    expect(shown).toEqual({ text: 'After the trade', refreshing: true, error: undefined })
    await act(async () => { fail(new Error('Could not read the league version')) })
    expect(shown).toEqual({ text: 'After the trade', refreshing: false, error: 'Could not read the league version' })
    await act(async () => renderer.unmount())
})
