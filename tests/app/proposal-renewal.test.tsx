// @vitest-environment happy-dom
import { authStorageKey, readStoredAuth } from '@/lib/auth-session'
import { authSession, fixtureProject, inspectFixtureSession } from '../helpers/auth-session'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RootLayout from '@/app/_layout'
import SignInScreen from '@/app/(auth)/sign-in'
import ProposeTradeScreen from '@/components/screens/modals/propose-trade'
import { useRouter } from '@/lib/navigation'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'

const fixture = vi.hoisted(() => ({
    user: 'owner', team: 'home', league: 'league', season: 'current', otherFirst: false, send: vi.fn(),
    source: vi.fn<() => Promise<void>>(),
    authChange: null as null | ((event: string, session: unknown) => void),
}))
vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(localStorage, fixtureProject),
    inspectAuthSession: inspectFixtureSession,
    supabaseAuthStorageKey: authStorageKey(fixtureProject), localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: async () => ({ data: { session: seedSession() }, error: null }),
        onAuthStateChange: (callback: typeof fixture.authChange) => {
            fixture.authChange = callback
            return { data: { subscription: { unsubscribe: vi.fn() } } }
        },
        startAutoRefresh: vi.fn(), stopAutoRefresh: vi.fn(),
    } },
}))
vi.mock('@/lib/league', () => ({
    fetchUserLeagues: async () => [
        ...(fixture.otherFirst ? [{ id: 'first', team_name: 'Jets', leagues: { id: 'first-league', name: 'Weekend', status: 'active' } }] : []),
        { id: fixture.team, team_name: 'Comets', role: 'manager',
            leagues: { id: fixture.league, name: 'Dynasty', status: 'active', roster_size: 20, ir_slots: 2, taxi_slots: 3, waiver_mode: 'faab' } },
    ],
    getLeagueMembers: async () => [
        { id: fixture.team, user_id: fixture.user, team_name: 'Comets' },
        { id: 'away', user_id: 'partner', team_name: 'Suns' },
    ],
    isTradingClosed: () => false,
}))
vi.mock('@/lib/trades', () => ({
    getCurrentSeasonId: async () => fixture.season,
    getOfferState: async () => ({ status: 'pending', replacedByTradeId: null }),
    getTradeById: async (id: string) => fixture.source().then(() => ({
        id, notes: 'Original offer', isMultiTeam: false, participants: [],
        proposerMemberId: id === 'sent' ? 'home' : 'away', recipientMemberId: id === 'sent' ? 'away' : 'home',
        routedItems: [
            { kind: 'player', playerId: 'player-home', fromMemberId: 'home', toMemberId: 'away' },
            { kind: 'player', playerId: 'player-away', fromMemberId: 'away', toMemberId: 'home' },
        ],
    })),
    readTradeAssetLocks: () => [],
    getPicksForMembers: async (ids: string[]) => Object.fromEntries(ids.map(id => [id, []])),
    proposeTrade: fixture.send, proposeMultiTeamTrade: fixture.send,
    counterTrade: fixture.send, counterMultiTeamTrade: fixture.send, editTrade: fixture.send, editMultiTeamTrade: fixture.send,
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: {} }) }))
vi.mock('@/lib/roster', () => ({
    getRoster: async () => [],
    getRostersForMembers: async (ids: string[]) => Object.fromEntries(ids.map(id => [id, [{
        id, players: { id: `player-${id}`, display_name: id === 'home' ? 'Jordan Green' : 'Alex Moss', eligible_positions: ['G'] },
    }]])),
}))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(),
    getRosterStatsMaps: async () => ({ avgMap: new Map(), avgStatsMap: new Map() }) }))
vi.mock('@/lib/trade-player-values', () => ({ withTradeRosterValues: (rows: unknown) => rows }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: async () => [] }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({ useDynastyTradeAnalysis: () => ({ analysis: null, loading: false }) }))
vi.mock('@/hooks/use-web-push-notifications', () => ({ useWebPushNotifications: () => {} }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-perf-beacon', () => ({ PerfBeacon: () => null }))
vi.mock('@/lib/deferred-screens', () => ({ preloadAuthenticatedScreens: () => {} }))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: () => ({}), unsubscribeFromTableChanges: () => {}, reportRealtimeCleanup: () => {},
}))

