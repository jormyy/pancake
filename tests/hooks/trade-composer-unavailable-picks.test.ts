import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useMultiTeamTradeComposer } from '@/hooks/use-multi-team-trade-composer'
import { notifyLeagueChange } from '@/lib/league-changes'
import { pickSpokenLabel } from '@/lib/picks'
import { tradeDraft } from '@/lib/trade-draft'
import { draftStartChange } from '../helpers/league-change-fixtures'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ started: false, failing: null as string | null, held: null as Promise<void> | null,
    reads: [] as { table: string; column: string; values: unknown[] }[] }))
// The league's current season ends in 2027, so its rookie draft is the 2026 draft; the 2027 pick stays tradeable.
const draftPicks = (): Row[] => [
    { id: 'pick-live', current_owner_id: 'other', league_id: 'league', is_used: false, season_year: 2026, round: 1, projected_slot: 2,
        draft_slot: db.started ? [{ pick_in_round: 3, room: { is_mock: false } }] : [], original_owner: { team_name: 'Other' } },
    { id: 'pick-next', current_owner_id: 'other', league_id: 'league', is_used: false, season_year: 2027, round: 1, projected_slot: 5,
        draft_slot: [], original_owner: { team_name: 'Other' } },
]
vi.mock('@/lib/supabase', () => ({ supabase: { from: (table: string) => {
    const kept: ((row: Row) => boolean)[] = []
    let fails = false
    const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { kept.push(row => !(column in row) || row[column] === value); return query },
        in: (column: string, values: unknown[]) => {
            db.reads.push({ table, column, values })
            fails ||= table === 'draft_picks' && column === db.failing
            kept.push(row => !(column in row) || values.includes(row[column]))
            return query
        },
        gte: (column: string, value: number) => { kept.push(row => (row[column] as number) >= value); return query },
        lte: (column: string, value: number) => { kept.push(row => (row[column] as number) <= value); return query },
        order: () => query,
        single: async () => ({ data: { future_pick_years: 3, league_seasons: [{ season_year: 2027 }] }, error: null }),
        then: (resolve: (value: unknown) => unknown) => {
            const answer = () => resolve(fails ? { error: new Error('Network request failed'), data: null } : { error: null, data: table === 'drafts'
                ? db.started ? [{ league_seasons: { season_year: 2027 } }] : []
                : draftPicks().filter(row => kept.every(keep => keep(row))) })
            return db.held ? db.held.then(answer) : answer()
        },
    }
    return query
} } }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = { canRead: () => true, canAct: () => true,
    capture: () => 0, isCurrent: () => true, markReady: () => {}, blockActions: () => {}, epoch: 0, ready: true }; return { useDraftActivity: () => gate } })
vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn(), apiReadPost: vi.fn() }))
vi.mock('@/lib/trade-player-values', () => ({ withTradeRosterValues: async (rosters: unknown) => rosters, getTradePlayerValues: vi.fn() }))
vi.mock('@/lib/roster', () => ({ getRostersForMembers: async (memberIds: string[]) => Object.fromEntries(memberIds.map(memberId => [memberId, []])) }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(),
    getRosterStatsMaps: async () => ({ avgMap: new Map(), avgStatsMap: new Map() }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => { db.started = false; db.failing = null; db.held = null; db.reads = [] })

// An offer left open by a failed test still hears league changes and would take the next test's reads.
const openOffers: ReactTestRenderer[] = []
afterEach(() => act(async () => { for (const view of openOffers.splice(0)) view.unmount() }))
const openOffer = async () => {
    let latest!: ReturnType<typeof useMultiTeamTradeComposer>
    const Probe = () => { latest = useMultiTeamTradeComposer({ enabled: true, leagueId: 'league', myMemberId: 'member',
        myTeamName: 'Team', members: [{ id: 'other', team_name: 'Other' }], faabEnabled: false }); return null }
    await act(async () => { openOffers.push(create(React.createElement(Probe))) })
    await act(async () => { latest.setParticipantIds(['member', 'other']) })
    await act(async () => { latest.selectParticipantAsset('other', 'pick', 'pick-live') })
    return { composer: () => latest, other: () => latest.participantViews.find(participant => participant.memberId === 'other')! }
}
const startDraft = async () => {
    db.started = true
    notifyLeagueChange('league', draftStartChange('1'))
    await act(async () => { await new Promise(done => setTimeout(done, 300)) })
}

// The ask puts each pick's slot beside it everywhere, and a started draft gives the pick its real slot. Trading the
// pick stays locked once its draft starts: the offer keeps the label, routes it in the review, and cannot be sent.
it('keeps the real slot of a selected pick whose draft has started and still blocks sending it', async () => {
    const { composer, other } = await openOffer()
    expect(other().picks.map(pick => pick.pickId)).toEqual(['pick-live', 'pick-next'])
    expect(composer().selectedAssetsAvailable).toBe(true)

    await startDraft()

    expect(other().picks.map(pick => pick.pickId)).toEqual(['pick-next'])
    expect(other().unavailablePicks).toEqual([expect.objectContaining({ pickId: 'pick-live', draftSlot: 3 })])
    expect(pickSpokenLabel(other().unavailablePicks![0])).toBe('2026 Round 1 (pick 3 of round 1)')
    expect(db.reads).toContainEqual({ table: 'draft_picks', column: 'id', values: ['pick-live'] })
    expect(composer().selectedAssetsAvailable).toBe(false)
    const review = tradeDraft({ items: composer().buildMultiTeamItems(), participants: composer().participantViews, memberId: 'member',
        participantName: String, notes: '', expiresAt: null, avgMap: new Map(), avgStatsMap: new Map() })
    expect(review.routedItems).toEqual([expect.objectContaining({ pickId: 'pick-live', draftSlot: 3, fromMemberId: 'other', toMemberId: 'member' })])
})

// The lock on a started draft's picks holds only while the offer can see that the draft started. When either read of
// the selected pick fails, the offer stops on the composer's error until a retry or the next slot change reads it
// again, and it stays stopped while that read is still out.
it.each([
    { read: 'tradeable list', column: 'current_owner_id', recovery: 'retry' },
    { read: 'tradeable list', column: 'current_owner_id', recovery: 'next slot change' },
    { read: 'selected pick by ID', column: 'id', recovery: 'retry' },
    { read: 'selected pick by ID', column: 'id', recovery: 'next slot change' },
])('holds the offer when the $read read fails after a draft start and recovers on a $recovery', async ({ column, recovery }) => {
    const offer = await openOffer()
    expect(offer.composer().selectedAssetsAvailable).toBe(true)

    db.failing = column
    await startDraft()
    expect(offer.composer().rosterError).toBe('Network request failed')
    expect(offer.composer().assetsReady).toBe(false)
    expect(offer.composer().selectedAssetsAvailable).toBe(false)

    db.failing = null
    let release!: () => void
    db.held = new Promise(done => { release = done })
    if (recovery === 'retry') await act(async () => offer.composer().retry())
    else await startDraft()
    expect(db.reads.at(-1)?.table).toBe('draft_picks')
    expect(offer.composer().assetsReady).toBe(false)
    expect(offer.composer().selectedAssetsAvailable).toBe(false)

    db.held = null
    release()
    await act(async () => { await new Promise(done => setTimeout(done, 0)) })
    expect(offer.composer().rosterError).toBeNull()
    expect(offer.composer().assetsReady).toBe(true)
    expect(offer.other().picks.map(pick => pick.pickId)).toEqual(['pick-next'])
    expect(offer.other().unavailablePicks).toEqual([expect.objectContaining({ pickId: 'pick-live', draftSlot: 3 })])
    expect(offer.composer().selectedAssetsAvailable).toBe(false)
})
