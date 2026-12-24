// Intent (user request inf_761fbb4c): pick a Pancake league team and see that team's roster
// on the Dynasty Board, instead of searching for each rostered player.
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DynastyHub } from '@/components/dynasty/DynastyHub'
import type { DynastyRankPlayer } from '@/lib/dynasty'

const mocks = vi.hoisted(() => ({ players: [] as DynastyRankPlayer[] }))

vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@shopify/flash-list', async () => {
    const RuntimeReact = await import('react')
    return {
        FlashList: ({ data, renderItem, ListFooterComponent }: {
            data: unknown[]
            renderItem: (args: { item: unknown }) => React.ReactNode
            ListFooterComponent: React.ReactNode
        }) => RuntimeReact.createElement(React.Fragment, null,
            ...data.map((item, index) => RuntimeReact.createElement(React.Fragment, { key: index }, renderItem({ item }))),
            ListFooterComponent),
    }
})
vi.mock('@/components/ui', () => ({
    Button: () => null, Card: 'View', ErrorBanner: () => null, Input: 'TextInput',
    SegmentedControl: () => null, FilterSelect: 'FilterSelect',
}))
vi.mock('@/components/ui/SectionBand', () => ({ SectionBand: () => null }))
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/ui/RetainedPanel', () => ({ RetainedPanel: ({ active, children }: { active: boolean; children: React.ReactNode }) => active ? children : null }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/components/player/PlayerRowContent', () => ({ PlayerRowContent: () => null }))
vi.mock('@/components/dynasty/NewsRow', () => ({ NewsRow: () => null }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ItemSeparator', () => ({ ItemSeparator: () => null }))
vi.mock('react-native', () => ({
    Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View',
    Platform: { OS: 'web' },
    StyleSheet: { create: <Value,>(value: Value) => value },
}))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/New_York' }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: 'm-mine' }, currentLeague: { id: 'league', scoring_settings: {} } }),
}))
vi.mock('@/hooks/use-focus-async-data', async () => {
    const RuntimeReact = await import('react')
    return {
        useFocusAsyncData: (fetcher: () => Promise<unknown>, deps: React.DependencyList, options: { enabled?: boolean }) => {
            const [data, setData] = RuntimeReact.useState<unknown>(null)
            RuntimeReact.useEffect(() => {
                setData(null)
                if (options.enabled !== false) void fetcher().then(setData)
            }, deps)
            return { data, loading: false, error: null, refresh: vi.fn() }
        },
    }
})
vi.mock('@/hooks/use-dynasty-rankings', () => ({
    useDynastyRankings: () => ({
        query: '', view: 'five-year', players: mocks.players, loading: false, error: null, loadMoreError: null,
    }),
}))
vi.mock('@/lib/dynasty', () => ({
    getMyDynastyNewsPlayerIds: async (memberId: string) =>
        memberId === 'm-rival' ? ['p-edwards', 'p-wembanyama', 'p-unranked'] : ['p-doncic'],
}))
vi.mock('@/lib/league', () => ({
    getLeagueMembers: async () => [
        { id: 'm-rival', team_name: 'Alpine Dunkers' },
        { id: 'm-mine', team_name: 'Brooklyn Bricks' },
    ],
}))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://local' }))
vi.mock('@/lib/format', () => ({ formatAvgPoints: String, playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => [] }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function ranked(dynastyRank: number, playerId: string | null, displayName: string): DynastyRankPlayer {
    return { rankingId: displayName, playerId, displayName, dynastyRank, rankChange: 0, isDraftPick: playerId == null } as DynastyRankPlayer
}

let renderer: ReactTestRenderer | undefined
afterEach(async () => { if (renderer) await act(async () => { renderer!.unmount() }); renderer = undefined })

const rows = () => renderer!.root.findAllByType('Pressable' as React.ElementType).map((row) => row.props.accessibilityLabel)
const picker = () => renderer!.root.findByType('FilterSelect' as React.ElementType)
const text = () => renderer!.root.findAllByType('Text' as React.ElementType).map((node) => node.props.children)
const pick = async (teamId: string) => { await act(async () => { picker().props.onChange(teamId) }) }

describe('dynasty board league team filter', () => {
    it('shows only the picked team’s players in board order, and everyone again for all teams', async () => {
        mocks.players = [
            ranked(1, 'p-wembanyama', 'Victor Wembanyama'),
            ranked(2, 'p-doncic', 'Luka Doncic'),
            ranked(3, 'p-edwards', 'Anthony Edwards'),
            ranked(4, null, '2027 Round 1'),
        ]
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'rankings' })) })
        const everyone = ['Open Victor Wembanyama', 'Open Luka Doncic', 'Open Anthony Edwards', '2027 Round 1']
        expect(rows()).toEqual(everyone)
        expect(picker().props.options.map((option: { label: string }) => option.label))
            .toEqual(['All teams', 'Brooklyn Bricks (you)', 'Alpine Dunkers'])

        await pick('m-rival')
        expect(rows()).toEqual(['Open Victor Wembanyama', 'Open Anthony Edwards'])
        expect(text()).toContain('1 rostered player is not in this view.')

        await pick('m-mine')
        expect(rows()).toEqual(['Open Luka Doncic'])

        await pick('all')
        expect(rows()).toEqual(everyone)
    })

    // Intent (user's report): a filter is lost after opening a player profile, which unmounts the screen.
    it('keeps the picked team when the board is mounted again', async () => {
        mocks.players = [ranked(1, 'p-wembanyama', 'Victor Wembanyama'), ranked(2, 'p-doncic', 'Luka Doncic')]
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'rankings' })) })
        await pick('m-rival')
        await act(async () => { renderer!.unmount() })
        await act(async () => { renderer = create(React.createElement(DynastyHub, { section: 'rankings' })) })
        expect(rows()).toEqual(['Open Victor Wembanyama'])
    })
})
