// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllByLabel } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayersScreen from '@/components/screens/tabs/players'
import { playerRow } from '../helpers/fixtures'

const router = vi.hoisted(() => ({ push: vi.fn(), setParams: vi.fn() }))
const searchCalls = vi.hoisted(() => [] as { includePlayerIds?: string[]; defaultAvailability?: string; enabled?: boolean }[])
const testState = vi.hoisted(() => ({ allPlayers: [] as ReturnType<typeof playerRow>[] }))
const quickAdd = vi.hoisted(() => ({ handleAdd: vi.fn(), handleClaim: vi.fn() }))
const savedApi = vi.hoisted(() => ({
    fetchSavedPlayerIds: vi.fn<() => Promise<string[]>>(),
    setPlayerSaved: vi.fn<(leagueId: string, playerId: string, saved: boolean) => Promise<boolean>>(),
}))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => router, useLocalSearchParams: () => ({}) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member-1' }, currentLeague: { id: 'league-1' }, loading: false, online: true, membershipValidated: true }) }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))
vi.mock('@/lib/saved-players', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/saved-players')>()
    return { ...actual, fetchSavedPlayerIds: savedApi.fetchSavedPlayerIds, setPlayerSaved: savedApi.setPlayerSaved }
})
vi.mock('@/hooks/use-player-search', async () => { return ({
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
}) })
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ isAdding: () => false, addBlockedReason: null, handleAdd: quickAdd.handleAdd, handleClaim: quickAdd.handleClaim, dropPickerPlayer: null, irModal: null }) }))
vi.mock('@/components/QuickAddModals', () => ({ QuickAddModals: () => null }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/Motion', () => ({
    PressButton: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('button', props, children),
    MotionView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props, children),
}))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge'), InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))
vi.mock('@/components/ui/RetainedPanel', () => ({
    RetainedPanel: ({ active, children }: React.PropsWithChildren<{ active: boolean }>) => active ? React.createElement('div', { 'data-testid': 'active-panel' }, children) : null,
}))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusProvider: ({ children }: React.PropsWithChildren) => children, ScreenStatusOverlay: ({ children }: React.PropsWithChildren) => children, useScreenStatusScroll: () => ({ contentStyle: (x: unknown) => x }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Card: 'div',
    FilterSelect: mockHost('FilterSelect'),
    LoadingState: mockHost('LoadingState'),
    MultiSelect: mockHost('MultiSelect'),
    Page: ({ children }: React.PropsWithChildren) => React.createElement('div', null, children),
    PageHeader: ({ tabs }: { tabs?: React.ReactNode }) => React.createElement('div', null, tabs),
    SegmentedControl: ({ options, value, onChange }: { options: { label: string; value: string; badge?: number }[]; value: string; onChange: (next: string) => void }) =>
        React.createElement('div', { 'data-testid': 'players-tabs' }, options.map((opt) =>
            React.createElement('button', {
                key: opt.value,
                'data-testid': `tab-${opt.value}`,
                role: 'tab',
                'aria-selected': opt.value === value,
                'data-badge': opt.badge,
                onClick: () => onChange(opt.value),
            }, React.createElement('span', null, opt.label)))),
    usePageMetrics: () => ({ padX: 16, compact: true }),
}) })


let screen: RenderResult | null = null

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
    // Back from a profile can restore the rows before the bookmark check completes.
    it('counts the visible rows during that check without enabling removals', async () => {
        savedApi.fetchSavedPlayerIds.mockResolvedValueOnce(['p-1', 'p-2'])
        await act(async () => { screen = render(React.createElement(PlayersScreen)) })
        await act(async () => { fireEvent.click(screen!.getByTestId('tab-saved')) })
        expect(screen!.getByText('2 players')).toBeTruthy()
        screen!.unmount()
        const check = Promise.withResolvers<string[]>()
        savedApi.fetchSavedPlayerIds.mockReturnValueOnce(check.promise)
        await act(async () => { screen = render(React.createElement(PlayersScreen)) })
        expect(screen!.getByLabelText('Remove Alpha Guard from saved list').getAttribute('aria-disabled')).toBe('true')
        expect(screen!.getByText('2 players').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('true')
        await act(async () => check.resolve(['p-1']))
        expect(screen!.getByText('1 player').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false')
    })

    it('shows the empty state in Saved tab and navigates back to Players on Browse players', async () => {
        await act(async () => { screen = render(React.createElement(PlayersScreen)) })

        const savedTab = screen!.baseElement.querySelector<HTMLElement>('[data-testid="tab-saved"]')!
        await act(async () => { fireEvent.click(savedTab) })

        const empty = findMock(screen!.baseElement, 'EmptyState')
        expect(empty.props.message).toBe('No saved players yet.')
        expect(empty.props.actionLabel).toBe('Browse players')

        await act(async () => { empty.props.onAction() })
        expect(screen!.baseElement.querySelector<HTMLElement>('[data-testid="tab-players"]')!.getAttribute('aria-selected')).toBe('true')
    })

    it('saves a player from Players tab, displays them in Saved tab, supports add and unsave', async () => {
        await act(async () => { screen = render(React.createElement(PlayersScreen)) })

        const saveAlpha = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Save Alpha Guard to saved list"]')!
        expect([saveAlpha.getAttribute('aria-selected'), saveAlpha.getAttribute('aria-disabled')]).toEqual(['false', 'false'])

        await act(async () => { fireEvent.click(saveAlpha) })
        expect(savedApi.setPlayerSaved).toHaveBeenCalledWith('league-1', 'p-1', true)
        expect(screen!.baseElement.querySelector<HTMLElement>('[data-testid="tab-saved"]')!.getAttribute('data-badge')).toBe('1')

        const savedTab = screen!.baseElement.querySelector<HTMLElement>('[data-testid="tab-saved"]')!
        await act(async () => { fireEvent.click(savedTab) })

        const savedSearchCall = searchCalls.find((call) => call.includePlayerIds !== undefined)
        expect(savedSearchCall).toEqual({ includePlayerIds: ['p-1'], defaultAvailability: 'all', enabled: true })

        expect(findAllByLabel(screen!.baseElement, 'Open Alpha Guard')).toHaveLength(1)
        expect(findAllByLabel(screen!.baseElement, 'Open Beta Wing')).toHaveLength(0)

        const claimAlpha = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Claim Alpha Guard"]')!
        await act(async () => { fireEvent.click(claimAlpha) })
        expect(quickAdd.handleAdd).toHaveBeenCalledWith(testState.allPlayers[0])

        const unsaveAlpha = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Remove Alpha Guard from saved list"]')!
        expect([unsaveAlpha.getAttribute('aria-selected'), unsaveAlpha.getAttribute('aria-disabled')]).toEqual(['true', 'false'])
        await act(async () => { fireEvent.click(unsaveAlpha) })

        expect(savedApi.setPlayerSaved).toHaveBeenCalledWith('league-1', 'p-1', false)
        expect(findMock(screen!.baseElement, 'EmptyState').props.message).toBe('No saved players yet.')
    })
})
