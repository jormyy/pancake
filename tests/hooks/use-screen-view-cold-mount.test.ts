import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { clearScreenViews, type ScreenScope } from '@/lib/cache/screen-cache'
import { readScreenView, revalidateScreenVersion } from '@/lib/cache/screen-cache'
import { useScreenView } from '@/hooks/use-screen-view'

const state = vi.hoisted(() => ({ online: true, generation: 0 }))
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }))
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
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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

it('issues a single cold-mount screen read and no version pre-check', async () => {
    let renderer!: ReactTestRenderer
    const Probe = () => { useScreenView<{ rows: unknown[] }>(scope); return null }
    await act(async () => { renderer = create(React.createElement(Probe)) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(readScreenView).toHaveBeenCalledTimes(1)
    expect(revalidateScreenVersion).not.toHaveBeenCalled()
    const versionCalls = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/version'))
    expect(versionCalls).toHaveLength(0)
    await act(async () => renderer.unmount())
})

it('surfaces a cold-mount read failure without retrying the read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'Server unavailable' }), { status: 500 })))
    let renderer!: ReactTestRenderer
    const captured: { error: Error | null; loading: boolean } = { error: null, loading: true }
    const Probe = () => { const view = useScreenView<{ rows: unknown[] }>(scope); captured.error = view.error; captured.loading = view.loading; return null }
    await act(async () => { renderer = create(React.createElement(Probe)) })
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
    let renderer!: ReactTestRenderer
    const Probe = () => {
        const [selected, setSelected] = React.useState(scope)
        select = setSelected
        useScreenView<{ rows: unknown[] }>(selected)
        return null
    }
    await act(async () => { renderer = create(React.createElement(Probe)) })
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
