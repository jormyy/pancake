// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import Players from '@/components/screens/tabs/players'
import { usePlayerSearch } from '@/hooks/use-player-search'
import { invalidateScreenViews, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { applyLeagueVersion, seedLeagueVersion } from '@/lib/league-version'
import { announceRejoin } from '@/lib/lifecycle'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { rosterPlayer } from '../helpers/fixtures'
import { searchPayload } from '../helpers/search-view-fixture'

const write = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ readStoredAuthState: () => ({ session: null, status: 'missing' }), supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'account' } } } }) },
    from: () => ({
        select() { return this }, eq() { return this }, order() { return this },
        limit: async () => ({ data: [{ player_id: 'one' }] }),
    }),
    rpc: write,
} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league', roster_size: 20, ir_slots: 2, taxi_slots: 0 },
    memberships: [{}], online: true, membershipValidated: true,
}) }))

const claim = () => screen.getByLabelText('Claim Player A')
const remove = () => screen.getByLabelText('Remove Player A from saved list')
const version = vi.fn<() => Promise<Response>>()
let router: ReturnType<typeof createMemoryRouter> | undefined

beforeEach(() => {
    vi.useFakeTimers()
    setSessionOwner('account')
    applyLeagueVersion('league', { version: '1', changes: [] })
    saveScreenView(screenScope('roster', 'league', 'member'), { roster: [rosterPlayer()], taxiExitPlayerIds: [] }, '1')
    write.mockReset().mockResolvedValue({ data: false })
    version.mockReset()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new URL(url).pathname.endsWith('/version')
        ? version() : Response.json(searchPayload(['one']))))
})
afterEach(() => {
    cleanup()
    router?.dispose()
    router = undefined
    setSessionOwner(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

async function mount(section: string) {
    const tabs = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/', element: <div /> }, { path: '/players', element: <Players /> }] },
        { path: '/claim-player', element: <div /> },
    ], { initialEntries: [`/players?section=${section}`] })
    router = tabs
    await act(async () => { render(<RouterProvider router={tabs} useTransitions={false} />) })
    return tabs
}

async function open(section: string) {
    const tabs = await mount(section)
    expect(claim()).toHaveProperty('disabled', false)
    expect(remove()).toHaveProperty('disabled', false)
    const check = Promise.withResolvers<Response>()
    version.mockReturnValue(check.promise)
    const finish = (current: string) => act(async () => { check.resolve(Response.json({ version: current, changes: [] })) })
    return { tabs, finish }
}

it.each(['players', 'saved'])('recovers a cold %s check rejected before the players arrive', async section => {
    seedLeagueVersion('league', '2')
    const rows = Promise.withResolvers<Response>()
    const read = vi.fn(() => rows.promise)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new URL(url).pathname.endsWith('/version') ? version() : read()))
    version.mockRejectedValue(new Error('Unavailable'))
    await mount(section)
    expect(read).toHaveBeenCalled()
    await act(async () => { rows.resolve(Response.json(searchPayload(['one']))) })
    expect(screen.queryByText('Loading players…')).toBeNull()
    expect(version).toHaveBeenCalledTimes(2)
    expect(claim()).toHaveProperty('disabled', true)
    expect(remove()).toHaveProperty('disabled', true)
    version.mockResolvedValueOnce(Response.json({ version: '2', changes: [] }))
    read.mockImplementation(async () => Response.json(searchPayload(['one'])))
    await act(async () => { fireEvent.click(screen.getByLabelText('Refresh player data')) })
    expect(claim()).toHaveProperty('disabled', false)
    expect(remove()).toHaveProperty('disabled', false)
})

