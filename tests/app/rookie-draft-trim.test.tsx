// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import RookieDraftRoomScreen from '@/components/screens/modals/rookie-draft-room'
import { FeedbackProvider } from '@/components/ui/feedback'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { rosterPlayer } from '../helpers/fixtures'

const room = vi.hoisted(() => ({
    read: vi.fn(),
    roster: vi.fn(),
    drop: vi.fn(),
    reconnect: vi.fn(),
}))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: 'manager' },
        currentLeague: { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 1 },
    }),
}))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: room.read }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/lib/roster', () => ({ getRoster: room.roster, dropPlayer: room.drop }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: (
        _topic: string,
        handlers: { onReconnect: () => Promise<boolean> },
    ) => {
        room.reconnect.mockImplementation(handlers.onReconnect)
        return {}
    },
    unsubscribeFromTableChanges: vi.fn(),
    reportRealtimeCleanup: vi.fn(),
}))

const button = (name: string) => screen.getByRole('button', { name })
const press = (name: string) =>
    act(async () => {
        fireEvent.click(button(name))
    })
const finished = {
    draft: {
        id: 'rookies',
        leagueId: 'league',
        leagueSeasonId: 'season',
        isCurrentSeason: true,
        status: 'completed',
        isMock: false,
        draftType: 'snake',
    },
    orders: [],
    prospects: [],
    picks: [],
    nextPick: null,
}
const players = ['Marcus Reed', 'Isaiah Cole', 'Sam Lee'].map((name, index) =>
    rosterPlayer({
        id: `row-${index}`,
        players: { ...rosterPlayer().players, id: `player-${index}`, display_name: name },
    }),
)

beforeEach(async () => {
    vi.resetAllMocks()
    setSessionOwner('manager-account')
    room.read.mockResolvedValue(finished)
    room.roster.mockResolvedValue(players)
    const router = createMemoryRouter(
        [{ path: '/rookie-draft-room', Component: RookieDraftRoomScreen }],
        {
            initialEntries: ['/rookie-draft-room?draftId=rookies'],
        },
    )
    await act(async () => {
        render(
            <FeedbackProvider>
                <RouterProvider router={router} />
            </FeedbackProvider>,
        )
    })
    expect(screen.getByText('2 over')).toBeTruthy()
})

it('keeps names inert and makes the named waiver decision cancellable', async () => {
    await act(async () => {
        fireEvent.click(screen.getByText('Marcus Reed'))
    })
    expect(room.drop).not.toHaveBeenCalled()
    await press('Drop Marcus Reed')
    const prompt = screen.getByRole('dialog', { name: 'Drop Marcus Reed?' })
    expect(prompt.textContent).toMatch(/waivers.*claim.*undo/i)
    await press('Cancel')
    expect(room.roster).toHaveBeenCalledTimes(1)
    expect(room.drop).not.toHaveBeenCalled()
    expect(button('Drop Marcus Reed')).toHaveProperty('disabled', false)
})

it('does not queue a second choice or submit twice on repeated presses', async () => {
    const first = button('Drop Marcus Reed')
    const second = button('Drop Isaiah Cole')
    await act(async () => {
        fireEvent.click(first)
        fireEvent.click(second)
    })
    expect(room.drop).not.toHaveBeenCalled()
    const reply = Promise.withResolvers<void>()
    room.drop.mockReturnValueOnce(reply.promise)
    const approve = button('Drop')
    await act(async () => {
        fireEvent.click(approve)
        fireEvent.click(approve)
    })
    expect(room.drop).toHaveBeenCalledExactlyOnceWith('row-0', 'season', 'rookies')
    room.roster.mockResolvedValue(players.slice(1))
    await act(async () => {
        reply.resolve()
    })
    expect(screen.getByText('1 over')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Drop' })).toBeNull()
    await press('Drop Isaiah Cole')
    expect(screen.getByText('Drop Isaiah Cole?')).toBeTruthy()
    expect(room.drop).toHaveBeenCalledTimes(1)
})

it('discards a decision if the draft was reopened while it was on screen', async () => {
    await press('Drop Marcus Reed')
    room.read.mockResolvedValue({
        ...finished,
        draft: { ...finished.draft, status: 'in_progress' },
    })
    await act(async () => {
        await room.reconnect()
    })
    await press('Drop')
    expect(room.drop).not.toHaveBeenCalled()
    expect(screen.queryByText('Trim Your Roster')).toBeNull()
})

it('requires a fresh choice if the active roster no longer identifies the same player', async () => {
    await press('Drop Marcus Reed')
    const replacement = rosterPlayer({ id: players[0].id })
    room.roster.mockResolvedValue([replacement, ...players.slice(1)])
    await press('Drop')
    expect(room.drop).not.toHaveBeenCalled()
    expect(button('Drop Player A')).toHaveProperty('disabled', false)
})

it('waits for a new choice if the room is rejoining during the roster check', async () => {
    await press('Drop Marcus Reed')
    const check = Promise.withResolvers<typeof players>()
    room.roster.mockReturnValueOnce(check.promise)
    await press('Drop')
    const join = Promise.withResolvers<typeof finished>()
    room.read.mockReturnValueOnce(join.promise)
    act(() => {
        void room.reconnect()
    })
    await act(async () => {
        check.resolve(players)
    })
    expect(room.drop).not.toHaveBeenCalled()
    await act(async () => {
        join.resolve(finished)
    })
    expect(button('Drop Marcus Reed')).toHaveProperty('disabled', false)
})
