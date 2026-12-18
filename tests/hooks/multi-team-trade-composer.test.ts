import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMultiTeamTradeComposer } from '@/hooks/use-multi-team-trade-composer'
import type { RosterStatsMaps } from '@/lib/roster-stats'
import { notifyLeagueChange } from '@/lib/league-changes'
import { draftStartChange } from '../helpers/league-change-fixtures'

const { getPicksByIds, getPicksForMembers, getRostersForMembers, getRosterStatsMaps } = vi.hoisted(() => ({
    getPicksByIds: vi.fn(),
    getPicksForMembers: vi.fn(),
    getRostersForMembers: vi.fn(),
    getRosterStatsMaps: vi.fn(),
}))

const deferred = <T,>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}

const rosterPlayer = (id: string) => ({
    id: `roster-${id}`,
    member_id: 'member',
    is_on_ir: false,
    is_on_taxi: false,
    acquired_via: 'draft',
    players: {
        id,
        display_name: id,
        nba_team: null,
        position: 'PG' as const,
        eligible_positions: ['PG'],
        injury_status: null,
        nba_id: null,
        nba_draft_number: null,
        years_exp: 1,
    },
})

vi.mock('@/lib/trade-player-values', () => ({ withTradeRosterValues: async (rosters: unknown) => rosters }))
vi.mock('@/lib/trades', () => ({ getPicksByIds, getPicksForMembers }))
vi.mock('@/lib/roster', () => ({ getRostersForMembers }))
vi.mock('@/lib/roster-stats', () => ({
    EMPTY_AVG_MAP: new Map(),
    EMPTY_STATS_MAP: new Map(),
    getRosterStatsMaps,
}))
vi.mock('@/lib/alert', () => ({ getErrorMessage: (error: unknown) => String(error) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
    vi.clearAllMocks()
    getRostersForMembers.mockImplementation(async (memberIds: string[]) =>
        Object.fromEntries(memberIds.map((memberId) => [memberId, []])))
    getPicksForMembers.mockImplementation(async (memberIds: string[]) =>
        Object.fromEntries(memberIds.map((memberId) => [memberId, []])))
    getRosterStatsMaps.mockResolvedValue({ avgMap: new Map(), avgStatsMap: new Map() })
    getPicksByIds.mockResolvedValue([])
})

describe('useMultiTeamTradeComposer', () => {
    it('waits for the chosen recipient and reads both teams once', async () => {
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = () => {
            latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league', myMemberId: 'me',
                myTeamName: 'Me', members: [{ id: 'other', team_name: 'Other' }], faabEnabled: false,
                recipientMemberId: 'other' })
            const setParticipants = latest.setParticipantIds
            React.useEffect(() => setParticipants(['me', 'other']), [setParticipants])
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe)) })
        expect(getRostersForMembers).toHaveBeenCalledTimes(1)
        expect(getRostersForMembers).toHaveBeenCalledWith(['me', 'other'], 'league')
        expect(getPicksForMembers).toHaveBeenCalledTimes(1)
        expect(getPicksForMembers).toHaveBeenCalledWith(['me', 'other'], 'league', { tradeableOnly: true })
        expect(latest.displayReady).toBe(true)
        await act(async () => renderer.unmount())
    })

    it('resets participants, assets, routes, and FAAB when league/member identity changes', async () => {
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = ({ leagueId, memberId }: { leagueId: string; memberId: string }) => {
            latest = useMultiTeamTradeComposer({
                enabled: false,
                leagueId,
                myMemberId: memberId,
                myTeamName: memberId,
                members: [],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe, { leagueId: 'league-a', memberId: 'member-a' })) })
        await act(async () => {
            latest.setParticipantIds(['member-a', 'member-other'])
            latest.selectParticipantAsset('member-a', 'player', 'player-a')
            latest.setParticipantFaab('member-a', 'member-other', '25')
        })
        expect(latest.participantIds).toEqual(['member-a', 'member-other'])
        expect(latest.buildMultiTeamItems()).toHaveLength(2)
        await act(async () => { renderer.update(React.createElement(Probe, { leagueId: 'league-b', memberId: 'member-b' })) })
        expect(latest.participantIds).toEqual(['member-b'])
        expect(latest.selectedParticipantIds.size).toBe(0)
        expect(latest.buildMultiTeamItems()).toEqual([])
        await act(async () => { renderer.unmount() })
    })

    it('requires a successful owned asset snapshot before reporting ready', async () => {
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = ({ enabled }: { enabled: boolean }) => {
            latest = useMultiTeamTradeComposer({
                enabled,
                leagueId: 'league',
                myMemberId: 'member-a',
                myTeamName: 'A',
                members: [{ id: 'member-b', team_name: 'B' }],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe, { enabled: false })) })
        await act(async () => { latest.setParticipantIds(['member-a', 'member-b']) })
        getRostersForMembers.mockRejectedValueOnce(new Error('offline'))
        await act(async () => {
            renderer.update(React.createElement(Probe, { enabled: true }))
            await Promise.resolve()
            await Promise.resolve()
        })
        expect(latest.rosterError).toContain('offline')
        expect(latest.assetsReady).toBe(false)

        await act(async () => { latest.retry(); await Promise.resolve(); await Promise.resolve() })
        expect(latest.rosterError).toBeNull()
        expect(latest.assetsReady).toBe(true)

        await act(async () => { renderer.unmount() })
    })

    it('reports canonical assets ready when optional averages fail', async () => {
        getRosterStatsMaps.mockRejectedValueOnce(new Error('averages offline'))
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = () => {
            latest = useMultiTeamTradeComposer({
                enabled: true,
                leagueId: 'league',
                myMemberId: 'member-a',
                myTeamName: 'A',
                members: [{ id: 'member-b', team_name: 'B' }],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe)); await Promise.resolve() })
        await act(async () => { latest.setParticipantIds(['member-a', 'member-b']); await Promise.resolve(); await Promise.resolve() })

        expect(latest.assetsReady).toBe(true)
        expect(latest.rosterError).toBeNull()
        expect(warn).toHaveBeenCalledWith('Could not load optional trade player averages.', expect.any(Error))
        await act(async () => { renderer.unmount() })
    })

    it('retains a deferred successful averages response after committing participant assets', async () => {
        const stats = deferred<RosterStatsMaps>()
        getRostersForMembers.mockImplementation(async (memberIds: string[]) =>
            Object.fromEntries(memberIds.map((memberId) => [memberId, [rosterPlayer(`player-${memberId}`)]])))
        getRosterStatsMaps.mockReturnValueOnce(stats.promise)
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = () => {
            latest = useMultiTeamTradeComposer({
                enabled: true,
                leagueId: 'league',
                myMemberId: 'member-a',
                myTeamName: 'A',
                members: [],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe)); await Promise.resolve(); await Promise.resolve() })
        expect(latest.assetsReady).toBe(true)

        expect(latest.displayReady).toBe(false)
        await act(async () => {
            stats.resolve({ avgMap: new Map([['player-member-a', 42]]), avgStatsMap: new Map() })
            await stats.promise
        })

        expect(latest.avgMap.get('player-member-a')).toBe(42)
        expect(latest.displayReady).toBe(true)
        await act(async () => { renderer.unmount() })
    })

    it('discards deferred averages after league identity changes', async () => {
        const firstStats = deferred<RosterStatsMaps>()
        const secondStats = deferred<RosterStatsMaps>()
        getRostersForMembers.mockImplementation(async (memberIds: string[], leagueId: string) =>
            Object.fromEntries(memberIds.map((memberId) => [memberId, [rosterPlayer(`player-${leagueId}`)]])))
        getRosterStatsMaps
            .mockReturnValueOnce(firstStats.promise)
            .mockReturnValue(secondStats.promise)
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = ({ leagueId }: { leagueId: string }) => {
            latest = useMultiTeamTradeComposer({
                enabled: true,
                leagueId,
                myMemberId: 'member-a',
                myTeamName: 'A',
                members: [],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe, { leagueId: 'league-a' })); await Promise.resolve(); await Promise.resolve() })
        await act(async () => { renderer.update(React.createElement(Probe, { leagueId: 'league-b' })); await Promise.resolve(); await Promise.resolve() })
        expect(latest.avgMap.size).toBe(0)

        await act(async () => {
            firstStats.resolve({ avgMap: new Map([['player-league-a', 99]]), avgStatsMap: new Map() })
            await firstStats.promise
        })

        expect(latest.avgMap.get('player-league-a')).toBeUndefined()
        expect(getRosterStatsMaps).toHaveBeenCalledWith(['player-league-b'], 'league-b')
        await act(async () => {
            secondStats.resolve({ avgMap: new Map([['player-league-b', 7]]), avgStatsMap: new Map() })
            await secondStats.promise
        })
        expect(latest.avgMap.get('player-league-b')).toBe(7)
        await act(async () => { renderer.unmount() })
    })

    it('invalidates a removed participant snapshot before that participant is re-added', async () => {
        let latest!: ReturnType<typeof useMultiTeamTradeComposer>
        const Probe = () => {
            latest = useMultiTeamTradeComposer({
                enabled: true,
                leagueId: 'league',
                myMemberId: 'member-a',
                myTeamName: 'A',
                members: [{ id: 'member-b', team_name: 'B' }],
                faabEnabled: true,
            })
            return null
        }
        let renderer!: ReactTestRenderer
        await act(async () => { renderer = create(React.createElement(Probe)); await Promise.resolve(); await Promise.resolve() })
        await act(async () => { latest.setParticipantIds(['member-a', 'member-b']); await Promise.resolve(); await Promise.resolve() })
        const loadsBeforeRemoval = getRostersForMembers.mock.calls.filter(([memberIds]) => memberIds.includes('member-b')).length
        await act(async () => { latest.setParticipantIds(['member-a']); await Promise.resolve() })
        await act(async () => { latest.setParticipantIds(['member-a', 'member-b']); await Promise.resolve(); await Promise.resolve() })

        const loadsContainingB = getRostersForMembers.mock.calls.filter(([memberIds]) => memberIds.includes('member-b'))
        expect(loadsContainingB.length).toBeGreaterThan(loadsBeforeRemoval)
        await act(async () => { renderer.unmount() })
    })
})


