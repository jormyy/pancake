// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { findAllByText, findAllByLabel, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PlayersScreen from '@/components/screens/tabs/players'

const state = vi.hoisted(() => ({ support: {} as Record<string, unknown>, search: {} as Record<string, unknown>, retry: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' }, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member' }, currentLeague: { id: 'league' }, loading: false, online: true, membershipValidated: true }) }))
vi.mock('@/hooks/use-focus-async-data', () => ({ useFocusAsyncData: () => state.support }))
vi.mock('@/hooks/use-player-search', async () => { return ({
    usePlayerSearch: () => ({ support: state.support.data, refresh: state.refresh, results: { ...state.search, loading: state.search.loading || state.support.loading, refreshing: state.search.refreshing || state.support.refreshing, isSnapshot: state.search.isSnapshot || state.support.isSnapshot, error: state.search.error ?? state.support.error }, search: { query: '', setQuery: vi.fn() }, availabilityFilter: { value: 'free_agents', setValue: vi.fn() }, position: { value: 'ALL' }, teamPicker: { selectedTeams: [] }, playing: { value: 'all' }, health: { value: 'all' }, toggles: {}, season: { value: null }, statsWindow: { days: null, setDays: vi.fn(), range: null }, sort: { mode: 'fpts', dir: 'desc' }, activeFilterCount: 0 }),
    useVisiblePlayerRows: (rows: unknown[]) => ({ rows }), SORT_OPTIONS: [],
}) })
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ isAdding: () => false, dropPickerPlayer: null, irModal: null }) }))
vi.mock('@/hooks/use-roster-hold-check', () => ({ useRosterHoldCheck: () => ({ conflicts: [], checking: false, recheck: vi.fn(), withdraw: vi.fn(), withdrawingTradeId: null, withdrawNotice: null }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/pickup', () => ({ addLimitSummary: () => '' }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/PlayerSearchItem', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerSearchItem: mockHost('PlayerSearchItem'), playerRowGeometry: { identityHeight: 44, statHeight: 20, rowGap: 8, paddingY: 8 } }) })
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: () => null }))
vi.mock('@/components/DropPlayerPickerModal', () => ({ DropPlayerPickerModal: () => null }))
vi.mock('@/components/dynasty/DynastyHub', () => ({ DynastyHub: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))
vi.mock('@/components/ui/RetainedPanel', () => ({ RetainedPanel: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusProvider: ({ children }: React.PropsWithChildren) => children, ScreenStatusOverlay: ({ children }: React.PropsWithChildren) => children, useScreenStatusScroll: () => ({ contentStyle: (x: unknown) => x }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Card: 'div', FilterSelect: mockHost('FilterSelect'), LoadingState: mockHost('LoadingState'), MultiSelect: mockHost('MultiSelect'), Page: mockHost('Page'), PageHeader: () => null, SegmentedControl: () => null, usePageMetrics: () => ({ padX: 16, compact: true }) }) })
let screen: RenderResult | undefined
const empty = () => findAllMocks(screen!.baseElement, 'EmptyState')
const messages = () => empty().map(node => node.props.message)
const render = async () => { await act(async () => { if (screen) screen.rerender(React.createElement(PlayersScreen)); else screen = mount(React.createElement(PlayersScreen)) }) }
beforeEach(() => {
    vi.clearAllMocks()
    state.support = { data: { leagueId: 'league', ownedMap: new Map(), waiverIds: new Set(), waiverClearsAt: new Map(), pendingClaimIds: new Set() }, loading: false, refreshing: false, isSnapshot: false, error: null, refresh: state.refresh, refreshIfStale: state.refresh, markStale: vi.fn() }
    state.search = { players: [], loading: false, refreshing: false, isSnapshot: false, error: null, retry: state.retry, refreshIfChanged: vi.fn() }
})
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined })

