// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult, fireEvent } from '@testing-library/react'
import { elements, labelOf, textHosts, pressables, press } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerCompareSection } from '@/components/players/PlayerCompareSection'
import { getPlayerCompareGames, getPlayerCompareCoverage, type PlayerRow } from '@/lib/players'
import { clearSessionCaches } from '@/lib/session-cache-registry'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { applyLeagueVersion } from '@/lib/league-version'
import { playerRow } from '../helpers/fixtures'

const state = vi.hoisted(() => ({
    params: {} as { a?: string; b?: string; p?: string },
    players: [] as PlayerRow[],
    shown: 20,
    query: 'pl',
    loadingMore: false,
    snapshot: false, error: null as Error | null,
    setParams: vi.fn(),
    setQuery: vi.fn(),
    loadMore: vi.fn(),
    retry: vi.fn(),
    setDays: vi.fn(),
    setSeason: vi.fn(),
}))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => state.params,
    useRouter: () => ({ push: vi.fn(), setParams: state.setParams }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: 'member-1' },
        currentLeague: { id: 'league-1' },
        online: true,
        membershipValidated: true,
    }),
}))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Card: 'div',
    FilterSelect: mockHost('FilterSelect'),
    usePageMetrics: () => ({ padX: 16 }),
}) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState') }) })
vi.mock('@/components/player/PlayerAvatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerAvatar: mockHost('PlayerAvatar') }) })
vi.mock('@/lib/players', () => ({
    getPlayerCompareBio: vi.fn(async () => null),
    getPlayerCompareCoverage: vi.fn(async () => []),
    getPlayerCompareGames: vi.fn(async () => []),
    getPlayerCompareStarts: vi.fn(async () => []),
}))
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/player/navigation', () => ({
    playerDetailRoute: (player: PlayerRow) => `/player/${player.id}`,
}))

function searchState(include?: string[]) {
    const picker = !include
    const chosen = include ?? []
    return {
        results: {
            players: picker
                ? state.players.slice(0, state.shown)
                : state.players.filter((player) => chosen.includes(player.id)),
            loading: false,
            refreshing: false,
            loadingMore: picker && state.loadingMore,
            error: picker ? state.error : null,
            loadMore: state.loadMore,
            retry: state.retry,
            refreshIfChanged: vi.fn(),
            listRef: { current: null },
            isSnapshot: picker && state.snapshot,
        },
        search: { query: picker ? state.query : '', setQuery: state.setQuery },
        statsWindow: { days: null, setDays: state.setDays, range: null },
        season: { value: null, setValue: state.setSeason },
    }
}

vi.mock('@/hooks/use-player-search', () => ({
    usePlayerSearch: (
        _leagueId: string | null,
        _owned: unknown,
        _waivers: unknown,
        _member: string | undefined,
        options: { includePlayerIds?: string[] },
    ) => searchState(options.includePlayerIds),
    useVisiblePlayerRows: (rows: PlayerRow[]) => ({ rows }),
    SORT_OPTIONS: [],
}))

let screen: RenderResult | undefined

// The picker measures its list against the scroller; these stand in for the browser's layout.
const geometry = { contentY: 260, cardY: 0, listY: 120, listHeight: 0, offset: 0, viewport: 844 }
// Elements report this geometry in place of browser layout.
const isList = (node: HTMLElement) => node.getAttribute('data-testid') === 'compare-picker-list'
const isScreen = (node: HTMLElement) => node.classList.contains('screen')
function stubGeometry() {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isList(this) ? geometry.listHeight : 0 })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return isScreen(this) ? geometry.viewport : 0 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (isList(this)) return { bottom: geometry.contentY + geometry.cardY + geometry.listY + geometry.listHeight - geometry.offset } as DOMRect
        return { top: 0, bottom: 0 } as DOMRect
    })
}

const render = async () => {
    await act(async () => {
        if (screen) screen.rerender(React.createElement(PlayerCompareSection))
        else { stubGeometry(); screen = mount(React.createElement(PlayerCompareSection)) }
    })
    return screen!.baseElement
}

const scroller = (root: HTMLElement) => elements(root).find(node => node.tagName === 'DIV' && node.classList.contains('screen'))!

const pickerRows = (root: HTMLElement) =>
    elements(root).filter((node) => String(labelOf(node) ?? '').startsWith('Compare '))

const pickerInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input') ?? undefined

const layoutPicker = async (
    root: HTMLElement,
    next: { contentY?: number; cardY?: number; listY?: number; listHeight: number },
) => {
    Object.assign(geometry, { contentY: next.contentY ?? 260, cardY: next.cardY ?? 0, listY: next.listY ?? 120, listHeight: next.listHeight })
    await act(async () => { fireEvent.scroll(scroller(root)) })
}