const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; return { useDraftActivity: () => ({ ...gate, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => { activity.active = true; activity.epoch = 0 })

it('defers participant reads and retry while inactive without discarding the offer', async () => {
    activity.active = false
    let latest!: ReturnType<typeof useMultiTeamTradeComposer>
    const Probe = () => { latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league',
        myMemberId: 'member', myTeamName: 'Team', members: [], faabEnabled: true }); return null }
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(Probe)) })
    await act(async () => { latest.setParticipantIds(['member', 'other']); latest.setParticipantFaab('member', 'other', '9'); latest.retry() })
    expect(getRostersForMembers).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    await act(async () => view.update(React.createElement(Probe)))
    expect(getRostersForMembers).toHaveBeenCalledTimes(1)
    expect(latest.buildMultiTeamItems()).toEqual([expect.objectContaining({ faabAmount: 9 })])
    await act(async () => view.unmount())
})


it('separates loaded assets from refresh readiness and retains them during retry', async () => {
    getRostersForMembers.mockResolvedValue({ member: [rosterPlayer('owned')] })
    let latest!: ReturnType<typeof useMultiTeamTradeComposer>
    const Probe = () => { latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league',
        myMemberId: 'member', myTeamName: 'Team', members: [], faabEnabled: false }); return null }
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(Probe)) })
    expect(latest.assetsLoaded).toBe(true)
    const pending = deferred<Record<string, ReturnType<typeof rosterPlayer>[]>>()
    getRostersForMembers.mockReturnValue(pending.promise)
    await act(async () => latest.retry())
    expect(latest.assetsLoaded).toBe(true)
    expect(latest.assetsReady).toBe(false)
    expect(latest.participantRosters.member[0].players.id).toBe('owned')
    await act(async () => pending.resolve({ member: [rosterPlayer('owned')] }))
    expect(latest.assetsReady).toBe(true)
    await act(async () => view.unmount())
})


