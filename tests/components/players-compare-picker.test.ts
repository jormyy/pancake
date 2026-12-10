import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlayerCompareSection } from '@/components/players/PlayerCompareSection'
import type { PlayerRow } from '@/lib/players'
import { playerRow } from '../helpers/fixtures'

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
vi.mock('@expo/vector-icons/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('expo-router', () => ({
    useLocalSearchParams: () => state.params,
    useRouter: () => ({ push: vi.fn(), setParams: state.setParams }),
}))
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }))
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
vi.mock('@/components/ui/SectionBand', () => ({ SectionBand: 'SectionBand' }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }))
vi.mock('@/components/player/PlayerAvatar', () => ({ PlayerAvatar: 'PlayerAvatar' }))
vi.mock('@/components/player/navigation', () => ({
    playerDetailRoute: (player: PlayerRow) => `/player/${player.id}`,
}))

function searchState(picker: boolean) {
    return {
        results: {
            players: picker ? state.players.slice(0, state.shown) : [],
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

const render = async () => {
    await act(async () => {
        if (screen) screen.update(React.createElement(PlayerCompareSection))
        else screen = create(React.createElement(PlayerCompareSection))
    })
    return screen!.root
}

const pickerRows = (root: ReactTestInstance) =>
    root.findAll(
        (node) =>
            typeof node.props.accessibilityLabel === 'string' &&
            node.props.accessibilityLabel.startsWith('Compare '),
    )

const pickerInput = (root: ReactTestInstance) =>
    root.findAllByType('TextInput' as React.ElementType)[0]

const scrollTo = async (root: ReactTestInstance, distanceFromEnd: number) => {
    const scroll = root.findByType('ScrollView' as React.ElementType)
    const content = 2000
    const height = 500
    await act(async () => {
        scroll.props.onLayout({ nativeEvent: { layout: { height } } })
        scroll.props.onContentSizeChange(390, content)
        scroll.props.onScroll({
            nativeEvent: {
                contentOffset: { y: content - height - distanceFromEnd },
                contentSize: { height: content },
                layoutMeasurement: { height },
            },
        })
    })
}

beforeEach(() => {
    vi.clearAllMocks()
    state.params = {}
    state.query = 'pl'
    state.loadingMore = false
    state.shown = 20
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

it('renders every match and loads the next page when the manager scrolls to the end', async () => {
    let root = await render()
    expect(pickerRows(root)).toHaveLength(20)
    expect(pickerInput(root).props.value).toBe('pl')

    await scrollTo(root, 900)
    expect(state.loadMore).not.toHaveBeenCalled()

    await scrollTo(root, 40)
    expect(state.loadMore).toHaveBeenCalledTimes(1)

    state.loadingMore = true
    root = await render()
    expect(
        root.findAll(
            (node) =>
                node.type === ('Text' as React.ElementType) &&
                React.Children.toArray(node.props.children).join('') === 'Loading more players…',
        ),
    ).toHaveLength(1)

    state.loadingMore = false
    state.shown = 26
    root = await render()
    const rows = pickerRows(root)
    expect(rows).toHaveLength(26)
    expect(rows.at(-1)!.props.accessibilityLabel).toBe('Compare E2E Player026')
    expect(pickerInput(root).props.value).toBe('pl')
})

it('keeps the other slot out of the picker and fills the empty slot from the last match', async () => {
    state.params = { a: 'player-1' }
    state.shown = 26
    const root = await render()
    const rows = pickerRows(root)
    expect(rows).toHaveLength(25)
    expect(rows.map((row) => row.props.accessibilityLabel)).not.toContain('Compare E2E Player001')

    await act(async () => {
        rows.at(-1)!.props.onPress()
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
        pickerRows(root).at(-1)!.props.onPress()
    })

    expect(state.setParams).toHaveBeenCalledWith({ section: 'compare', a: 'player-26' })
    expect(pickerInput(root).props.accessibilityLabel).toBe('Search players to compare as player 2')
})
