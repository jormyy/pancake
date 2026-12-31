// @vitest-environment happy-dom
import { createContext, useContext } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boundary } from '../helpers/screen-view-boundary'
import { searchPayload } from '../helpers/search-view-fixture'
import { playerRow } from '../helpers/fixtures'
import { readScreenSection, saveScreenSection } from '@/lib/screen-section'

const League = createContext('A')
vi.doMock('@/contexts/league-context', () => ({
    useLeagueContext: () => {
        const id = useContext(League)
        return { current: { id: `member-${id}` }, currentLeague: { id }, memberships: [{}], online: true, membershipValidated: true }
    },
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' }, loading: false }) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1280 }) }))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ adding: null }) }))
vi.mock('@/lib/players', async original => ({
    ...await original<typeof import('@/lib/players')>(),
    getPlayerCompareBio: async () => null,
    getPlayerCompareCoverage: async () => [],
    getPlayerCompareGames: async () => [],
    getPlayerCompareStarts: async () => [],
}))
vi.mock('@/hooks/use-saved-players', () => ({ useSavedPlayers: () => ({ verified: true, savedIdList: [], savedIds: new Set(), pendingIds: new Set() }) }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/waivers/WaiversSection', () => ({ WaiversSection: () => null }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.doUnmock('@/lib/navigation')
const { KeptTabs } = await import('@/components/navigation/KeptTabs')
const { default: Players } = await import('@/components/screens/tabs/players')

beforeEach(() => {
    boundary.read.mockImplementation(async ({ leagueId, memberId }) => {
        const payload = searchPayload()
        return { ...payload, context: { ...payload.context, leagueId, memberId }, players: [
            playerRow({ id: 'one', display_name: 'Avery Lane' }), playerRow({ id: 'two', display_name: 'Blair West' }),
        ] }
    })
})
afterEach(cleanup)

async function mount(path: string) {
    const router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/players', element: <Players /> }, { path: '/roster', element: <div /> }] },
        { path: '/player/:id', element: <div /> },
    ], { initialEntries: [path] })
    const page = (id: string) => <League.Provider value={id}><RouterProvider router={router} useTransitions={false} /></League.Provider>
    const view = render(page('A'))
    await act(async () => {})
    return {
        change: (id: string) => act(async () => view.rerender(page(id))),
        go: (path: string) => act(async () => { await router.navigate(path) }),
        back: () => act(async () => { await router.navigate(-1) }),
        dispose: () => router.dispose(),
    }
}

const selected = () => screen.getByRole('tab', { selected: true }).getAttribute('aria-label')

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
