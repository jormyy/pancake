// @vitest-environment happy-dom
import { clearPersistentCaches, writePersistentCache } from '@/lib/persistent-cache'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, findAllByText } from '@/tests/helpers/dom-tree'
import { findAllMocks, allMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TeamRosterScreen from '@/components/screens/modals/team-roster'
import { clearTradeComposerDraft, readTradeComposerDraft } from '@/lib/trade-composer-draft'
import { storedDraftYear } from '@/lib/picks'
import type { RosterPlayer } from '@/lib/roster'
import type { TradePickItem } from '@/lib/trades'

const mocks = vi.hoisted(() => ({
    context: {
        current: { id: 'own-member', team_name: 'Own Team' } as { id: string; team_name?: string | null } | null,
        currentLeague: { id: 'league-a' } as { id: string; roster_size?: number; ir_slots?: number; taxi_slots?: number } | null,
        online: true, membershipValidated: true, membershipStatus: 'available', refresh: vi.fn(),
    },
    params: { memberId: 'other-member', teamName: 'Other team' } as { memberId: string; teamName?: string },
    changeListener: null as ((change: {
        topic: string
        scopes: { member_id?: string }[] | null
        details?: { resource: string; season_id: string; member_id?: string }[] | null
        changes?: { topic: string; scope?: { topics?: string[] } }[]
    }) => void) | null,
    push: vi.fn(), tradable: vi.fn(), closed: false,
    getRoster: vi.fn(),
    getPicks: vi.fn(),
    getStats: vi.fn(),
}))
vi.mock('@/lib/session-cache-registry', async original => ({ ...await original<typeof import('@/lib/session-cache-registry')>(), sessionOwner: () => 'account' }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: async (scope: { leagueId: string; params: { targetMemberId: string } }) => {
    const roster = await mocks.getRoster(scope.params.targetMemberId, scope.leagueId)
    const picks = await mocks.getPicks(scope.params.targetMemberId, scope.leagueId)
    const stats = await mocks.getStats()
    return { roster, picks, context: { leagueId: scope.leagueId, memberId: 'own-member', seasonId: 'season', stale: false }, avgMap: Object.fromEntries(stats.avgMap), avgStatsMap: Object.fromEntries(stats.avgStatsMap) }
} }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => mocks.params, useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => mocks.context }))
vi.mock('@/lib/league-changes', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/league-changes')>(), listenForLeagueChanges: (_league: string, listener: typeof mocks.changeListener) => {
    mocks.changeListener = listener; return () => { mocks.changeListener = null }
} }))
vi.mock('@/lib/league', () => ({
    isTradingClosed: () => mocks.closed,
    fetchUserLeagues: async () => [{ id: 'own-member', leagues: mocks.context.currentLeague }],
    getLeagueMembers: async () => [{ id: 'own-member', user_id: 'account' }, { id: 'other-member', user_id: 'other-account', team_name: 'Other team' }],
}))
vi.mock('@/lib/trades', () => ({ getPicksForMembers: mocks.tradable, getCurrentSeasonId: async () => 'season' }))
vi.mock('@/lib/shared/season', () => ({ invalidateSeasonCache: vi.fn() }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.getRoster }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: mocks.getStats }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/roster/RosterItems', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    ReadOnlyRosterPlayerItem: mockHost('RosterPlayer'),
    RosterPickItem: mockHost('RosterPickItem'),
    RosterSectionBand: mockHost('RosterSectionBand'),
}) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Button: mockHost('Button'), LoadingState: mockHost('LoadingState'), Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), ErrorBanner: mockHost('ErrorBanner'),
    usePageMetrics: () => ({ padX: 16, compact: false }),
}) })
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ScreenErrorFallback', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenErrorFallback: mockHost('ScreenErrorFallback') }) })


const roster: RosterPlayer[] = [{
    id: 'roster-one', is_on_ir: false, is_on_taxi: false, acquired_via: 'draft',
    players: { id: 'player-one', display_name: 'Player One', position: 'PG', eligible_positions: ['PG'],
        nba_team: 'BOS', injury_status: null, nba_id: null, nba_draft_number: null, years_exp: 1 },
}]