const key = authStorageKey(fixtureProject)
const note = 'Could we do this before Friday?'
const storageKey = 'pancake:trade-composer-draft'
let router: ReturnType<typeof createMemoryRouter>
function seedSession() {
    const session = authSession(fixture.user)
    localStorage.setItem(key, JSON.stringify(session))
    return session
}
function Trades() {
    const navigation = useRouter()
    return <button onClick={() => navigation.push('/(modals)/propose-trade')}>Propose trade</button>
}
beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-13T12:00:00Z'))
    vi.stubGlobal('navigator', { onLine: true })
    Object.assign(fixture, { user: 'owner', team: 'home', league: 'league', season: 'current', otherFirst: false })
    fixture.source.mockResolvedValue(undefined)
    fixture.send.mockClear()
    setSessionOwner(null)
    clearPersistentCaches()
    seedSession()
    router = createMemoryRouter([{
        element: <RootLayout />, children: [
            { index: true, element: 'Home' }, { path: 'sign-in', element: <SignInScreen /> },
            { path: 'trades', element: <Trades /> }, { path: 'propose-trade', element: <ProposeTradeScreen /> },
            { path: 'player/:id', element: 'Player' },
        ],
    }], { initialEntries: ['/trades'] })
    await act(async () => { render(<RouterProvider router={router} useTransitions={false} />) })
})
afterEach(() => {
    cleanup()
    router.dispose()
    localStorage.clear()
    sessionStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    expect(fixture.send).not.toHaveBeenCalled()
})

const click = async (node: HTMLElement) => act(async () => { fireEvent.click(node) })
const fill = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })
const notes = () => screen.getByTestId<HTMLInputElement>('trade-notes-input')
const expiry = () => screen.getByLabelText<HTMLInputElement>('Trade offer expiration in days')
const path = () => router.state.location.pathname
const push = () => click(screen.getByText('Propose trade'))
async function compose() {
    await push()
    await click(screen.getByTestId('trade-add-team'))
    await click(screen.getByTestId('trade-participant-away'))
    for (const side of ['home', 'away']) {
        await click(screen.getByTestId(`trade-add-assets-${side}`))
        await click(screen.getByTestId(`trade-${side}-player-player-${side}`))
        if (side === 'home') fill(screen.getByTestId('trade-faab-home-away'), '12')
        await click(screen.getAllByLabelText('Close').at(-1)!)
    }
    fill(notes(), note)
    fill(expiry(), '5')
    expectTerms()
}
function expectTerms(text = note) {
    expect(path()).toBe('/propose-trade')
    expect(screen.getByTestId('trade-participant-away').textContent).toContain('Suns')
    expect(screen.getByTestId('trade-remove-home-player-player-home').getAttribute('aria-label')).toContain('Jordan Green')
    expect(screen.getByTestId('trade-remove-away-player-player-away').getAttribute('aria-label')).toContain('Alex Moss')
    expect(screen.getByTestId('trade-faab-edit-home-away').textContent).toContain('$12 FAAB')
    expect(expiry().value).toBe('5')
    expect(notes().value).toBe(text)
}
async function expire() {
    vi.stubGlobal('navigator', { onLine: false })
    await act(async () => { window.dispatchEvent(new Event('offline')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3600_001) })
    expect(path()).toBe('/sign-in')
    expect(screen.queryByTestId('trade-notes-input')).toBeNull()
    expect(sessionOwner()).toBeNull()
}
async function renew() {
    vi.stubGlobal('navigator', { onLine: true })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(sessionOwner()).toBe(fixture.user)
}

