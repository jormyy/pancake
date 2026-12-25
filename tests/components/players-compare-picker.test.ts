import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerCompareSection } from '@/components/players/PlayerCompareSection'
import type { PlayerRow } from '@/lib/players'
import { playerRow } from '../helpers/fixtures'
import { labelOf, press, pressables, textHosts } from '../helpers/host-tree'
import { TextField } from '@/components/ui/TextField'

const state = vi.hoisted(() => ({
    params: {} as { a?: string; b?: string },
    players: [] as PlayerRow[],
    shown: 20,
    query: 'pl',
    loadingMore: false,
    setParams: vi.fn(),
    setQuery: vi.fn(),
    loadMore: vi.fn(),
    retry: vi.fn(),
    setDays: vi.fn(),
    setSeason: vi.fn(),
}))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('react-native', () => ({
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Platform: { OS: 'web' },
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
    PixelRatio: { get: () => 2 },
    StyleSheet: { create: (styles: unknown) => styles },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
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
vi.mock('@/components/ui', () => ({
    Card: 'View',
    FilterSelect: 'FilterSelect',
    usePageMetrics: () => ({ padX: 16 }),
}))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }))
vi.mock('@/components/player/PlayerAvatar', () => ({ PlayerAvatar: 'PlayerAvatar' }))
vi.mock('@/lib/players', () => ({
    getPlayerCompareBio: vi.fn(async () => null),
    getPlayerCompareCoverage: vi.fn(async () => []),
    getPlayerCompareGames: vi.fn(async () => []),
    getPlayerCompareStarts: vi.fn(async () => []),
}))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: 'Sheet' }))
vi.mock('@/components/player/navigation', () => ({
    playerDetailRoute: (player: PlayerRow) => `/player/${player.id}`,
}))

function searchState(picker: boolean) {
    const chosen = [state.params.a, state.params.b].filter((id): id is string => Boolean(id))
    return {
        results: {
            players: picker
                ? state.players.slice(0, state.shown)
                : state.players.filter((player) => chosen.includes(player.id)),
            loading: false,
            refreshing: false,
            loadingMore: picker && state.loadingMore,
            error: null,
            loadMore: state.loadMore,
            retry: state.retry,
            refreshIfChanged: vi.fn(),
            listRef: { current: null },
            isSnapshot: false,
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
    ) => searchState(!('includePlayerIds' in options)),
    useVisiblePlayerRows: (rows: PlayerRow[]) => ({ rows }),
    SORT_OPTIONS: [],
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer | undefined

// The picker measures its list against the scroller; these stand in for the browser's layout.
const geometry = { contentY: 260, cardY: 0, listY: 120, listHeight: 0, offset: 0, viewport: 844 }
const createNodeMock = (element: React.ReactElement) => {
    const props = element.props as { className?: string; 'data-testid'?: string }
    if (props['data-testid'] === 'compare-picker-list') return {
        get offsetHeight() { return geometry.listHeight },
        getBoundingClientRect: () => ({ bottom: geometry.contentY + geometry.cardY + geometry.listY + geometry.listHeight - geometry.offset }),
    }
    if (String(props.className ?? '').split(' ').includes('screen')) return {
        get clientHeight() { return geometry.viewport },
        getBoundingClientRect: () => ({ top: 0 }),
    }
    return { focus() {} }
}

const render = async () => {
    await act(async () => {
        if (screen) screen.update(React.createElement(PlayerCompareSection))
        else screen = create(React.createElement(PlayerCompareSection), { createNodeMock })
    })
    return screen!.root
}

const scroller = (root: ReactTestInstance) => root.find(node => node.type === ('div' as React.ElementType) && String(node.props.className ?? '').split(' ').includes('screen'))

const pickerRows = (root: ReactTestInstance) =>
    root.findAll(
        (node) => typeof node.type === 'string' && String(labelOf(node) ?? '').startsWith('Compare '),
    )

const pickerInput = (root: ReactTestInstance) =>
    root.findAllByType(TextField)[0]

const layoutPicker = async (
    root: ReactTestInstance,
    next: { contentY?: number; cardY?: number; listY?: number; listHeight: number },
) => {
    Object.assign(geometry, { contentY: next.contentY ?? 260, cardY: next.cardY ?? 0, listY: next.listY ?? 120, listHeight: next.listHeight })
    await act(async () => { scroller(root).props.onScroll() })
}

const scrollTo = async (root: ReactTestInstance, offset: number) => {
    geometry.offset = offset
    await act(async () => { scroller(root).props.onScroll() })
}

beforeEach(() => {
    vi.clearAllMocks()
    state.params = {}
    state.query = 'pl'
    state.loadingMore = false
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
    expect(pickerInput(root).props.value).toBe('pl')

    await layoutPicker(root, { listHeight: 880 })
    await scrollTo(root, 0)
    expect(state.loadMore).not.toHaveBeenCalled()

    await scrollTo(root, 100)
    expect(state.loadMore).toHaveBeenCalledTimes(1)

    state.loadingMore = true
    root = await render()
    expect(
        textHosts(root).filter(
            (node) => React.Children.toArray(node.props.children).join('') === 'Loading more players…',
        ),
    ).toHaveLength(1)

    state.loadingMore = false
    state.shown = 26
    root = await render()
    await layoutPicker(root, { listHeight: 1144 })
    const rows = pickerRows(root)
    expect(rows).toHaveLength(26)
    expect(labelOf(rows.at(-1)!)).toBe('Compare E2E Player026')
    expect(pickerInput(root).props.value).toBe('pl')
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

    const change = root.findAll(
        (node) => typeof node.type === 'string' && labelOf(node) === 'Change E2E Player002',
    )[0]
    await act(async () => {
        press(change)
    })
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 2')
    expect(root.findAll((node) => typeof node.type === 'string' && labelOf(node) === 'Change E2E Player002')).toHaveLength(0)
    expect(
        root.findAll((node) => typeof node.type === 'string' && labelOf(node) === 'Cancel replacing E2E Player002').length,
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
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 2')
})

it('shows short names at phone width, keeps full labels and cancels back to the right slot', async () => {
    state.params = { a: 'player-1', b: 'player-2' }
    const root = await render()
    const byLabel = (label: string) => root.findAll((node) => typeof node.type === 'string' && labelOf(node) === label)
    const slotText = textHosts(root)
        .map((node) => React.Children.toArray(node.props.children).join(''))
    expect(slotText).toContain('E. Player001')
    expect(slotText).not.toContain('E2E Player001')
    expect(byLabel('Open E2E Player001').length).toBeGreaterThan(0)

    await act(async () => {
        press(byLabel('Change E2E Player001')[0])
    })
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 1')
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
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 1')
    await act(async () => {
        press(byLabel('Cancel replacing E2E Player001')[0])
    })
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 2')
    expect(byLabel('Change E2E Player001').length).toBeGreaterThan(0)
})