// Each pick shows its projected slot, which the daily refresh moves, and its real slot once the league sets the draft
// order. An open proposal reads its picks again on either change and keeps what the manager selected.
it('reads loaded picks again when their slots change and keeps the selection', async () => {
    let slots = { projectedSlot: 9, draftSlot: null as number | null }
    getPicksForMembers.mockImplementation(async (memberIds: string[]) => Object.fromEntries(memberIds.map((memberId) => [memberId,
        memberId === 'other' ? [{ kind: 'pick', pickId: 'pick-other', seasonYear: 2028, round: 1, originalTeamName: 'Other', ...slots }] : []])))
    let latest!: ReturnType<typeof useMultiTeamTradeComposer>
    const Probe = () => { latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league', myMemberId: 'member',
        myTeamName: 'Team', members: [{ id: 'other', team_name: 'Other' }], faabEnabled: false }); return null }
    const otherPick = () => latest.participantViews.find((participant) => participant.memberId === 'other')?.picks[0]
    const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 300)) })
    let view!: ReactTestRenderer
    await act(async () => { view = create(React.createElement(Probe)) })
    await act(async () => { latest.setParticipantIds(['member', 'other']) })
    await act(async () => { latest.selectParticipantAsset('other', 'pick', 'pick-other') })
    expect(otherPick()).toMatchObject({ projectedSlot: 9, draftSlot: null })
    const rosterReads = getRostersForMembers.mock.calls.length

    slots = { projectedSlot: 4, draftSlot: null }
    notifyLeagueChange('league', { topic: 'inventory', scopes: null, details: [{ resource: 'picks', season_id: 'season' }] })
    await settle()
    expect(otherPick()).toMatchObject({ projectedSlot: 4, draftSlot: null })

    slots = { projectedSlot: 4, draftSlot: 2 }
    notifyLeagueChange('league', { topic: 'version', scopes: null, version: '7', changes: [{ version: '7', topic: 'draft', scope: {}, created_at: '' }] })
    await settle()
    expect(otherPick()).toMatchObject({ projectedSlot: 4, draftSlot: 2 })

    slots = { projectedSlot: 4, draftSlot: 3 }
    notifyLeagueChange('league', draftStartChange('8'))
    await settle()
    expect(otherPick()).toMatchObject({ projectedSlot: 4, draftSlot: 3 })

    const picksRead = getPicksForMembers.mock.calls.length
    notifyLeagueChange('league', { topic: 'version', scopes: null, version: '9', changes: [{ version: '9', topic: 'announcement', scope: {}, created_at: '' }] })
    await settle()
    expect(getPicksForMembers).toHaveBeenCalledTimes(picksRead)
    expect(getPicksForMembers).toHaveBeenLastCalledWith(['member', 'other'], 'league', { tradeableOnly: true })
    expect(getRostersForMembers).toHaveBeenCalledTimes(rosterReads)
    expect([...latest.participantViews[1].selectedPickIds]).toEqual(['pick-other'])
    await act(async () => view.unmount())
})

