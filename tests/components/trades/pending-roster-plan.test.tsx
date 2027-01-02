// @vitest-environment happy-dom
import '@/tests/helpers/native-component-mocks'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PendingTradeRosterPlan } from '@/components/trades/PendingTradeRosterPlan'
import { getRoster, type RosterPlayer } from '@/lib/roster'
import { apiPost } from '@/lib/shared/api'
import { previewTradeLegality } from '@/lib/trade-legality'
import type { Trade, TradeRosterPlan } from '@/lib/trades'
import { rosterPlayer, trade } from '@/tests/helpers/fixtures'

vi.mock('@/lib/roster', () => ({ getRoster: vi.fn() }))
vi.mock('@/lib/roster-stats', () => ({ getRosterStatsMaps: async () => ({}) }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: vi.fn() }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        currentLeague: {
            id: 'league',
            status: 'active',
            roster_size: 16,
            ir_slots: 2,
            taxi_slots: 3,
        },
    }),
}))

const memberId = 'member-b'
const saved = { dropPlayerIds: ['player-a'], rosterMoves: [], irPlayerIds: [], taxiPlayerIds: [] }
const player = rosterPlayer()
const acceptedAt = '2026-08-27T12:00:00Z'

function offer(status: 'pending' | 'accepted' = 'pending', plan: TradeRosterPlan = saved) {
    return trade({
        status,
        completedAt: null,
        isMultiTeam: true,
        participants: ['member-a', memberId, 'member-c'].map((id, sortOrder) => ({
            memberId: id,
            teamName: id,
            isInitiator: sortOrder === 0,
            sortOrder,
            acceptedAt: id === memberId && status === 'pending' ? null : acceptedAt,
            ...(id === memberId ? plan : {}),
        })),
        routedItems: [
            {
                kind: 'player',
                fromMemberId: 'member-a',
                toMemberId: memberId,
                playerId: 'incoming',
                playerName: 'Ellis Ward',
                nbaTeam: 'BOS',
                position: 'SF',
            },
            { kind: 'faab', fromMemberId: memberId, toMemberId: 'member-c', amount: 30 },
            { kind: 'faab', fromMemberId: 'member-c', toMemberId: 'member-a', amount: 20 },
        ],
    })
}

const review = (value: Trade) => (
    <PendingTradeRosterPlan
        trade={value}
        memberId={memberId}
        onCancel={vi.fn()}
        onConfirmed={vi.fn()}
    />
)
const settle = () =>
    act(async () => {
        await vi.advanceTimersByTimeAsync(150)
    })
const submit = () => screen.getByTestId('trade-confirm-accept') as HTMLButtonElement
const drop = () => screen.getByRole('radio', { name: 'Drop Player A at completion' })

function expectBlocked() {
    expect(submit().disabled).toBe(true)
    expect(screen.queryByText('Valid roster')).toBeNull()
    fireEvent.click(submit())
    expect(apiPost).not.toHaveBeenCalled()
}

beforeEach(() => {
    vi.useFakeTimers()
    window.alert = vi.fn()
    vi.mocked(apiPost).mockReset().mockResolvedValue({})
    vi.mocked(getRoster).mockReset().mockResolvedValue([player])
    vi.mocked(previewTradeLegality)
        .mockReset()
        .mockImplementation(async ({ plans }) => {
            const plan = plans![memberId]
            return [
                {
                    memberId,
                    teamName: 'Team B',
                    legal: true,
                    error: null,
                    limits: { active: 16, ir: 2, taxi: 3 },
                    roster: [{ playerId: 'incoming', name: 'Ellis Ward', location: 'active' }],
                    drops: plan.dropPlayerIds.map((playerId) => ({ playerId, name: 'Player A' })),
                    moves: plan.rosterMoves ?? [],
                    plan,
                },
            ]
        })
})

afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

it('waits for the named drop retained by Undo before the last team can accept', async () => {
    const roster = Promise.withResolvers<RosterPlayer[]>()
    vi.mocked(getRoster).mockReturnValueOnce(roster.promise)
    render(review({ ...offer(), version: 2 }))
    await settle()
    expect(previewTradeLegality).toHaveBeenCalledOnce()
    expect(screen.queryByText('Player A')).toBeNull()
    expectBlocked()

    await act(async () => roster.resolve([player]))
    expect(drop().getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('Drop Player A at completion')).toBeTruthy()
    await act(async () => fireEvent.click(submit()))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/accept', {
        memberId,
        version: 2,
        rosterPlan: saved,
    })
})

