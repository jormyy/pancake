// Intent (user's report): "after applying a filter then clicking on a player to look at their player
// profile, it removes the filter". Opening a profile unmounts the Players screen; Back mounts it again.
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PlayersScreen from '@/components/screens/tabs/players'
import { useDynastyRankings } from '@/hooks/use-dynasty-rankings'
import { clearSessionCaches } from '@/lib/session-cache-registry'

const state = vi.hoisted(() => ({ leagueId: 'league-a' }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('react-native', () => ({ View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView', Platform: { OS: 'web' }, StyleSheet: { create: (x: unknown) => x }, useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useFocusEffect: vi.fn(), useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('@shopify/flash-list', () => ({ FlashList: () => null }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member' }, currentLeague: { id: state.leagueId }, loading: false, online: true, membershipValidated: true }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined, loading: false, refreshing: false, loaded: true, offline: false, error: null, refresh: vi.fn() }) }))
vi.mock('@/hooks/use-saved-players', () => ({ useSavedPlayers: () => ({ savedIds: new Set(), savedIdList: [], pendingIds: new Set(), loading: false, error: null, refresh: vi.fn(), toggleSave: vi.fn() }) }))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ adding: null, addBlockedReason: null }) }))
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }))
vi.mock('@/lib/shared/season', () => ({ currentSeasonYear: () => 2027, getCurrentSeason: vi.fn() }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }))
vi.mock('@/components/NoLeagueState', () => ({ NoLeagueState: 'NoLeagueState' }))
vi.mock('@/components/PlayerSearchItem', () => ({ PlayerSearchItem: 'PlayerSearchItem' }))
vi.mock('@/components/waivers/WaiversSection', () => ({ WaiversSection: () => null }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.mock('@/components/players/PlayerCompareSection', () => ({ PlayerCompareSection: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/ui/RetainedPanel', () => ({ RetainedPanel: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusProvider: ({ children }: React.PropsWithChildren) => children, ScreenStatusOverlay: () => null, useScreenStatusScroll: () => ({ contentStyle: (x: unknown) => x }) }))
vi.mock('@/components/ui', () => ({ Card: 'View', FilterSelect: 'FilterSelect', MultiSelect: 'MultiSelect', Page: 'Page', PageHeader: () => null, SegmentedControl: () => null, usePageMetrics: () => ({ padX: 16 }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer | undefined
const mount = async (element: React.ReactElement) => { await act(async () => { screen = create(element) }) }
const unmount = async () => { await act(async () => screen?.unmount()); screen = undefined }
const searchInput = () => screen!.root.findByProps({ accessibilityLabel: 'Search players' })
const filter = (label: string) => screen!.root.findByProps({ label })
const shown = () => ({ search: searchInput().props.value, position: filter('Position').props.value, teams: screen!.root.findByProps({ label: 'Team' }).props.selected, health: filter('Health').props.value })

beforeEach(() => { clearSessionCaches(); state.leagueId = 'league-a' })
afterEach(unmount)

it('keeps the Players search and filters when the screen is left and mounted again', async () => {
    await mount(React.createElement(PlayersScreen))
    await act(async () => {
        searchInput().props.onChangeText('James')
        filter('Position').props.onChange('C')
        filter('Team').props.onChange(['LAL'])
        filter('Health').props.onChange('healthy')
    })
    await unmount()
    await mount(React.createElement(PlayersScreen))
    expect(shown()).toEqual({ search: 'James', position: 'C', teams: ['LAL'], health: 'healthy' })
})

it.each([
    ['another league', () => { state.leagueId = 'league-b' }],
    ['a new signed-in session', () => clearSessionCaches()],
])('starts unfiltered in %s', async (_name, change) => {
    await mount(React.createElement(PlayersScreen))
    await act(async () => { filter('Position').props.onChange('C') })
    await unmount()
    change()
    await mount(React.createElement(PlayersScreen))
    expect(filter('Position').props.value).toBe('ALL')
})

it('keeps the rankings view and search across a remount', async () => {
    let rankings!: ReturnType<typeof useDynastyRankings>
    const Probe = () => { rankings = useDynastyRankings({ enabled: false, userId: 'user', memberId: 'member', leagueId: 'league-a', scoringSettings: null, teamCount: 12 }); return null }
    await mount(React.createElement(Probe))
    await act(async () => { rankings.setView('rookies-picks'); rankings.setQuery('Round 1') })
    await unmount()
    await mount(React.createElement(Probe))
    expect({ view: rankings.view, query: rankings.query }).toEqual({ view: 'rookies-picks', query: 'Round 1' })
})