type PicksByMember = Record<string, { kind: 'pick'; pickId: string; seasonYear: number; round: number; originalTeamName: string; projectedSlot: number }[]>
const picksAt = (projectedSlot: number) => async (memberIds: string[]): Promise<PicksByMember> => Object.fromEntries(memberIds.map((memberId) => [memberId,
    memberId === 'other' ? [{ kind: 'pick', pickId: 'pick-other', seasonYear: 2028, round: 1, originalTeamName: 'Other', projectedSlot }] : []]))
const picksHint = { topic: 'inventory' as const, scopes: null, details: [{ resource: 'picks' as const, season_id: 'season' }] }
// An offer left open by a test that fails midway still hears league changes and would take the next test's reads, so
// every offer closes after its test.
const openOffers: ReactTestRenderer[] = []
afterEach(() => act(async () => { for (const view of openOffers.splice(0)) view.unmount() }))
const openOffer = async () => {
    let latest!: ReturnType<typeof useMultiTeamTradeComposer>
    const Probe = () => { latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league', myMemberId: 'member',
        myTeamName: 'Team', members: [{ id: 'other', team_name: 'Other' }], faabEnabled: false }); return null }
    await act(async () => { openOffers.push(create(React.createElement(Probe))) })
    return { composer: () => latest, otherSlot: () => latest.participantViews.find((participant) => participant.memberId === 'other')?.picks[0]?.projectedSlot }
}
const settleRefresh = () => act(async () => { await new Promise((done) => setTimeout(done, 300)) })

// A slot change can arrive while the offer's first reads are still out, before any team's picks are loaded; those
// reads began before the change, so the offer must read its picks again rather than keep the older slots.
it('reads picks again when their slots change during the first load', async () => {
    const ownRead = deferred<PicksByMember>()
    const first = deferred<PicksByMember>()
    let firstRead = true
    getPicksForMembers.mockImplementation(async (memberIds: string[]) => {
        if (!memberIds.includes('other')) return ownRead.promise
        if (!firstRead) return picksAt(4)(memberIds)
        firstRead = false
        return first.promise
    })
    const offer = await openOffer()
    await act(async () => { offer.composer().setParticipantIds(['member', 'other']) })
    expect(getPicksForMembers).toHaveBeenLastCalledWith(['member', 'other'], 'league', { tradeableOnly: true })
    notifyLeagueChange('league', picksHint)
    await settleRefresh()
    await act(async () => {
        ownRead.resolve(await picksAt(9)(['member']))
        first.resolve(await picksAt(9)(['member', 'other']))
    })
    await settleRefresh()
    expect(offer.otherSlot()).toBe(4)
    expect(offer.composer().assetsReady).toBe(true)
})

// A slot read that is still out when the manager retries, or removes and adds a team again, carries older slots than
// the read that replaced it.
it.each(['retry', 're-added team'])('keeps the newer slots when a %s replaces a slot read still out', async (replacement) => {
    getPicksForMembers.mockImplementation(picksAt(9))
    const offer = await openOffer()
    await act(async () => { offer.composer().setParticipantIds(['member', 'other']) })
    expect(offer.otherSlot()).toBe(9)
    const outstanding = deferred<PicksByMember>()
    getPicksForMembers.mockImplementationOnce(() => outstanding.promise)
    notifyLeagueChange('league', picksHint)
    await settleRefresh()
    expect(getPicksForMembers).toHaveBeenLastCalledWith(['member', 'other'], 'league', { tradeableOnly: true })
    getPicksForMembers.mockImplementation(picksAt(5))
    if (replacement === 'retry') await act(async () => offer.composer().retry())
    else {
        await act(async () => { offer.composer().setParticipantIds(['member']) })
        await act(async () => { offer.composer().setParticipantIds(['member', 'other']) })
    }
    expect(offer.otherSlot()).toBe(5)
    await act(async () => outstanding.resolve(await picksAt(4)(['member', 'other'])))
    await settleRefresh()
    expect(offer.otherSlot()).toBe(5)
})