it('keeps a failed roster visible through a successful preview and retries before saving a repair', async () => {
    const retry = Promise.withResolvers<RosterPlayer[]>()
    vi.mocked(getRoster)
        .mockRejectedValueOnce(new Error('Roster unavailable'))
        .mockReturnValueOnce(retry.promise)
    render(review(offer('accepted')))
    await settle()
    expect(screen.getByText(/Roster unavailable/)).toBeTruthy()
    expectBlocked()
    fireEvent.click(screen.getByText('Retry'))
    await settle()
    expect(getRoster).toHaveBeenCalledTimes(2)
    expectBlocked()

    await act(async () => retry.resolve([player]))
    expect(drop().getAttribute('aria-checked')).toBe('true')
    await act(async () => fireEvent.click(submit()))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/roster-plan', {
        memberId,
        ...saved,
    })
})

it('blocks a partially visible plan until Retry restores the missing roster move', async () => {
    const plan = { ...saved, rosterMoves: [{ playerId: 'other', destination: 'ir' as const }] }
    const other = rosterPlayer({
        id: 'slot-b',
        players: { ...player.players, id: 'other', display_name: 'Player B', injury_status: 'Out' },
    })
    vi.mocked(getRoster).mockResolvedValueOnce([player]).mockResolvedValueOnce([player, other])
    render(review(offer('accepted', plan)))
    await settle()
    expect(drop().getAttribute('aria-checked')).toBe('true')
    expectBlocked()
    fireEvent.click(screen.getByText('Retry'))
    await settle()
    expect(screen.getByLabelText('Player B: ir').getAttribute('aria-checked')).toBe('true')
    await act(async () => fireEvent.click(submit()))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/roster-plan', {
        memberId,
        ...plan,
    })
})

it('discards stale rows and a stale saved plan when a replacement has no drops', async () => {
    const stale = Promise.withResolvers<RosterPlayer[]>()
    const current = Promise.withResolvers<RosterPlayer[]>()
    vi.mocked(getRoster)
        .mockResolvedValueOnce([player])
        .mockReturnValueOnce(stale.promise)
        .mockReturnValueOnce(current.promise)
    const value = offer()
    const view = render(review(value))
    await settle()
    expect(drop().getAttribute('aria-checked')).toBe('true')
    view.rerender(review({ ...value, version: 2 }))
    await settle()
    expectBlocked()
    expect(screen.queryByText('Player A')).toBeNull()

    const noDrops = { ...saved, dropPlayerIds: [] }
    view.rerender(review({ ...offer('pending', noDrops), version: 3 }))
    await settle()
    await act(async () => current.resolve([]))
    await act(async () => stale.resolve([player]))
    expect(screen.queryByText('Player A')).toBeNull()
    await act(async () => fireEvent.click(submit()))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/accept', {
        memberId,
        version: 3,
        rosterPlan: noDrops,
    })
})

it('does not let the preview stand in for a missing drop, and sends a cleared plan after retry', async () => {
    vi.mocked(getRoster).mockResolvedValueOnce([])
    render(review(offer()))
    await settle()
    expectBlocked()
    fireEvent.click(screen.getByText('Retry'))
    await settle()
    expect(drop().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByLabelText('Player A: active'))
    await settle()
    expect(screen.queryByText('Drop Player A at completion')).toBeNull()
    await act(async () => fireEvent.click(submit()))
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/accept', {
        memberId,
        version: 1,
        rosterPlan: { ...saved, dropPlayerIds: [] },
    })
})

it('waits for a fresh check when a drop is reselected during an earlier preview', async () => {
    render(review(offer()))
    await settle()
    const stale = Promise.withResolvers<never>()
    vi.mocked(previewTradeLegality).mockReturnValueOnce(stale.promise)
    fireEvent.click(screen.getByLabelText('Player A: active'))
    await settle()
    fireEvent.click(drop())
    expectBlocked()
    await settle()
    await act(async () => stale.reject(new Error('Previous plan failed')))
    expect(screen.queryByText('Previous plan failed')).toBeNull()
    expect(submit().disabled).toBe(false)
    expect(drop().getAttribute('aria-checked')).toBe('true')
})
