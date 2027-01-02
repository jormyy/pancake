// @vitest-environment happy-dom
import type { Ref } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { searchPayload } from '../helpers/search-view-fixture'
import { savePlayerSort } from '@/lib/player-search-sort'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1280 }) }))
vi.doMock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member' }, currentLeague: { id: 'league' }, loading: false, online: true, membershipValidated: true }) }))
vi.mock('@/hooks/use-saved-players', () => ({ useSavedPlayers: () => ({ savedIds: new Set(), savedIdList: [], pendingIds: new Set() }) }))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ isAdding: () => false, addBlockedReason: null }) }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/PlayerSearchItem', () => ({
    PlayerSearchItem: ({ item, rowRef }: { item: { id: string }; rowRef?: Ref<HTMLDivElement> }) => (
        <div ref={rowRef} data-testid="player">{item.id}</div>
    ),
}))
vi.mock('@/components/waivers/WaiversSection', () => ({ WaiversSection: () => null }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.mock('@/components/players/PlayerCompareSection', () => ({ PlayerCompareSection: () => null }))

const { default: PlayersScreen } = await import('@/components/screens/tabs/players')
const page = (sort: string, offset: number) => searchPayload(Array.from({ length: 20 }, (_, index) => `${sort}-${offset + index + 1}`), offset < 40)
const requests = () => boundary.read.mock.calls.map(([{ params }]) => [params.sortBy, params.offset ?? 0])

beforeEach(() => {
    savePlayerSort({ mode: 'fpts', dir: 'desc' })
    boundary.read.mockImplementation(async ({ params }) => page(String(params.sortBy), Number(params.offset ?? 0)))
})
afterEach(cleanup)

async function mountList() {
    await act(async () => { render(<PlayersScreen />) })
    const list = screen.getByText('fpts-20').closest<HTMLElement>('.scroller')!
    Object.defineProperties(list, {
        clientHeight: { value: 600 },
        scrollHeight: { get: () => list.querySelectorAll('[data-testid="player"]').length * 60 },
    })
    return list
}

async function reachEnd(list: HTMLElement) {
    list.scrollTop = list.scrollHeight - list.clientHeight
    await act(async () => { fireEvent.scroll(list); fireEvent.scroll(list) })
}

it('loads the second page once for each sort without replacing the scroller', async () => {
    const list = await mountList()
    await reachEnd(list)
    expect(screen.getByText('fpts-40')).toBeTruthy()
    list.scrollTop = 0
    fireEvent.scroll(list)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sort by Points' })) })
    expect(screen.getByText('pts-20').closest('.scroller')).toBe(list)
    await reachEnd(list)
    expect(requests()).toEqual([['fpts', 0], ['fpts', 20], ['pts', 0], ['pts', 20]])
    expect(screen.getByText('pts-40')).toBeTruthy()
    expect(screen.queryByText('fpts-40')).toBeNull()
})

it('continues past a fully overlapping page without waiting for another scroll', async () => {
    const list = await mountList()
    boundary.read.mockResolvedValueOnce(page('fpts', 0))
    await reachEnd(list)
    expect(requests()).toEqual([['fpts', 0], ['fpts', 20], ['fpts', 40]])
    expect(screen.getAllByTestId('player')).toHaveLength(40)
    expect(screen.getByText('fpts-60')).toBeTruthy()
})

it('waits for an explicit retry and its successful refresh before paging past the same 20 players', async () => {
    const list = await mountList()
    boundary.read.mockRejectedValueOnce(new Error('page unavailable'))
    await reachEnd(list)
    const retry = screen.getByRole('button', { name: 'Refresh player data' })
    await reachEnd(list)
    expect(requests()).toEqual([['fpts', 0], ['fpts', 20]])
    const refresh = held<ReturnType<typeof page>>()
    boundary.read.mockReturnValueOnce(refresh.promise)
    await act(async () => { fireEvent.click(retry) })
    await reachEnd(list)
    expect(requests()).toEqual([['fpts', 0], ['fpts', 20], ['fpts', 0]])
    await act(async () => { refresh.resolve(page('fpts', 0)) })
    expect(requests()).toEqual([['fpts', 0], ['fpts', 20], ['fpts', 0], ['fpts', 20]])
    expect(screen.getByText('fpts-40')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Refresh player data' })).toBeNull()
})

it('reserves the Saved count slot even before the first bookmark', async () => {
    await mountList()
    const tab = screen.getByRole('tab', { name: 'Show saved players' })
    expect(tab.childElementCount).toBe(2)
    expect(tab.textContent).toBe('Saved')
    expect(tab.lastElementChild?.getAttribute('style')).toContain('opacity: 0')
})

it('sizes offscreen player cells from the actual first result instead of a generic table estimate', async () => {
    const measure = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === 'player' ? 65 : 0
    })
    try {
        const list = await mountList()
        const results = list.closest<HTMLElement>('[aria-busy]')!
        expect(results.style.getPropertyValue('--player-result-height')).toBe('65px')
        await reachEnd(list)
        expect(results.contains(screen.getByText('fpts-40'))).toBe(true)
        expect(results.style.getPropertyValue('--player-result-height')).toBe('65px')
    } finally {
        measure.mockRestore()
    }
})
