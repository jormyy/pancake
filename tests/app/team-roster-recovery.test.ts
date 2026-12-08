import { clearPersistentCaches, writePersistentCache } from '@/lib/persistent-cache'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TeamRosterScreen from '@/components/screens/modals/team-roster'
import type { RosterPlayer } from '@/lib/roster'

const mocks = vi.hoisted(() => ({
    context: {
        current: { id: 'own-member' } as { id: string } | null,
        currentLeague: { id: 'league-a' } as { id: string; roster_size?: number; ir_slots?: number; taxi_slots?: number } | null,
        membershipStatus: 'available', refresh: vi.fn(),
    },
    params: { memberId: 'other-member', teamName: 'Other team' },
    changeListener: null as ((change: { topic: string; scopes: { member_id?: string }[] | null; details?: { resource: string; season_id: string }[] }) => void) | null,
    getRoster: vi.fn(),
    getStats: vi.fn(),
}))
vi.mock('@/lib/session-cache-registry', async original => ({ ...await original<typeof import('@/lib/session-cache-registry')>(), sessionOwner: () => 'account' }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: async (scope: { leagueId: string; params: { targetMemberId: string } }) => {
    const roster = await mocks.getRoster(scope.params.targetMemberId, scope.leagueId)
    const stats = await mocks.getStats()
    return { roster, avgMap: Object.fromEntries(stats.avgMap), avgStatsMap: Object.fromEntries(stats.avgStatsMap) }
} }))
vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
    View: 'View', Text: 'Text', ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles },
}))
vi.mock('expo-router', () => ({ useLocalSearchParams: () => mocks.params, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => mocks.context }))
vi.mock('@/lib/league-changes', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/league-changes')>(), listenForLeagueChanges: (_league: string, listener: typeof mocks.changeListener) => {
    mocks.changeListener = listener; return () => { mocks.changeListener = null }
} }))
vi.mock('@/lib/league', () => ({ isTradingClosed: () => false }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.getRoster }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: mocks.getStats }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/roster/RosterItems', () => ({ ReadOnlyRosterPlayerItem: 'RosterPlayer', RosterSectionBand: 'RosterSectionBand' }))
vi.mock('@/components/ui', () => ({
    Button: 'Button', LoadingState: 'LoadingState', Page: 'Page', PageHeader: 'PageHeader', ErrorBanner: 'ErrorBanner',
    usePageMetrics: () => ({ padX: 16, compact: false }),
}))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: 'ScreenErrorFallback' }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roster: RosterPlayer[] = [{
    id: 'roster-one', is_on_ir: false, is_on_taxi: false, acquired_via: 'draft',
    players: { id: 'player-one', display_name: 'Player One', position: 'PG', eligible_positions: ['PG'],
        nba_team: 'BOS', injury_status: null, nba_id: null, nba_draft_number: null, years_exp: 1 },
}]