// Dropping a player and going straight to Players sends the drop's own live update while the players are being read.
it.each(['players', 'saved'])('reads %s again by itself when a live change lands during the read', async section => {
    setLeagueChangesConnected('league', true)
    notifyLeagueChange('league', { topic: 'version', version: '1', scopes: null, changes: [] })
    const replies = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()]
    const read = vi.fn(() => replies[read.mock.calls.length - 1].promise)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new URL(url).pathname.endsWith('/version') ? version() : read()))
    await mount(section)
    expect(read).toHaveBeenCalledOnce()
    await act(async () => notifyLeagueChange('league', { topic: 'roster', scopes: null }))
    await act(async () => { replies[0].resolve(Response.json(searchPayload(['one']))) })
    expect(read).toHaveBeenCalledTimes(2)
    // The first answer may be from before the change, so nothing may act on it.
    expect(screen.queryByLabelText('Claim Player A')?.hasAttribute('disabled') ?? true).toBe(true)
    await act(async () => { replies[1].resolve(Response.json(searchPayload(['one']))) })
    expect(screen.queryByLabelText('Refresh player data')).toBeNull()
    expect(claim()).toHaveProperty('disabled', false)
    expect(remove()).toHaveProperty('disabled', false)
})

it('stops reading and offers Retry when every read is overtaken, without turning actions on', async () => {
    setLeagueChangesConnected('league', true)
    notifyLeagueChange('league', { topic: 'version', version: '1', scopes: null, changes: [] })
    let busy = true
    const read = vi.fn(async () => {
        if (busy) notifyLeagueChange('league', { topic: 'roster', scopes: null })
        return Response.json(searchPayload(['one']))
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new URL(url).pathname.endsWith('/version') ? version() : read()))
    await mount('players')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(read).toHaveBeenCalledTimes(4)
    expect(claim()).toHaveProperty('disabled', true)
    expect(remove()).toHaveProperty('disabled', true)
    busy = false
    await act(async () => { fireEvent.click(screen.getByLabelText('Refresh player data')) })
    expect(read).toHaveBeenCalledTimes(5)
    expect(claim()).toHaveProperty('disabled', false)
})

it.each(['players', 'saved'])('keeps a check or Retry behind every blocked %s action across mixed interruptions', async section => {
    let seed = section === 'players' ? 119 : 273
    const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
    const events = ['hide', 'offline', 'rejoin'].flatMap(event => ['fast', 'slow', 'failure'].map(check => ({ event, check })))
    let cursor = 1
    const publish = () => {
        const version = String(++cursor)
        notifyLeagueChange('league', { topic: 'version', version, scopes: null, changes: [
            { topic: 'score', version, scope: { tables: ['matchup_totals'] }, created_at: new Date().toISOString() },
        ] })
    }
    setLeagueChangesConnected('league', true)
    notifyLeagueChange('league', { topic: 'version', version: '1', scopes: null, changes: [] })
    await open(section)
    const retry = () => screen.queryByLabelText('Refresh player data')
    while (events.length) {
        const [{ event, check }] = events.splice(Math.floor(random() * events.length), 1)
        const pending = Promise.withResolvers<Response>()
        version.mockReset().mockReturnValue(pending.promise)
        await act(async () => {
            if (check === 'fast') publish()
            else vi.advanceTimersByTime(31_000)
            if (event === 'offline') {
                const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
                window.dispatchEvent(new Event('offline'))
                network.mockRestore()
                window.dispatchEvent(new Event('online'))
            } else if (event === 'hide') {
                const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
                document.dispatchEvent(new Event('visibilitychange'))
                visibility.mockRestore()
                document.dispatchEvent(new Event('visibilitychange'))
            } else announceRejoin()
            vi.advanceTimersByTime(250)
        })
        if (check !== 'fast') {
            expect(version, event).toHaveBeenCalled()
            if (random() < 0.5) await act(async () => publish())
            expect(claim()).toHaveProperty('disabled', true)
            expect(remove()).toHaveProperty('disabled', true)
            if (check === 'failure') {
                await act(async () => { pending.reject(new Error('Unavailable')) })
                await act(async () => publish())
                expect(retry()).toHaveProperty('disabled', false)
                expect(claim()).toHaveProperty('disabled', true)
                await act(async () => { fireEvent.click(retry()!) })
            } else await act(async () => { pending.resolve(Response.json({ version: String(cursor), changes: [] })) })
        }
        expect(retry()).toBeNull()
        expect(claim(), `${event} ${check}`).toHaveProperty('disabled', false)
        expect(remove()).toHaveProperty('disabled', false)
    }
})