describe('team roster read recovery', () => {
    let screen: RenderResult
    beforeEach(() => {
        clearPersistentCaches()
        vi.clearAllMocks()
        mocks.context.current = { id: 'own-member', team_name: 'Own Team' }
        mocks.context.currentLeague = { id: 'league-a' }
        mocks.context.membershipStatus = 'available'
        mocks.params.memberId = 'other-member'
        mocks.params.teamName = 'Other team'
        mocks.getRoster.mockResolvedValue(roster)
        mocks.getPicks.mockResolvedValue([])
        mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })
    const mount = async () => { await act(async () => { screen = render(React.createElement(TeamRosterScreen)) }) }
    const empty = () => allMocks(screen.baseElement).filter((node) => node.props.message === 'No players yet')
    const retry = () => allMocks(screen.baseElement).filter((node) => typeof node.props.onRetry === 'function')

    it('distinguishes a roster failure from an empty team and retries the real read', async () => {
        mocks.getRoster.mockRejectedValueOnce(new Error('roster read failed'))
        await mount()
        expect(empty()).toHaveLength(0)
        expect(allMocks(screen.baseElement).filter((node) => node.props.label === 'Active roster')).toHaveLength(0)
        expect(retry()).toHaveLength(1)
        await act(async () => retry()[0].props.onRetry())
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)
        expect(allMocks(screen.baseElement).filter((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
        expect(retry()).toHaveLength(0)
    })

    it('retains roster identities when averages fail and offers retry', async () => {
        writePersistentCache('pancake:team-roster:v1:own-member:league-a:other-member', { roster, averages: [], stats: [] })
        mocks.getStats.mockRejectedValueOnce(new Error('averages read failed'))
        await mount()
        expect(allMocks(screen.baseElement).filter((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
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
        expect(allMocks(screen.baseElement).filter((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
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
        expect(findAllByText(screen.baseElement, 'Join a league to view team rosters.')).toHaveLength(0)
        expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(1)
        expect(mocks.getRoster).not.toHaveBeenCalled()
        mocks.context.current = { id: 'own-member' }
        mocks.context.currentLeague = { id: 'league-a' }
        mocks.context.membershipStatus = 'available'
        await act(async () => { screen.rerender(React.createElement(TeamRosterScreen)) })
        expect(mocks.getRoster).toHaveBeenCalledWith('other-member', 'league-a')
        expect(allMocks(screen.baseElement).filter((node) => node.props.item?.id === 'roster-one')).toHaveLength(1)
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
        await act(async () => { screen.rerender(React.createElement(TeamRosterScreen)) })
        expect(allMocks(screen.baseElement).filter((node) => node.props.item?.id === 'roster-one')).toHaveLength(0)
        expect(empty()).toHaveLength(0)
        expect(retry()).toHaveLength(1)
    })
})

describe('team roster slot capacity', () => {
    let screen: RenderResult
    beforeEach(() => {
        clearPersistentCaches()
        vi.clearAllMocks()
        mocks.context.current = { id: 'own-member', team_name: 'Own Team' }
        mocks.context.currentLeague = { id: 'league-a', roster_size: 3, ir_slots: 2, taxi_slots: 2 }
        mocks.params.memberId = 'other-member'
        mocks.params.teamName = 'Other team'
        mocks.getRoster.mockResolvedValue([])
        mocks.getPicks.mockResolvedValue([])
        mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    })
    afterEach(async () => { await act(async () => screen?.unmount()) })
    const mount = async () => { await act(async () => { screen = render(React.createElement(TeamRosterScreen)) }) }
    const counts = () => Object.fromEntries(['roster', 'IR', 'taxi'].map((kind) => [kind,
        [...screen.baseElement.querySelectorAll<HTMLElement>('span')].filter((node) => node.textContent === `Empty ${kind} slot`).length,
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
        expect(
            findAllMocks(screen.baseElement, 'RosterSectionBand')
                .filter((node) => ['Active roster', 'Injured reserve', 'Taxi squad'].includes(node.props.label)),
        ).toHaveLength(0)
    })
})


const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; return { useDraftActivity: () => ({ ...gate, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => {
    activity.active = true
    activity.epoch = 0
    mocks.getPicks.mockResolvedValue([])
})

it('defers team reads while inactive and consumes one pending refresh on return', async () => {
    vi.clearAllMocks()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    activity.active = false
    mocks.getRoster.mockResolvedValue([])
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TeamRosterScreen)) })
    expect(mocks.getRoster).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    await act(async () => { view.rerender(React.createElement(TeamRosterScreen)) })
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => { view.unmount() })
})

it('does not reload a team when an unchanged league object is replaced', async () => {
    vi.clearAllMocks()
    mocks.context.current = { id: 'own-member' }
    mocks.context.currentLeague = { id: 'league-a' }
    mocks.getRoster.mockResolvedValue([])
    mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TeamRosterScreen)) })
    mocks.context.currentLeague = { id: 'league-a' }
    await act(async () => view.rerender(React.createElement(TeamRosterScreen)))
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
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TeamRosterScreen)) })
    await act(async () => mocks.changeListener?.({ topic: 'inventory', scopes: null, details: [{ resource: 'activity', season_id: 'season' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => mocks.changeListener?.({ topic: 'roster', scopes: [{ member_id: 'unrelated-member' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => mocks.changeListener?.({ topic: 'roster', scopes: [{ member_id: 'other-member' }] }))
    expect(mocks.getRoster).toHaveBeenCalledTimes(2)
    activity.active = false; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(TeamRosterScreen)))
    await act(async () => { mocks.changeListener?.({ topic: 'inventory', scopes: null }); mocks.changeListener?.({ topic: 'roster', scopes: null }) })
    expect(mocks.getRoster).toHaveBeenCalledTimes(2)
    activity.active = true; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(TeamRosterScreen)))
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
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TeamRosterScreen)) })
    await act(async () => view.unmount())
    mocks.getRoster.mockReturnValue(new Promise(() => {}))
    await act(async () => { view = render(React.createElement(TeamRosterScreen)) })
    expect(findAllMocks(view.baseElement, 'LoadingState')).toHaveLength(0)
    expect(allMocks(view.baseElement).filter(node => node.props.item?.id === 'roster-one')).toHaveLength(1)
    expect(elements(view.baseElement).filter(node => node.getAttribute('aria-busy') === 'true')).toHaveLength(1)
    await act(async () => view.unmount())
})