const scrollTo = async (root: HTMLElement, offset: number) => {
    geometry.offset = offset
    await act(async () => { fireEvent.scroll(scroller(root)) })
}

beforeEach(() => {
    clearSessionCaches()
    vi.clearAllMocks()
    state.params = {}
    state.query = 'pl'
    state.loadingMore = false
    state.snapshot = false; state.error = null
    state.shown = 20
    Object.assign(geometry, { contentY: 260, cardY: 0, listY: 120, listHeight: 0, offset: 0, viewport: 844 })
    state.players = Array.from({ length: 26 }, (_, index) =>
        playerRow({
            id: `player-${index + 1}`,
            display_name: `E2E Player${String(index + 1).padStart(3, '0')}`,
            avg_fantasy_points: 10 + index,
        }),
    )
})

afterEach(async () => {
    if (screen)
        await act(async () => {
            screen?.unmount()
        })
    screen = undefined
})

it('renders every match and loads the next page at the end of the rows', async () => {
    let root = await render()
    expect(pickerRows(root)).toHaveLength(20)
    expect(pickerInput(root)!.value).toBe('pl')

    await layoutPicker(root, { listHeight: 880 })
    await scrollTo(root, 0)
    expect(state.loadMore).not.toHaveBeenCalled()

    await scrollTo(root, 100)
    expect(state.loadMore).toHaveBeenCalledTimes(1)

    state.loadingMore = true
    root = await render()
    expect(
        textHosts(root).filter(
            (node) => React.Children.toArray(node.textContent).join('') === 'Loading more players…',
        ),
    ).toHaveLength(1)

    state.loadingMore = false
    state.shown = 26
    root = await render()
    await layoutPicker(root, { listHeight: 1144 })
    const rows = pickerRows(root)
    expect(rows).toHaveLength(26)
    expect(labelOf(rows.at(-1)!)).toBe('Compare E2E Player026')
    expect(pickerInput(root)!.value).toBe('pl')
})

it('pages from the rows in the Change flow, where the comparison table sits below the picker', async () => {
    state.params = { a: 'player-1', b: 'player-2' }
    const root = await render()
    const groupToggles = () =>
        pressables(root)
            .map((node) => labelOf(node) as string)
            .filter((label) => /^(Hide|Show) /.test(label ?? ''))
    expect(groupToggles()).toEqual([
        'Hide Per game',
        'Hide Shooting',
        'Hide Rebounds, fouls, +/− & games',
        'Hide Totals',
        'Hide Current',
        'Hide Bio',
    ])

    const change = elements(root).filter((node) => labelOf(node) === 'Change E2E Player002')[0]
    await act(async () => {
        press(change)
    })
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 2')
    expect(elements(root).filter((node) => labelOf(node) === 'Change E2E Player002')).toHaveLength(0)
    expect(
        elements(root).filter((node) => labelOf(node) === 'Cancel replacing E2E Player002').length,
    ).toBeGreaterThan(0)
    expect(pickerRows(root)).toHaveLength(19)

    await layoutPicker(root, { listHeight: 1000 })
    await scrollTo(root, 0)
    expect(state.loadMore).not.toHaveBeenCalled()

    await scrollTo(root, 520)
    expect(state.loadMore).toHaveBeenCalledTimes(1)

    state.shown = 26
    await render()
    await layoutPicker(root, { listHeight: 1100 })
    const rows = pickerRows(root)
    expect(rows).toHaveLength(25)
    expect(labelOf(rows.at(-1)!)).toBe('Compare E2E Player026')

    await act(async () => {
        press(rows.at(-1)!)
    })
    expect(state.setParams).toHaveBeenCalledWith({
        section: 'compare',
        a: 'player-1',
        b: 'player-26',
    })
    expect(pickerInput(root)).toBeUndefined()
})

it('keeps the other slot out of the picker and fills the empty slot from the last match', async () => {
    state.params = { a: 'player-1' }
    state.shown = 26
    const root = await render()
    const rows = pickerRows(root)
    expect(rows).toHaveLength(25)
    expect(rows.map((row) => labelOf(row))).not.toContain('Compare E2E Player001')

    await act(async () => {
        press(rows.at(-1)!)
    })

    expect(state.setParams).toHaveBeenCalledWith({
        section: 'compare',
        a: 'player-1',
        b: 'player-26',
    })
    expect(pickerInput(root)).toBeUndefined()
})

it('moves the picker to the second slot after the first match is chosen', async () => {
    state.shown = 26
    const root = await render()
    await act(async () => {
        press(pickerRows(root).at(-1)!)
    })

    expect(state.setParams).toHaveBeenCalledWith({ section: 'compare', a: 'player-26' })
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 2')
})

