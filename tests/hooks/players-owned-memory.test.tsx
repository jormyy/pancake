// @vitest-environment happy-dom
import { createContext, useContext } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { searchPayload } from '../helpers/search-view-fixture'
import { playerRow, rosterPlayer } from '../helpers/fixtures'
import { invalidateScreenViews, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { readScreenSection, saveScreenSection } from '@/lib/screen-section'

const League = createContext('A')
vi.doMock('@/contexts/league-context', () => ({
    useLeagueContext: () => {
        const id = useContext(League)
        return { current: { id: `member-${id}` }, currentLeague: { id, roster_size: 20, ir_slots: 2, taxi_slots: 2 }, memberships: [{}], online: true, membershipValidated: true }
    },
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' }, loading: false }) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1280 }) }))
vi.mock('@/lib/players', async original => ({
    ...await original<typeof import('@/lib/players')>(),
    getPlayerCompareBio: async () => null,
    getPlayerCompareCoverage: async () => [],
    getPlayerCompareGames: async () => [],
    getPlayerCompareStarts: async () => [],
}))
const bookmarks = vi.hoisted(() => ({ ids: [] as string[], toggle: vi.fn() }))
vi.mock('@/hooks/use-saved-players', () => ({ useSavedPlayers: () => ({
    verified: true, savedIdList: bookmarks.ids, savedIds: new Set(bookmarks.ids), pendingIds: new Set(), toggleSave: bookmarks.toggle,
}) }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/waivers/WaiversSection', () => ({ WaiversSection: () => null }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.doUnmock('@/lib/navigation')
const { KeptTabs } = await import('@/components/navigation/KeptTabs')
const { default: Players } = await import('@/components/screens/tabs/players')

beforeEach(() => {
    bookmarks.ids = []
    bookmarks.toggle.mockClear()
    boundary.read.mockImplementation(async ({ leagueId, memberId }) => {
        const payload = searchPayload()
        return { ...payload, context: { ...payload.context, leagueId, memberId }, players: [
            playerRow({ id: 'one', display_name: 'Avery Lane' }), playerRow({ id: 'two', display_name: 'Blair West' }),
        ] }
    })
})
afterEach(() => { cleanup(); setLeagueChangesConnected('A', false) })

async function mount(path: string) {
    const router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/', element: <div /> }, { path: '/players', element: <Players /> }, { path: '/roster', element: <div /> }] },
        { path: '/player/:id', element: <div /> },
        { path: '/claim-player', element: <div /> },
    ], { initialEntries: [path] })
    const page = (id: string) => <League.Provider value={id}><RouterProvider router={router} useTransitions={false} /></League.Provider>
    const view = render(page('A'))
    await act(async () => {})
    return {
        change: (id: string) => act(async () => view.rerender(page(id))),
        go: (path: string) => act(async () => { await router.navigate(path) }),
        back: () => act(async () => { await router.navigate(-1) }),
        location: () => router.state.location,
        dispose: () => router.dispose(),
    }
}

const selected = () => screen.getByRole('tab', { selected: true }).getAttribute('aria-label')

const press = (name: string) => act(async () => { fireEvent.click(screen.getByLabelText(name)) })
const claim = 'Claim Avery Lane'
function connect() {
    vi.useFakeTimers()
    setLeagueChangesConnected('A', true)
    notifyLeagueChange('A', { topic: 'version', scopes: null, version: boundary.version, changes: [] })
}

it('opens Browse claims through a clean tab check and an immediate Back and Home return, but not after invalidation', async () => {
    connect()
    saveScreenView(screenScope('roster', 'A', 'member-A'), { roster: [rosterPlayer()], taxiExitPlayerIds: [] }, '1')
    const tabs = await mount('/players?section=players')
    await press('Waivers')
    await press('Show player search')
    await press(claim)
    expect(tabs.location()).toMatchObject({ pathname: '/claim-player', search: '?playerId=one' })
    await tabs.back()
    await tabs.go('/')
    await tabs.go('/players')
    await press(claim)
    expect(tabs.location()).toMatchObject({ pathname: '/claim-player', search: '?playerId=one' })
    await tabs.back()
    await press('Waivers')
    invalidateScreenViews('A', entry => entry.scope.screen === 'players')
    await press('Show player search')
    await press(claim)
    expect(tabs.location().pathname).toBe('/players')
    expect(screen.getByLabelText(claim)).toHaveProperty('disabled', true)
    tabs.dispose()
})

it('keeps a verified Saved press through a clean check but never trusts a replaced page', async () => {
    connect()
    bookmarks.ids = ['one']
    const tabs = await mount('/players?section=saved')
    const remove = 'Remove Avery Lane from saved list'
    await press('Show player search')
    await press('Show saved players, 1')
    const button = () => screen.getByRole('button', { name: remove })
    fireEvent.click(button())
    expect(bookmarks.toggle).toHaveBeenCalledWith('one')
    expect(button().closest('[aria-busy="true"]')).toBeNull()
    await press('Show player search')
    boundary.online = false
    await press('Show saved players, 1')
    expect(button()).toHaveProperty('disabled', true)
    boundary.online = true
    await press('Show player search')
    const saved = boundary.read.mock.calls.find(([scope]) => scope.params.includePlayerIds)![0]
    const payload = searchPayload()
    saveScreenView(screenScope('players', 'A', 'member-A', saved.params), {
        ...payload, context: { ...payload.context, leagueId: 'A', memberId: 'member-A' },
        players: [playerRow({ id: 'one', display_name: 'Avery Lane' })],
    }, boundary.version)
    await press('Show saved players, 1')
    expect(button()).toHaveProperty('disabled', true)
    fireEvent.click(button())
    expect(bookmarks.toggle).toHaveBeenCalledTimes(1)
    tabs.dispose()
})

it('waits for fresh availability when a roster hint overtakes a clean page', async () => {
    connect()
    const tabs = await mount('/players?section=players')
    await press('Waivers')
    notifyLeagueChange('A', { topic: 'roster', scopes: null })
    const next = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockReturnValueOnce(next.promise)
    await press('Show player search')
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(screen.getByLabelText(claim)).toHaveProperty('disabled', true)
    const empty = searchPayload([])
    await act(async () => next.resolve({ ...empty, context: { ...empty.context, leagueId: 'A', memberId: 'member-A' } }))
    expect(screen.queryByLabelText(claim)).toBeNull()
    tabs.dispose()
})

// Clearing a settled search must restore the cached list without another typing delay.
it('replaces the lone hit on clear before the next debounce and keeps the list while retyping', async () => {
    vi.useFakeTimers()
    const tabs = await mount('/players?section=players')
    const type = (value: string) => fireEvent.change(screen.getByLabelText('Search players'), { target: { value } })
    const names = () => screen.getAllByRole('button', { name: /^Open / }).map(row => row.getAttribute('aria-label'))
    const original = names()
    const hit = playerRow({ id: 'last', display_name: 'E2E Player080' })
    const payload = searchPayload()
    boundary.read.mockResolvedValueOnce({ ...payload, context: { ...payload.context, leagueId: 'A', memberId: 'member-A' }, players: [hit] })
    type('Player080')
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(names()).toEqual(['Open E2E Player080'])
    type('')
    expect(names()).toEqual(original)
    type('Avery')
    expect(names()).toEqual(['Open Avery Lane'])
    tabs.dispose()
})

it('ignores the prior membership’s section link but accepts a new link to the same section', async () => {
    saveScreenSection('account', 'member-B', 'players', 'rankings')
    const tabs = await mount('/players?section=news')
    expect(selected()).toBe('News')
    await tabs.change('B')
    const restored = [selected(), readScreenSection('account', 'member-B', 'players')]
    await tabs.go('/player/one')
    await tabs.back()
    const returned = selected()
    await tabs.go('/players?section=news')
    expect([restored, returned, selected()]).toEqual([['Rankings', 'rankings'], 'Rankings', 'News'])
    tabs.dispose()
})

it('defaults a fresh membership to Browse on a plain Players path', async () => {
    saveScreenSection('account', 'member-A', 'players', 'saved')
    const tabs = await mount('/players')
    expect(selected()).toBe('Show saved players')
    await tabs.change('C')
    const fresh = selected()
    await tabs.change('A')
    expect([fresh, selected()]).toEqual(['Show player search', 'Show saved players'])
    tabs.dispose()
})

it('keeps the latest Browse sort through tab reveal and profile Back with Saved mounted', async () => {
    const tabs = await mount('/players?section=saved')
    const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Show player search' })) })
    await click('Sort by Points')
    await click('Sort by Points, descending')
    await tabs.go('/roster')
    await tabs.go('/players')
    await click('Open Avery Lane')
    await tabs.back()
    expect(screen.getByRole('button', { name: /^Sort by Points/ }).getAttribute('aria-label')).toBe('Sort by Points, ascending')
    tabs.dispose()
})

it('remembers a comparison after plain tab return followed by profile Back', async () => {
    const tabs = await mount('/players?section=compare&a=one&b=two&p=r15')
    await tabs.go('/roster')
    await tabs.go('/players')
    const comparison = () => ['Open Avery Lane', 'Open Blair West', 'Period: Past 15 days'].map(label => Boolean(screen.queryByLabelText(label)))
    expect(comparison()).toEqual([true, true, true])
    await act(async () => { fireEvent.click(screen.getByLabelText('Open Avery Lane')) })
    await tabs.back()
    expect(comparison()).toEqual([true, true, true])
    tabs.dispose()
})

it('restores each member’s own comparison and accepts a new partial link in full', async () => {
    saveScreenSection('account', 'member-B', 'players', 'compare')
    const tabs = await mount('/players?section=compare&a=one&b=two&pa=r7&pb=all')
    await tabs.change('B')
    const empty = Boolean(screen.queryByLabelText('Search players to compare as player 1'))
    const inheritedReads = boundary.read.mock.calls.filter(([scope]) => scope.leagueId === 'B' && scope.params.includePlayerIds)
    await tabs.go('/players?section=compare&a=two&b=one&p=r30')
    await tabs.change('A')
    const periods = ['Player 1 period: Past 7 days', 'Player 2 period: All records'].map(label => Boolean(screen.queryByLabelText(label)))
    await tabs.go('/players?section=compare&a=two')
    expect([empty, inheritedReads.length, periods, Boolean(screen.queryByLabelText('Open Avery Lane')), Boolean(screen.queryByLabelText('Open Blair West'))])
        .toEqual([true, 0, [true, true], false, true])
    tabs.dispose()
})
