import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayersScreen from '@/components/screens/tabs/players'
import { playerRow } from '../helpers/fixtures'
import { findAllByLabel } from '../helpers/host-tree'

const router = vi.hoisted(() => ({ push: vi.fn(), setParams: vi.fn() }))
const searchCalls = vi.hoisted(() => [] as { includePlayerIds?: string[]; defaultAvailability?: string; enabled?: boolean }[])
const testState = vi.hoisted(() => ({ allPlayers: [] as ReturnType<typeof playerRow>[] }))
const quickAdd = vi.hoisted(() => ({ handleAdd: vi.fn(), handleClaim: vi.fn() }))
const savedApi = vi.hoisted(() => ({
    fetchSavedPlayerIds: vi.fn<() => Promise<string[]>>(),
    setPlayerSaved: vi.fn<(leagueId: string, playerId: string, saved: boolean) => Promise<boolean>>(),
}))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('react-native', () => ({ View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView', Image: 'Image', Platform: { OS: 'web' }, StyleSheet: { create: (x: unknown) => x }, useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => router, useLocalSearchParams: () => ({}) }))
vi.mock('@shopify/flash-list', () => ({
    FlashList: ({ data, renderItem, ListEmptyComponent, ListFooterComponent }: { data: unknown[]; renderItem: (x: unknown) => React.ReactNode; ListEmptyComponent: React.ReactNode; ListFooterComponent: React.ReactNode }) =>
        React.createElement(React.Fragment, null, data.length ? data.map((item, idx) => React.createElement(React.Fragment, { key: idx }, renderItem({ item }))) : ListEmptyComponent, ListFooterComponent),
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member-1' }, currentLeague: { id: 'league-1' }, loading: false, online: true, membershipValidated: true }) }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))
vi.mock('@/lib/saved-players', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/saved-players')>()
    return { ...actual, fetchSavedPlayerIds: savedApi.fetchSavedPlayerIds, setPlayerSaved: savedApi.setPlayerSaved }
})
vi.mock('@/hooks/use-player-search', () => ({
    usePlayerSearch: (_leagueId: string | null, _owned: unknown, _waivers: unknown, _memberId?: string, options?: { includePlayerIds?: string[]; defaultAvailability?: string; enabled?: boolean }) => {
        searchCalls.push({ includePlayerIds: options?.includePlayerIds, defaultAvailability: options?.defaultAvailability, enabled: options?.enabled })
        const players = options?.includePlayerIds
            ? testState.allPlayers.filter((player) => options.includePlayerIds!.includes(player.id))
            : testState.allPlayers
        return {
            support: { leagueId: 'league-1', ownedMap: new Map(), waiverIds: new Set<string>(), waiverClearsAt: new Map(), pendingClaimIds: new Set<string>(), transactionState: null },
            refresh: vi.fn(),
            results: { players, loading: false, refreshing: false, loadingMore: false, isSnapshot: false, error: null, retry: vi.fn(), refreshIfChanged: vi.fn() },
            search: { query: '', setQuery: vi.fn() },
            availabilityFilter: { value: options?.defaultAvailability ?? 'free_agents', setValue: vi.fn() },
            position: { value: 'ALL', setValue: vi.fn() },
            teamPicker: { selectedTeams: [], setSelectedTeams: vi.fn() },
            playing: { value: 'all', setValue: vi.fn() },
            health: { value: 'all', setValue: vi.fn() },
            toggles: { rookiesOnly: false, setRookiesOnly: vi.fn() },
            season: { value: null, setValue: vi.fn() },
            statsWindow: { days: null, setDays: vi.fn(), range: null },
            sort: { mode: 'fpts', dir: 'desc', setMode: vi.fn(), setDir: vi.fn() },
            activeFilterCount: 0,
            clearAllFilters: vi.fn(),
        }
    },
    useVisiblePlayerRows: (rows: unknown[]) => ({ rows }),
    SORT_OPTIONS: [],
}))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ adding: null, addBlockedReason: null, handleAdd: quickAdd.handleAdd, handleClaim: quickAdd.handleClaim, dropPickerPlayer: null, irModal: null }) }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }))
vi.mock('@/components/NoLeagueState', () => ({ NoLeagueState: 'NoLeagueState' }))
vi.mock('@/components/Motion', () => ({
    MotionPressable: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('Pressable', props, children),
    MotionView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('View', props, children),
}))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/Badge', () => ({ Badge: 'Badge', InjuryBadge: 'InjuryBadge' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))
vi.mock('@/components/ui/RetainedPanel', () => ({
    RetainedPanel: ({ active, children }: React.PropsWithChildren<{ active: boolean }>) => active ? React.createElement('View', { testID: 'active-panel' }, children) : null,
}))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusProvider: ({ children }: React.PropsWithChildren) => children, ScreenStatusOverlay: ({ children }: React.PropsWithChildren) => children, useScreenStatusScroll: () => ({ contentStyle: (x: unknown) => x }) }))
vi.mock('@/components/ui', () => ({
    Card: 'View',
    FilterSelect: 'FilterSelect',
    LoadingState: 'LoadingState',
    MultiSelect: 'MultiSelect',
    Page: ({ children }: React.PropsWithChildren) => React.createElement('View', null, children),
    PageHeader: ({ tabs }: { tabs?: React.ReactNode }) => React.createElement('View', null, tabs),
    SegmentedControl: ({ options, value, onChange }: { options: { label: string; value: string; badge?: number }[]; value: string; onChange: (next: string) => void }) =>
        React.createElement('View', { testID: 'players-tabs' }, options.map((opt) =>
            React.createElement('Pressable', {
                key: opt.value,
                testID: `tab-${opt.value}`,
                accessibilityRole: 'tab',
                accessibilityState: { selected: opt.value === value },
                badge: opt.badge,
                onPress: () => onChange(opt.value),
            }, React.createElement('Text', null, opt.label)))),
    usePageMetrics: () => ({ padX: 16, compact: true }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer | null = null

beforeEach(() => {
    vi.clearAllMocks()
    searchCalls.length = 0
    testState.allPlayers = [
        playerRow({ id: 'p-1', display_name: 'Alpha Guard' }),
        playerRow({ id: 'p-2', display_name: 'Beta Wing' }),
    ]
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => { store.set(key, value) },
            removeItem: (key: string) => { store.delete(key) },
            clear: () => { store.clear() },
            key: (index: number) => Array.from(store.keys())[index] ?? null,
            get length() { return store.size },
        },
    })
    savedApi.fetchSavedPlayerIds.mockResolvedValue([])
    savedApi.setPlayerSaved.mockImplementation(async (_leagueId, _playerId, saved) => saved)
})

afterEach(async () => {
    if (screen) await act(async () => { screen?.unmount() })
    screen = null
    vi.unstubAllGlobals()
})

describe('Players Saved tab', () => {
    it('shows the empty state in Saved tab and navigates back to Players on Browse players', async () => {
        await act(async () => { screen = create(React.createElement(PlayersScreen)) })

        const savedTab = screen!.root.findByProps({ testID: 'tab-saved' })
        await act(async () => { savedTab.props.onPress() })

        const empty = screen!.root.findByType('EmptyState' as React.ElementType)
        expect(empty.props.message).toBe('No saved players yet.')
        expect(empty.props.actionLabel).toBe('Browse players')

        await act(async () => { empty.props.onAction() })
        expect(screen!.root.findByProps({ testID: 'tab-players' }).props.accessibilityState).toEqual({ selected: true })
    })

    it('saves a player from Players tab, displays them in Saved tab, supports add and unsave', async () => {
        await act(async () => { screen = create(React.createElement(PlayersScreen)) })

        const saveAlpha = screen!.root.findByProps({ accessibilityLabel: 'Save Alpha Guard to saved list' })
        expect(saveAlpha.props.accessibilityState).toEqual({ selected: false, disabled: false })

        await act(async () => { saveAlpha.props.onPress() })
        expect(savedApi.setPlayerSaved).toHaveBeenCalledWith('league-1', 'p-1', true)
        expect(screen!.root.findByProps({ testID: 'tab-saved' }).props.badge).toBe(1)

        const savedTab = screen!.root.findByProps({ testID: 'tab-saved' })
        await act(async () => { savedTab.props.onPress() })

        const savedSearchCall = searchCalls.find((call) => call.includePlayerIds !== undefined)
        expect(savedSearchCall).toEqual({ includePlayerIds: ['p-1'], defaultAvailability: 'all', enabled: true })

        expect(findAllByLabel(screen!.root, 'Open Alpha Guard')).toHaveLength(1)
        expect(findAllByLabel(screen!.root, 'Open Beta Wing')).toHaveLength(0)

        const claimAlpha = screen!.root.findByProps({ accessibilityLabel: 'Claim Alpha Guard' })
        await act(async () => { claimAlpha.props.onPress() })
        expect(quickAdd.handleAdd).toHaveBeenCalledWith(testState.allPlayers[0])

        const unsaveAlpha = screen!.root.findByProps({ accessibilityLabel: 'Remove Alpha Guard from saved list' })
        expect(unsaveAlpha.props.accessibilityState).toEqual({ selected: true, disabled: false })
        await act(async () => { unsaveAlpha.props.onPress() })

        expect(savedApi.setPlayerSaved).toHaveBeenCalledWith('league-1', 'p-1', false)
        expect(screen!.root.findByType('EmptyState' as React.ElementType).props.message).toBe('No saved players yet.')
    })
})