it('shows short names at phone width, keeps full labels and cancels back to the right slot', async () => {
    state.params = { a: 'player-1', b: 'player-2' }
    const root = await render()
    const byLabel = (label: string) => elements(root).filter((node) => labelOf(node) === label)
    const slotText = textHosts(root)
        .map((node) => React.Children.toArray(node.textContent).join(''))
    expect(slotText).toContain('E. Player001')
    expect(slotText).not.toContain('E2E Player001')
    expect(byLabel('Open E2E Player001').length).toBeGreaterThan(0)

    await act(async () => {
        press(byLabel('Change E2E Player001')[0])
    })
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 1')
    expect(byLabel('Open E2E Player002').length).toBeGreaterThan(0)
    await act(async () => {
        press(byLabel('Cancel replacing E2E Player001')[0])
    })
    expect(pickerInput(root)).toBeUndefined()
    expect(byLabel('Change E2E Player001').length).toBeGreaterThan(0)

    state.params = { a: 'player-1' }
    await render()
    await act(async () => {
        press(byLabel('Change E2E Player001')[0])
    })
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 1')
    await act(async () => {
        press(byLabel('Cancel replacing E2E Player001')[0])
    })
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 2')
    expect(byLabel('Change E2E Player001').length).toBeGreaterThan(0)
})

it('keeps the picker buttons mounted but inert through pending, failed and retried reads', async () => {
    const root = await render()
    const first = pickerRows(root)[0]
    state.snapshot = true
    await render()
    expect(pickerRows(root)[0]).toBe(first)
    expect(first.hasAttribute('disabled')).toBe(true)
    await act(async () => { fireEvent.click(first) })
    expect(state.setParams).not.toHaveBeenCalled()
    state.error = new Error('Unavailable')
    await render()
    expect(pickerRows(root)[0]).toBe(first)
    expect(first.hasAttribute('disabled')).toBe(true)
    state.error = null
    state.snapshot = false
    await render()
    expect(pickerRows(root)[0]).toBe(first)
    expect(first.hasAttribute('disabled')).toBe(false)
})

it.each(['game', 'version', 'disconnected'])('reloads games and coverage after a final during a profile visit (%s)', async signal => {
    setLeagueChangesConnected('league-1', signal !== 'disconnected')
    vi.mocked(getPlayerCompareGames).mockReset()
    vi.mocked(getPlayerCompareCoverage).mockReset()
    state.params = { a: 'player-1', b: 'player-2', p: 'all' }
    state.players = state.players.map(player => ({ ...player, stats_season_year: 2027 }))
    const root = await render()
    expect(root.textContent).toContain('No records')
    screen!.unmount()
    screen = undefined
    if (signal === 'game') notifyLeagueChange('league-1', { topic: 'game', scopes: null })
    if (signal === 'version') applyLeagueVersion('league-1', { version: '1', changes: [] })
    const date = '2026-11-01'
    vi.mocked(getPlayerCompareCoverage).mockResolvedValueOnce([{
        seasonYear: 2027, firstRecorded: date, lastRecorded: date, recordedGames: 1, scheduledGames: 1,
    }])
    for (const points of [23, 17]) vi.mocked(getPlayerCompareGames).mockResolvedValueOnce([{
        id: 'game', gameDate: date, statsDate: date, seasonYear: 2027, gameFinal: true,
        didNotPlay: false, started: false, isHome: true, homeTeam: 'LAL', awayTeam: 'BOS',
        minutesPlayed: 30, points, rebounds: 4, offensiveRebounds: 1, defensiveRebounds: 3,
        assists: 2, steals: 1, blocks: 0, turnovers: 1, personalFouls: 2, fieldGoalsMade: 7,
        fieldGoalsAttempted: 12, threePointersMade: 1, threePointersAttempted: 3, freeThrowsMade: points - 15,
        freeThrowsAttempted: points - 15, plusMinus: 0, doubleDouble: false, tripleDouble: false,
    }])
    const returned = await render()
    expect.soft(getPlayerCompareGames).toHaveBeenCalledTimes(4)
    expect.soft(getPlayerCompareCoverage).toHaveBeenCalledTimes(2)
    expect(returned.querySelector('[aria-label^="Points:"]')?.getAttribute('aria-label')).toMatch(/23\.0.*17\.0/)
})

it('retains both slots on plain tab return and honors the next explicit one-player link', async () => {
    state.params = { a: 'player-1', b: 'player-2' }
    const root = await render()
    const slot = (name: string) => elements(root).find(n => labelOf(n) === `Open E2E Player0${name}`)
    const original = [slot('01'), slot('02')]
    expect(original.every(Boolean)).toBe(true)
    state.params = {}
    await render()
    expect(slot('01')).toBe(original[0])
    expect(slot('02')).toBe(original[1])
    state.params = { a: 'player-3' }
    await render()
    expect(slot('03')).toBeTruthy()
    expect(slot('02')).toBeUndefined()
    expect(pickerInput(root)!.getAttribute('aria-label')).toBe('Search players to compare as player 2')
})