it('returns the renewed owner to the same editable terms without inserting sign-in in history', async () => {
    await compose()
    const saved = sessionStorage.getItem(storageKey)
    await click(screen.getAllByLabelText('View Jordan Green stats')[0])
    expect(path()).toMatch(/^\/player\//)
    await act(async () => { await router.navigate(-1) })
    expectTerms()
    await expire()
    expect(sessionStorage.getItem(storageKey)).toBe(saved)
    await renew()
    expectTerms()
    expect(router.state.historyAction).toBe('REPLACE')
    expect(router.state.location.search).toBe('')
    expect(JSON.stringify(router.state.location.state)).not.toContain(note)
    fill(notes(), 'Revised after reconnect')
    await act(async () => { await router.navigate(-1) })
    expect(path()).toBe('/trades')
    await act(async () => { await router.navigate(1) })
    expectTerms('Revised after reconnect')
    await expire()
    await renew()
    expectTerms('Revised after reconnect')
    await click(screen.getByLabelText('Cancel trade proposal'))
    await click(screen.getByText('Discard'))
    expect(path()).toBe('/trades')
    expect(sessionStorage.getItem(storageKey)).toBeNull()
    await push()
    expect(screen.queryByTestId('trade-participant-away')).toBeNull()
})

it('resumes the interrupted visit, not an earlier or newly pushed proposal at the same address', async () => {
    await compose()
    const earlier = sessionStorage.getItem(storageKey)
    await act(async () => { await router.navigate(-1) })
    await compose()
    fill(notes(), 'Second visit')
    await expire()
    fixture.otherFirst = true
    await renew()
    expectTerms('Second visit')
    await act(async () => { await router.navigate(-1) })
    await push()
    expect(screen.queryByTestId('trade-participant-away')).toBeNull()
    expect(sessionStorage.getItem(storageKey)).toBe(earlier)
})

it.each(['editTradeId=sent', 'counterTradeId=received'])('reopens %s with both players if interrupted before the offer arrives', async query => {
    const firstRead = Promise.withResolvers<void>()
    fixture.source.mockReturnValueOnce(firstRead.promise)
    await act(async () => { await router.navigate(`/propose-trade?${query}`) })
    expect(screen.queryByTestId('trade-notes-input')).toBeNull()
    await act(async () => { await router.navigate(-1) })
    expect(path()).toBe('/trades')
    await act(async () => { await router.navigate(1) })
    await act(async () => { firstRead.resolve() })
    expect(screen.getByTestId('trade-remove-home-player-player-home').getAttribute('aria-label')).toContain('Jordan Green')
    expect(screen.getByTestId('trade-remove-away-player-player-away').getAttribute('aria-label')).toContain('Alex Moss')
    expect(notes().value).toBe(query.startsWith('edit') ? 'Original offer' : '')
})

it.each(['editTradeId=sent', 'counterTradeId=received'])('retains changes to a prefilled %s through renewal', async query => {
    await act(async () => { await router.navigate(`/propose-trade?${query}`) })
    expect(notes().value).toBe(query.startsWith('edit') ? 'Original offer' : '')
    await click(screen.getByTestId('trade-add-assets-home'))
    fill(screen.getByTestId('trade-faab-home-away'), '12')
    await click(screen.getAllByLabelText('Close').at(-1)!)
    fill(notes(), note)
    fill(expiry(), '5')
    expectTerms()
    await expire()
    await renew()
    expectTerms()
    expect(router.state.location.search).toBe(`?${query}`)
    await expire()
    fixture.season = 'next'
    await renew()
    expect(screen.queryByTestId('trade-participant-away')).toBeNull()
    expect(screen.queryByTestId('trade-remove-home-player-player-home')).toBeNull()
    expect(screen.queryByDisplayValue('Original offer')).toBeNull()
})

it.each(['logout', 'other user', 'other league', 'other team', 'next season', 'replacement'])(
    'does not carry a renewed proposal through %s', async change => {
        await compose()
        await expire()
        await renew()
        expectTerms()
        if (change === 'replacement') {
            fixture.user = 'replacement'
            fixture.team = 'replacement-team'
            await act(async () => { fixture.authChange?.('SIGNED_IN', seedSession()) })
        } else {
            await expire()
            if (change === 'logout') {
                localStorage.removeItem(key)
                await act(async () => { fixture.authChange?.('SIGNED_OUT', null) })
            }
            if (change === 'other user') fixture.user = 'different'
            if (change === 'other league') fixture.league = 'another'
            if (change === 'other team') fixture.team = 'different-team'
            if (change === 'next season') fixture.season = 'next'
            await renew()
        }
        expect(sessionOwner()).toBe(fixture.user)
        if (change === 'logout' || change === 'other user') expect(path()).toBe('/')
        expect(screen.queryByTestId('trade-participant-away')).toBeNull()
        expect(screen.queryByDisplayValue(note)).toBeNull()
        expect(screen.queryByTestId('trade-remove-home-player-player-home')).toBeNull()
        expect(screen.queryByTestId('trade-remove-away-player-player-away')).toBeNull()
        expect(screen.queryByTestId('trade-faab-edit-home-away')).toBeNull()
        expect(sessionStorage.getItem(storageKey) ?? '').not.toContain(note)
    },
)
