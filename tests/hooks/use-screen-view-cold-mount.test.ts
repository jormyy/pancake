// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cachedScreenView, clearScreenViews, invalidateScreenView, latestScreenContext, type ScreenScope } from '@/lib/cache/screen-cache'
import { readScreenView, revalidateScreenVersion } from '@/lib/cache/screen-cache'
import { useScreenView } from '@/hooks/use-screen-view'

const state = vi.hoisted(() => ({ online: true, generation: 0 }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/hooks/use-browser-read-activity', () => ({ useBrowserReadActivity: () => ({ active: true, revision: 0, isCurrent: () => true }) }))
vi.mock('@/contexts/panel-activity', () => ({ usePanelActivity: () => true }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionGeneration: () => state.generation, sessionOwner: () => 'account', onSessionCachesCleared: () => {} }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'account' }, access_token: 'fixture' } } }) } }, readStoredAuthState: () => ({ session: null, status: 'missing' }) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {}, compareLeagueVersions: () => 0, leagueVersionSnapshot: () => ({ version: '1', changes: [] }), seedLeagueVersion: (_league: string, value: unknown) => String(value), readLeagueVersion: async () => ({ version: '1', changes: [] }) }))
vi.mock('@/lib/cache/screen-cache', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/cache/screen-cache')>()
    return { ...actual, readScreenView: vi.fn(actual.readScreenView), revalidateScreenVersion: vi.fn(actual.revalidateScreenVersion) }
})
const scope: ScreenScope = { accountId: 'account', leagueId: 'league', memberId: 'member', seasonId: 'season', screen: 'league' }
beforeEach(() => {
    clearScreenViews()
    state.online = true
    vi.mocked(readScreenView).mockClear()
    vi.mocked(revalidateScreenVersion).mockClear()
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ context: { version: '1' }, rows: [] }))))
})
afterEach(() => { vi.useRealTimers() })

it('issues a single cold-mount screen read and no version pre-check', async () => {
    let renderer!: RenderResult
    const Probe = () => { useScreenView<{ rows: unknown[] }>(scope); return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(1)
    expect(revalidateScreenVersion).not.toHaveBeenCalled()
    const versionCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/version'))
    expect(versionCalls).toHaveLength(0)
    await act(async () => renderer.unmount())
})

it('surfaces a cold-mount read failure without retrying the read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Server unavailable' }), { status: 500 })))
    let renderer!: RenderResult
    const captured: { error: Error | null; loading: boolean } = { error: null, loading: true }
    const Probe = () => { const view = useScreenView<{ rows: unknown[] }>(scope); captured.error = view.error; captured.loading = view.loading; return null }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(1)
    expect(captured.loading).toBe(false)
    expect(captured.error?.message).toBe('Server unavailable')
    await act(async () => renderer.unmount())
})

it('re-reads after clearScreenViews instead of replaying the primed result', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
        const leagueId = new URL(String(input)).searchParams.get('leagueId')
        return new Response(JSON.stringify({ ok: true, view: { rows: [], leagueId } }))
    }))
    const other: ScreenScope = { ...scope, leagueId: 'league-b' }
    let select!: (value: ScreenScope) => void
    let renderer!: RenderResult
    const Probe = () => {
        const [selected, setSelected] = React.useState(scope)
        select = setSelected
        useScreenView<{ rows: unknown[] }>(selected)
        return null
    }
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(1)
    await act(async () => { select(other) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(2)
    await act(async () => { clearScreenViews() })
    await act(async () => { select(scope) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(3)
    await act(async () => renderer.unmount())
})

// A shared matchup link stayed empty through a second read, because live updates connect during the first.
const matchupView = (myPoints: number) => ({ context: { leagueId: 'league', version: '1' }, matchup: { id: 'matchup', myPoints } })
it.each([
    ['then the next reply', Response.json(matchupView(96)), { points: 96, refreshing: false, loading: false, error: undefined }, matchupView(96)],
    ['and keeps it beside the error when the next read fails', Response.json({ message: 'Server unavailable' }, { status: 500 }),
        { points: 88, refreshing: false, loading: false, error: 'Server unavailable' }, undefined],
])('shows an overtaken first Home reply as refreshing, %s', async (_name, second, last, saved) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const home: ScreenScope = { ...scope, screen: 'home', params: { matchupId: 'matchup' } }
    const finish: ((response: Response) => void)[] = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish.push(resolve) })))
    let renderer!: RenderResult
    let shown: { points?: number; refreshing: boolean; loading: boolean; error?: string } | undefined
    const Probe = () => {
        const view = useScreenView<ReturnType<typeof matchupView>>(home)
        shown = { points: view.data?.matchup.myPoints, refreshing: view.refreshing, loading: view.loading, error: view.error?.message }
        return null
    }
    const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await settle()
    invalidateScreenView(home)
    finish[0](Response.json(matchupView(88)))
    await settle()
    expect(shown).toEqual({ points: 88, refreshing: true, loading: false, error: undefined })
    expect(cachedScreenView(home)).toBeUndefined()
    expect(latestScreenContext('account', 'league')).toBeUndefined()
    finish[1](second)
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(shown).toEqual(last)
    expect(cachedScreenView(home)?.value).toEqual(saved)
    expect(finish).toHaveLength(2)
    await act(async () => renderer.unmount())
})

it('keeps a shared matchup loading when its overtaken first reply holds no matchup', async () => {
    const home: ScreenScope = { ...scope, screen: 'home' }
    const finish: ((response: Response) => void)[] = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish.push(resolve) })))
    let renderer!: RenderResult
    let shown: { matchup?: unknown; loading: boolean } | undefined
    const Probe = () => {
        const view = useScreenView<{ matchup: unknown }>(home)
        shown = { matchup: view.data?.matchup, loading: view.loading }
        return null
    }
    const settle = () => act(async () => { await new Promise(resolve => setImmediate(resolve)) })
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await settle()
    invalidateScreenView(home)
    finish[0](Response.json({ context: { version: '1' }, matchup: null }))
    await settle()
    expect(shown).toEqual({ matchup: undefined, loading: true })
    finish[1](Response.json({ context: { version: '1' }, matchup: null }))
    await settle()
    expect(shown).toEqual({ matchup: null, loading: false })
    await act(async () => renderer.unmount())
})