it.each(['home', 'hidden', 'offline', 'rejoin'])('blocks stale row presses until the check after %s finishes', async event => {
    if (event === 'home' || event === 'hidden') {
        setLeagueChangesConnected('league', true)
        notifyLeagueChange('league', { topic: 'version', version: '1', changes: [], scopes: null })
    }
    const { tabs, finish } = await open(event === 'hidden' ? 'players' : 'saved')
    if (event === 'home' || event === 'offline') {
        await act(async () => { await tabs.navigate('/') })
        if (event === 'offline') {
            const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
            window.dispatchEvent(new Event('offline'))
            network.mockRestore()
            window.dispatchEvent(new Event('online'))
        } else {
            // Reusing a live hint just before expiry must not extend its lifetime.
            await act(async () => { await vi.advanceTimersByTimeAsync(29_000); await tabs.navigate('/players') })
            await act(async () => { await vi.advanceTimersByTimeAsync(300) })
            expect(version).not.toHaveBeenCalled()
            expect(claim()).toHaveProperty('disabled', false)
            await act(async () => { await tabs.navigate('/'); await vi.advanceTimersByTimeAsync(2_000) })
        }
        await act(async () => { await tabs.navigate('/players') })
        expect(claim()).toHaveProperty('disabled', true)
    } else if (event === 'hidden') {
        const visibility = vi.spyOn(document, 'visibilityState', 'get')
        visibility.mockReturnValue('hidden')
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        notifyLeagueChange('league', { topic: 'version', version: '2', changes: [], scopes: null })
        visibility.mockRestore()
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    } else {
        // Deliver the press before React can commit the disabled button.
        await act(async () => {
            announceRejoin()
            vi.advanceTimersByTime(250)
            fireEvent.click(remove())
        })
        expect(write).not.toHaveBeenCalled()
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(version).toHaveBeenCalled()
    await act(async () => { fireEvent.click(remove()); fireEvent.click(claim()) })
    expect(write).not.toHaveBeenCalled()
    expect(tabs.state.location.pathname).toBe('/players')
    expect(claim()).toHaveProperty('disabled', true)
    if (event === 'hidden') {
        vi.mocked(fetch).mockResolvedValueOnce(Response.json(searchPayload([])))
        await finish('2')
        expect(screen.queryByLabelText('Claim Player A')).toBeNull()
        return
    }
    await finish('1')
    expect(remove()).toHaveProperty('disabled', false)
    await act(async () => { fireEvent.click(claim()) })
    expect(tabs.state.location.pathname).toBe('/claim-player')
})

it.each(['players', 'saved'])('keeps painted %s rows while a replacement awaits version confirmation', async section => {
    const { finish } = await open(section)
    const row = screen.getByLabelText('Open Player A')
    seedLeagueVersion('league', '2')
    await act(async () => { invalidateScreenViews('league', page => page.scope.screen === 'players') })
    expect(version).toHaveBeenCalled()
    expect(screen.queryByText('Loading players…')).toBeNull()
    expect(screen.getByLabelText('Open Player A')).toBe(row)
    expect(claim()).toHaveProperty('disabled', true)
    expect(remove()).toHaveProperty('disabled', true)
    await finish('2')
    expect(claim()).toHaveProperty('disabled', false)
    await act(async () => { fireEvent.click(remove()) })
    expect(write).toHaveBeenCalledWith('notif_set_player_watch_atomic', expect.objectContaining({ p_player_id: 'one', p_enabled: false }))
})

it.each(['other', 'one'])('does not certify a replacement starting with %s when a different page finishes loading', async first => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(searchPayload(['one'], true)))
    const { result } = renderHook(() => usePlayerSearch('league', new Map(), new Set(), 'member', { ownerId: 'account', rowActions: true }))
    await act(async () => {})
    expect(result.current.results.actionsPending).toBe(false)
    const tail = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockReturnValueOnce(tail.promise)
    let loading!: Promise<void>
    await act(async () => { loading = result.current.results.loadMore() })
    const { p_params } = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    const scope = screenScope('players', 'league', 'member', p_params)
    await act(async () => { saveScreenView(scope, searchPayload([first], true), '1') })
    await act(async () => { tail.resolve(Response.json(searchPayload(['two']))); await loading })
    expect(result.current.results.players.map(row => row.id)).toEqual(first === 'one' ? ['one', 'two'] : ['other'])
    expect(result.current.results.actionsPending).toBe(true)
    expect(result.current.results.error).toBeInstanceOf(Error)
})