// The ask: tapping a team's name in League standings and scrolling down shows the draft picks that team owns without opening a trade.
describe('team roster draft picks', () => {
    let screen: RenderResult
    const ownedPicks: TradePickItem[] = [
        { kind: 'pick', pickId: 'p-2028-1-unslotted', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Team Beta', projectedSlot: null, draftSlot: null },
        { kind: 'pick', pickId: 'p-2027-2-own', seasonYear: storedDraftYear(2027), round: 2, originalTeamName: 'Other team', projectedSlot: 5, draftSlot: null },
        { kind: 'pick', pickId: 'p-2027-1-late', seasonYear: storedDraftYear(2027), round: 1, originalTeamName: 'Other team', projectedSlot: 9, draftSlot: null },
        { kind: 'pick', pickId: 'p-2027-1-traded', seasonYear: storedDraftYear(2027), round: 1, originalTeamName: 'Team Alpha', projectedSlot: 2, draftSlot: 1 },
        { kind: 'pick', pickId: 'p-2028-1-proj', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Team Alpha', projectedSlot: 4, draftSlot: null },
    ]

    beforeEach(() => {
        clearPersistentCaches()
        vi.clearAllMocks()
        mocks.context.current = { id: 'own-member', team_name: 'Own Team' }
        mocks.context.currentLeague = { id: 'league-a', roster_size: 2, ir_slots: 1, taxi_slots: 1 }
        mocks.context.membershipStatus = 'available'
        mocks.params.memberId = 'other-member'
        mocks.params.teamName = 'Other team'
        mocks.getRoster.mockResolvedValue(roster)
        mocks.getPicks.mockResolvedValue(ownedPicks)
        mocks.context.online = true
        mocks.context.membershipValidated = true
        mocks.closed = false
        mocks.tradable.mockResolvedValue({ 'other-member': [ownedPicks[3], ownedPicks[4]] })
        clearTradeComposerDraft()
        mocks.getStats.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
        vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    afterEach(async () => {
        await act(async () => screen?.unmount())
        vi.restoreAllMocks()
    })

    const mount = async () => {
        await act(async () => { screen = render(React.createElement(TeamRosterScreen)) })
    }

    // One-tap roster requests must select the current owner's exact pick once, without starting an offer.
    it('reserves only the verified pick towards me and ignores a second tap', async () => {
        await mount()
        const rows = findAllMocks(screen.baseElement, 'RosterPickItem')
        const request = rows[0].props.onRequest
        expect(request).toBeTypeOf('function')
        expect(rows[1].props.onRequest).toBeUndefined()
        await act(async () => { await Promise.all([request(), request()]) })
        expect(mocks.push).toHaveBeenCalledTimes(1)
        const { pathname, params } = mocks.push.mock.calls[0][0]
        expect(pathname).toBe('/(modals)/propose-trade')
        expect(params).toMatchObject({ recipientMemberId: 'other-member', requestPickId: 'p-2027-1-traded' })
        const saved = readTradeComposerDraft('account:league-a:own-member', `roster:${params.rosterVisit}`, 'propose', null, 'season')
        expect(saved?.participantIds).toEqual(['own-member', 'other-member'])
        expect(saved?.items).toEqual([{ kind: 'pick', pickId: 'p-2027-1-traded', fromMemberId: 'other-member', toMemberId: 'own-member' }])
    })

    it('keeps locks separate and suppresses offline, unverified, own and closed requests', async () => {
        mocks.getPicks.mockResolvedValue([{ ...ownedPicks[3], assetLocks: [{ assetKind: 'pick', assetId: ownedPicks[3].pickId,
            sourceKind: 'trade', sourceId: 'accepted', reason: 'Locked' }] }, ownedPicks[4]])
        await mount()
        const requests = () => findAllMocks(screen.baseElement, 'RosterPickItem').filter(row => row.props.onRequest)
        expect(requests().map(row => row.props.pick.pickId)).toEqual(['p-2028-1-proj'])
        const renderAgain = async () => act(async () => { screen.rerender(React.createElement(TeamRosterScreen)) })
        mocks.context.online = false
        await renderAgain()
        expect(requests()).toHaveLength(0)
        mocks.context.online = true
        mocks.context.membershipValidated = false
        await renderAgain()
        expect(requests()).toHaveLength(0)
        mocks.context.membershipValidated = true
        mocks.closed = true
        mocks.context.currentLeague = { id: 'league-a' }
        await renderAgain()
        expect(requests()).toHaveLength(0)
        mocks.closed = false
        mocks.params.memberId = 'own-member'
        await renderAgain()
        expect(requests()).toHaveLength(0)
    })

    it('does not substitute the other first after ownership changes or leave when storage fails', async () => {
        await mount()
        const request = () => findAllMocks(screen.baseElement, 'RosterPickItem')[0].props.onRequest()
        mocks.tradable.mockResolvedValueOnce({ 'other-member': [ownedPicks[4]] })
        await act(async () => { await request() })
        expect(screen.baseElement.textContent).toContain('Pick unavailable from Other team')
        expect(mocks.push).not.toHaveBeenCalled()
        await act(async () => { screen.getByRole('button', { name: 'Refresh' }).click() })
        vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('Storage disabled') })
        await act(async () => { await request() })
        expect(findAllMocks(screen.baseElement, 'ErrorBanner')[0].props.message).toContain('save')
        expect(mocks.push).not.toHaveBeenCalled()
    })

    it('renders the viewed team’s draft picks below roster sections in year, round and shown-slot order', async () => {
        await mount()
        const bands = findAllMocks(screen.baseElement, 'RosterSectionBand')
        expect(bands.map((node) => node.props.label)).toEqual([
            'Active roster',
            'Injured reserve',
            'Taxi squad',
            'Draft picks',
        ])
        expect(bands[3].props.detail.props.children).toBe('5 picks')
        const pickRows = findAllMocks(screen.baseElement, 'RosterPickItem')
        expect(pickRows.map((node) => node.props.pick.pickId)).toEqual([
            'p-2027-1-traded',
            'p-2027-1-late',
            'p-2027-2-own',
            'p-2028-1-proj',
            'p-2028-1-unslotted',
        ])
        expect(pickRows.every((node) => node.props.myTeamName === 'Other team')).toBe(true)
    })

    it('uses the signed-in team name when viewing your own team without a teamName param', async () => {
        mocks.params.memberId = 'own-member'
        mocks.params.teamName = undefined
        mocks.getPicks.mockResolvedValue([ownedPicks[2]])
        await mount()
        const pickRows = findAllMocks(screen.baseElement, 'RosterPickItem')
        expect(pickRows).toHaveLength(1)
        expect(pickRows[0].props.myTeamName).toBe('Own Team')
    })

    it('shows an honest empty picks row when a team owns no draft picks, and hides Draft picks on legacy cache without picks', async () => {
        mocks.getPicks.mockResolvedValue([])
        await mount()
        expect(findAllMocks(screen.baseElement, 'RosterPickItem')).toHaveLength(0)
        expect(findAllByText(screen.baseElement, 'No draft picks')).toHaveLength(1)
        await act(async () => screen.unmount())

        clearPersistentCaches()
        writePersistentCache('pancake:team-roster:v1:own-member:league-a:other-member', { roster, averages: [], stats: [] })
        mocks.getRoster.mockReturnValue(new Promise(() => {}))
        await mount()
        expect(findAllByText(screen.baseElement, 'No draft picks')).toHaveLength(0)
        expect(allMocks(screen.baseElement).filter((node) => node.props.label === 'Draft picks')).toHaveLength(0)
    })

    it('persists picks across remount and does not leak them after switching to another team whose load fails', async () => {
        await mount()
        await act(async () => screen.unmount())

        mocks.getRoster.mockReturnValue(new Promise(() => {}))
        await mount()
        expect(findAllMocks(screen.baseElement, 'RosterPickItem').map((node) => node.props.pick.pickId)).toEqual([
            'p-2027-1-traded',
            'p-2027-1-late',
            'p-2027-2-own',
            'p-2028-1-proj',
            'p-2028-1-unslotted',
        ])

        mocks.params.memberId = 'third-member'
        mocks.params.teamName = 'Third team'
        mocks.getRoster.mockRejectedValueOnce(new Error('third team failed'))
        await act(async () => { screen.rerender(React.createElement(TeamRosterScreen)) })
        expect(findAllMocks(screen.baseElement, 'RosterPickItem')).toHaveLength(0)
        expect(allMocks(screen.baseElement).filter((node) => node.props.label === 'Draft picks')).toHaveLength(0)
    })

    it('refreshes when pick ownership or draft order changes for the viewed team, and ignores unrelated pick changes', async () => {
        await mount()
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)

        await act(async () => mocks.changeListener?.({
            topic: 'inventory',
            scopes: null,
            details: [{ resource: 'picks', season_id: 'season', member_id: 'unrelated-member' }],
        }))
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)

        await act(async () => mocks.changeListener?.({
            topic: 'version',
            scopes: null,
            changes: [{ topic: 'score' }],
        }))
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)

        await act(async () => mocks.changeListener?.({
            topic: 'inventory',
            scopes: null,
            details: [{ resource: 'picks', season_id: 'season', member_id: 'other-member' }],
        }))
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)

        await act(async () => mocks.changeListener?.({
            topic: 'version',
            scopes: null,
            changes: [{ topic: 'batch', scope: { topics: ['draft'] } }],
        }))
        expect(mocks.getRoster).toHaveBeenCalledTimes(3)
    })
})