it.each(['refreshing', 'isSnapshot'])('does not declare the pool empty while search %s', async field => {
    state.search[field] = true
    await render()
    expect(messages()).not.toContain('No free agents right now.')
    expect(messages()).toContain('Loading players…')
})

it.each(['loading', 'refreshing', 'isSnapshot'])('does not declare the pool empty while support %s', async field => {
    state.support[field] = true
    await render()
    expect(messages()).not.toContain('No free agents right now.')
    expect(messages()).toContain('Loading players…')
})

it('replaces a previously confirmed empty result with loading during revalidation', async () => {
    await render()
    expect(messages()).toContain('No free agents right now.')
    state.search = { ...state.search, isSnapshot: true, refreshing: true }
    await render()
    expect(messages()).not.toContain('No free agents right now.')
    expect(messages()).toContain('Loading players…')
})

it('shows a retry after support refresh fails even with an older support snapshot', async () => {
    state.support = { ...state.support, error: new Error('ownership unavailable'), isSnapshot: true }
    await render()
    const failure = empty().find(node => node.props.actionLabel === 'Retry')
    expect(failure).toBeDefined()
    expect(messages()).not.toContain('No free agents right now.')
    await act(async () => failure!.props.onAction())
    expect(state.refresh).toHaveBeenCalledOnce()
    expect(state.retry).toHaveBeenCalledOnce()
})

it('keeps a retry visible when a failed search is still marked loading', async () => {
    state.search = { ...state.search, loading: true, error: new Error('search unavailable'), isSnapshot: true }
    await render()
    expect(messages()).toContain('Players could not load.')
    expect(empty()[0].props.actionLabel).toBe('Retry')
})

it('shows the empty state only after search and support both confirm it', async () => {
    await render()
    expect(messages()).toEqual(['No free agents right now.'])
})

it('retains visible players through support refresh and exposes a failed refresh', async () => {
    state.search.players = [{ id: 'free', display_name: 'Available' }]
    await render()
    state.support = { ...state.support, refreshing: true, isSnapshot: true }
    await render()
    expect(findAllMocks(screen!.baseElement, 'PlayerSearchItem')).toHaveLength(1)
    state.support = { ...state.support, refreshing: false, error: new Error('support failed') }
    await render()
    expect(findAllMocks(screen!.baseElement, 'PlayerSearchItem')).toHaveLength(1)
    expect(findAllByLabel(screen!.baseElement, 'Refresh player data')).toHaveLength(1)
    expect(messages()).not.toContain('No free agents right now.')
})

it('shows pagination progress without removing the existing players', async () => {
    state.search = { ...state.search, players: [{ id: 'free', display_name: 'Available' }], loadingMore: true }
    await render()
    expect(findAllMocks(screen!.baseElement, 'PlayerSearchItem')).toHaveLength(1)
    expect(findAllByText(screen!.baseElement, 'Loading more players…').length).toBeGreaterThan(0)
})

it('shows one plain status line with saved rows during background refresh', async () => {
    state.support.data = { ...(state.support.data as object), transactionState: { waiverMode: 'faab', faabBalance: 100, weeklyAddCount: 0, weeklyAddLimit: 7 } }
    state.search = { ...state.search, players: Array.from({ length: 20 }, (_, id) => ({ id: String(id), stats_season_year: 2027 })), refreshing: true }
    await render()
    const labels = textHosts(screen!.baseElement).map(node => String(node.textContent))
    expect(labels).toContain('20 players · 0/7 adds · $100 FAAB')
})

it('keeps a period preview separate from matches and disables every action on its rows', async () => {
    state.search = { ...state.search, previousRows: [{ id: 'known', display_name: 'Known' }], isSnapshot: true, preview: true }
    await render()
    const rows = findAllMocks(screen!.baseElement, 'PlayerSearchItem')
    expect(rows).toHaveLength(1)
    expect(rows[0].props).toMatchObject({ addDisabled: true, saveDisabled: true, preview: true })
    expect(findAllByText(screen!.baseElement, 'Previous results')).toHaveLength(1)
})