describe('team roster read recovery', () => {
    let screen: ReactTestRenderer
    beforeEach(() => {
        clearPersistentCaches()
        vi.clearAllMocks()
        mocks.context.current = { id: 'own-member' }
        mocks.context.currentLeague = { id: 'league-a' }
        mocks.context.membershipStatus = 'available'
        mocks.params.memberId = 'other-member'
        mocks.getRoster.mockResolvedValue(roster)
        mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })
    const mount = async () => { await act(async () => { screen = create(React.createElement(TeamRosterScreen)) }) }
    const empty = () => screen.root.findAll((node) => node.props.message === 'No players yet')
    const retry = () => screen.root.findAll((node) => typeof node.props.onRetry === 'function')

    it('distinguishes a roster failure from an empty team and retries the real read', async () => {
        mocks.getRoster.mockRejectedValueOnce(new Error('roster read failed'))
        await mount()
        expect(empty()).toHaveLength(0)
        expect(screen.root.findAll((node) => node.props.label === 'Active roster')).toHaveLength(0)
        expect(retry()).toHaveLength(1)
        await act(async () => retry()[0].props.onRetry())
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)
        expect(screen.root.findAll((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
        expect(retry()).toHaveLength(0)
    })

    it('retains roster identities when averages fail and offers retry', async () => {
        writePersistentCache('pancake:team-roster:v1:own-member:league-a:other-member', { roster, averages: [], stats: [] })
        mocks.getStats.mockRejectedValueOnce(new Error('averages read failed'))
        await mount()
        expect(screen.root.findAll((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
        expect(empty()).toHaveLength(0)
        expect(retry()).toHaveLength(1)
        await act(async () => retry()[0].props.onRetry())
        expect(mocks.getStats).toHaveBeenCalledTimes(2)
        expect(retry()).toHaveLength(0)
    })

    it('still shows the empty team state after a successful empty read', async () => {
        mocks.getRoster.mockResolvedValue([])
        await mount()
        expect(empty()).toHaveLength(1)
        expect(retry()).toHaveLength(0)
    })

    it('keeps known players when the averages retry cannot refresh the roster', async () => {
        writePersistentCache('pancake:team-roster:v1:own-member:league-a:other-member', { roster, averages: [], stats: [] })
        mocks.getStats.mockRejectedValueOnce(new Error('averages read failed'))
        await mount()
        mocks.getRoster.mockRejectedValueOnce(new Error('roster retry failed'))
        await act(async () => retry()[0].props.onRetry())
        expect(screen.root.findAll((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
        expect(retry()).toHaveLength(1)
        expect(empty()).toHaveLength(0)
    })

    it('waits for membership before reporting roster contents', async () => {
        mocks.context.current = null
        mocks.context.currentLeague = null
        mocks.context.membershipStatus = 'loading'
        await mount()
        expect(empty()).toHaveLength(0)
        expect(retry()).toHaveLength(0)
        expect(screen.root.findAllByProps({ children: 'Join a league to view team rosters.' })).toHaveLength(0)
        expect(screen.root.findAllByType('LoadingState' as React.ElementType)).toHaveLength(1)
        expect(mocks.getRoster).not.toHaveBeenCalled()
        mocks.context.current = { id: 'own-member' }
        mocks.context.currentLeague = { id: 'league-a' }
        mocks.context.membershipStatus = 'available'
        await act(async () => { screen.update(React.createElement(TeamRosterScreen)) })
        expect(mocks.getRoster).toHaveBeenCalledWith('other-member', 'league-a')
        expect(screen.root.findAll((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
    })

    it('retries missing league access without claiming an empty team', async () => {
        mocks.context.current = null
        mocks.context.currentLeague = null
        mocks.context.membershipStatus = 'unavailable'
        await mount()
        expect(empty()).toHaveLength(0)
        expect(retry()).toHaveLength(1)
        await act(async () => retry()[0].props.onRetry())
        expect(mocks.context.refresh).toHaveBeenCalledTimes(1)
        expect(mocks.getRoster).not.toHaveBeenCalled()
    })

    it('does not retain a different team after a failed read', async () => {
        await mount()
        mocks.params.memberId = 'another-member'
        mocks.getRoster.mockRejectedValueOnce(new Error('new team read failed'))
        await act(async () => { screen.update(React.createElement(TeamRosterScreen)) })
        expect(screen.root.findAll((node) => node.props.item?.id === 'roster-one')).toHaveLength(0)
        expect(empty()).toHaveLength(0)
        expect(retry()).toHaveLength(1)
    })
})

describe('team roster slot capacity', () => {
    let screen: ReactTestRenderer
    beforeEach(() => {
        clearPersistentCaches()
        vi.clearAllMocks()
        mocks.context.current = { id: 'own-member' }
        mocks.context.currentLeague = { id: 'league-a', roster_size: 3, ir_slots: 2, taxi_slots: 2 }
        mocks.getRoster.mockResolvedValue([])
        mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    })
    afterEach(async () => { await act(async () => screen?.unmount()) })
    const mount = async () => { await act(async () => { screen = create(React.createElement(TeamRosterScreen)) }) }
    const counts = () => Object.fromEntries(['roster', 'IR', 'taxi'].map((kind) => [kind,
        screen.root.findAllByType('Text' as React.ElementType).filter((node) => node.props.children === `Empty ${kind} slot`).length,
    ]))
    it('shows all active, IR and taxi places after a successful empty read', async () => {
        await mount()
        expect(counts()).toEqual({ roster: 3, IR: 2, taxi: 2 })
    })
    it('keeps one row for each unfilled place with occupied reserves', async () => {
        mocks.getRoster.mockResolvedValue([roster[0], { ...roster[0], id: 'ir', is_on_ir: true }, { ...roster[0], id: 'taxi', is_on_taxi: true }])
        await mount()
        expect(counts()).toEqual({ roster: 2, IR: 1, taxi: 1 })
    })
    it('omits zero-capacity sections', async () => {
        mocks.context.currentLeague = { id: 'league-a', roster_size: 0, ir_slots: 0, taxi_slots: 0 }
        await mount()
        expect(counts()).toEqual({ roster: 0, IR: 0, taxi: 0 })
        expect(screen.root.findAllByType('RosterSectionBand' as React.ElementType)).toHaveLength(0)
    })
})


const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; return { useDraftActivity: () => ({ ...gate, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => { activity.active = true; activity.epoch = 0 })

it('defers team reads while inactive and consumes one pending refresh on return', async () => {
    vi.clearAllMocks()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    activity.active = false
    mocks.getRoster.mockResolvedValue([])
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(TeamRosterScreen)) })
    expect(mocks.getRoster).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    await act(async () => { view.update(React.createElement(TeamRosterScreen)) })
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => { view.unmount() })
})

it('does not reload a team when an unchanged league object is replaced', async () => {
    vi.clearAllMocks()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    mocks.getRoster.mockResolvedValue([])
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(TeamRosterScreen)) })
    mocks.context.currentLeague = { id: 'league-a' }
    await act(async () => view.update(React.createElement(TeamRosterScreen)))
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => view.unmount())
})

it('revalidates relevant roster changes and coalesces suspended changes into the return load', async () => {
    vi.clearAllMocks()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    mocks.params.memberId = 'other-member'
    mocks.getRoster.mockResolvedValue([])
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(TeamRosterScreen)) })
    await act(async () => mocks.changeListener?.({ topic: 'inventory', scopes: null, details: [{ resource: 'activity', season_id: 'season' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => mocks.changeListener?.({ topic: 'roster', scopes: [{ member_id: 'unrelated-member' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => mocks.changeListener?.({ topic: 'roster', scopes: [{ member_id: 'other-member' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(2)
    activity.active = false; activity.epoch += 1
    await act(async () => view.update(React.createElement(TeamRosterScreen)))
    await act(async () => { mocks.changeListener?.({ topic: 'inventory', scopes: null }); mocks.changeListener?.({ topic: 'roster', scopes: null }) })
    expect(mocks.getRoster).toHaveBeenCalledTimes(2)
    activity.active = true; activity.epoch += 1
    await act(async () => view.update(React.createElement(TeamRosterScreen)))
    expect(mocks.getRoster).toHaveBeenCalledTimes(3)
    await act(async () => view.unmount())
})

it('paints a saved team roster throughout a pending remount refresh', async () => {
    clearPersistentCaches()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    mocks.params.memberId = 'other-member'
    mocks.getRoster.mockResolvedValue(roster)
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(TeamRosterScreen)) })
    await act(async () => view.unmount())
    mocks.getRoster.mockReturnValue(new Promise(() => {}))
    await act(async () => { view = create(React.createElement(TeamRosterScreen)) })
    expect(view.root.findAllByType('LoadingState' as React.ElementType)).toHaveLength(0)
    expect(view.root.findAll(node => node.props.item?.id === 'roster-one')).toHaveLength(1)
    expect(view.root.findAll(node => node.props['aria-busy'] === true)).toHaveLength(1)
    await act(async () => view.unmount())
})
