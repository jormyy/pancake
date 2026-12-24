import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DynastyHub } from '@/components/dynasty/DynastyHub'
import type { DynastyNewsItem } from '@/lib/dynasty'

const mocks = vi.hoisted(() => ({
    league: { id: 'league', scoring_settings: { points: 1 }, waiver_mode: 'faab', faab_starting_budget: 100 } as Record<string, unknown> | null,
    news: [] as DynastyNewsItem[],
    rosterIds: [] as string[],
    rosterCalls: 0,
}))

vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@shopify/flash-list', () => ({ FlashList: 'FlashList' }))
vi.mock('@/components/ui', async () => {
    const RuntimeReact = await import('react')
    return {
        Button: () => null, Card: 'View', ErrorBanner: () => null, Input: 'TextInput',
        SegmentedControl: ({ options, value }: { options: { label: string; value: string }[]; value: string }) =>
            RuntimeReact.createElement('View', {}, options.map((option) => RuntimeReact.createElement('Pressable', {
                key: option.value, accessibilityRole: 'tab', accessibilityLabel: option.label,
                accessibilityState: { selected: option.value === value },
            }))),
    }
})
vi.mock('@/components/Avatar', () => ({ Avatar: () => null }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ItemSeparator', () => ({ ItemSeparator: () => null }))
vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator', Image: 'Image', Modal: 'Modal', Pressable: 'Pressable',
    ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View', NativeModules: {},
    Linking: { openURL: vi.fn() },
    Platform: { OS: 'web', select: <Value,>(options: { web?: Value; default?: Value }) => options.web ?? options.default },
    StyleSheet: { create: <Value,>(value: Value) => value },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: 'member', team_name: 'My Team' }, currentLeague: mocks.league }),
}))
vi.mock('@/hooks/use-focus-async-data', () => ({
    useFocusAsyncData: (fetcher: () => Promise<unknown>, _deps: unknown, options: { enabled?: boolean; onLoaded?: unknown } = {}) => {
        if (options.enabled === false) return { data: null, loading: false, error: null, refresh: vi.fn() }
        if (options.onLoaded) return { data: { news: mocks.news, myNews: [], settledFeeds: ['news'] }, loading: false, error: null, refresh: vi.fn() }
        mocks.rosterCalls += 1
        return { data: mocks.rosterIds, loading: false, error: null, refresh: vi.fn() }
    },
}))
vi.mock('@/hooks/use-dynasty-rankings', () => ({
    useDynastyRankings: () => ({
        query: '', setQuery: vi.fn(), view: 'five-year', setView: vi.fn(), players: [], loading: false,
        refreshing: false, loadingMore: false, hasMore: false, error: null, loadMoreError: null,
        loadMore: vi.fn(), retryLoadMore: vi.fn(), refresh: vi.fn(),
    }),
}))
vi.mock('@/lib/dynasty', () => ({
    getDynastyNews: vi.fn(), getMyDynastyNews: vi.fn(), getMyDynastyNewsPlayerIds: vi.fn(),
}))
vi.mock('@/lib/league', () => ({ getLeagueMembers: vi.fn(async () => []), isTradingClosed: () => false }))
vi.mock('@/lib/shared/season', () => ({ currentSeasonYear: () => 2026 }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function newsItem(id: string, playerId: string | null): DynastyNewsItem {
    return {
        id, title: `Story ${id}`, summary: 'Summary', source: 'Wire', url: null,
        publishedAt: '2026-12-06T20:00:00Z', playerName: null, playerTeam: null,
        playerNbaId: null, playerId,
    }
}

let renderer: ReactTestRenderer | undefined
beforeEach(() => {
    mocks.league = { id: 'league', scoring_settings: { points: 1 }, waiver_mode: 'faab', faab_starting_budget: 100 }
    mocks.rosterIds = []
    mocks.rosterCalls = 0
    mocks.news = []
})
afterEach(async () => { if (renderer) await act(async () => { renderer!.unmount() }); renderer = undefined })

describe('dynasty all-news team relevance', () => {
    it('marks only rostered players while keeping every item in order', async () => {
        mocks.rosterIds = ['mine']
        mocks.news = [newsItem('a', 'other'), newsItem('b', 'mine'), newsItem('c', null), newsItem('d', 'other')]
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'news' })) })
        const rows = renderer!.root.findAllByType('Pressable' as React.ElementType)
            .filter(row => typeof row.props.accessibilityLabel === 'string' && row.props.accessibilityLabel.startsWith('Story'))
        expect(rows.map(row => row.props.accessibilityLabel)).toEqual(['Story a', 'Story b. Your team.', 'Story c', 'Story d'])
        expect(rows.filter(row => row.findAllByProps({ accessibilityLabel: 'Your team' }).length > 0)).toHaveLength(1)
        expect(rows.map(row => row.findAllByType('Text' as React.ElementType).map(node => node.props.children).find(children => typeof children === 'string' && children.startsWith('Story')))).toEqual(['Story a', 'Story b', 'Story c', 'Story d'])
    })

    it('leaves every item unmarked when there is no league', async () => {
        mocks.league = null
        mocks.news = [newsItem('a', 'mine'), newsItem('b', null)]
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'news' })) })
        const rows = renderer!.root.findAllByType('Pressable' as React.ElementType)
            .filter(row => typeof row.props.accessibilityLabel === 'string' && row.props.accessibilityLabel.startsWith('Story'))
        expect(rows.map(row => row.props.accessibilityLabel)).toEqual(['Story a', 'Story b'])
        expect(renderer!.root.findAllByProps({ accessibilityLabel: 'Your team' })).toHaveLength(0)
    })

    it('leaves every item unmarked when the roster lookup returns nothing', async () => {
        mocks.news = [newsItem('a', 'mine'), newsItem('b', 'other')]
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'news' })) })
        const rows = renderer!.root.findAllByType('Pressable' as React.ElementType)
            .filter(row => typeof row.props.accessibilityLabel === 'string' && row.props.accessibilityLabel.startsWith('Story'))
        expect(rows.map(row => row.props.accessibilityLabel)).toEqual(['Story a', 'Story b'])
        expect(renderer!.root.findAllByProps({ accessibilityLabel: 'Your team' })).toHaveLength(0)
    })
})
