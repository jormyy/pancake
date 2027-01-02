// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RookieDraftRoomScreen from '@/components/screens/modals/rookie-draft-room'
import { FeedbackProvider } from '@/components/ui/feedback'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { rosterPlayer } from '../helpers/fixtures'

const room = vi.hoisted(() => ({
    read: vi.fn(),
    post: vi.fn(),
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
vi.mock('@/lib/shared/api', () => ({ apiPost: room.post }))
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

beforeEach(() => {
    vi.resetAllMocks()
    setSessionOwner('manager-account')
    room.read.mockResolvedValue(finished)
    room.roster.mockResolvedValue(players)
})

afterEach(() => {
    vi.useRealTimers()
})

async function mountRoom() {
    const router = createMemoryRouter(
        [
            { path: '/rookie-draft-room', Component: RookieDraftRoomScreen },
            { path: '/league', element: 'League' },
        ],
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
    return router
}

// A phone can send pointerup and click to the prospect that replaced Retry during reconnection.
async function holdRetryThroughRecovery(isMock: boolean) {
    const prospect = { ...players[1].players, taxi_eligible: true, draft_overall_pick: 1 }
    const pick = {
        overallPick: 1, round: 1, pickInRound: 1, memberId: 'manager', teamName: 'Comets',
        player: null, skippedAt: null, timerExpiresAt: null,
    }
    room.read.mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({
        ...finished, draft: { ...finished.draft, status: 'in_progress', isMock },
        picks: [pick], nextPick: pick, prospects: [prospect],
    })
    await mountRoom()
    const touch = { pointerType: 'touch', pointerId: 2, button: 0, isPrimary: true }
    fireEvent.pointerDown(button('Could not load this draft. Tap to retry.'), touch)
    await act(async () => { await room.reconnect() })
    const choice = button(`${isMock ? 'Pick' : 'Select'} Isaiah Cole`)
    expect(choice).toHaveProperty('disabled', false)
    const release = () => act(async () => {
        fireEvent.pointerUp(choice, touch)
        fireEvent(choice, new PointerEvent('click', { ...touch, bubbles: true, detail: 1 }))
    })
    return { choice, prospect, touch, release }
}

// In the recovery trace, the mouse can reach the new button while the original finger is still down.
it.each([true, false].flatMap(isMock => ['right click', 'drag off', 'held left button'].map(mouse => ({ isMock, mouse }))))(
    'does not let a $mouse on a rookie authorize the Retry touch (mock: $isMock)', async ({ isMock, mouse }) => {
        const { choice, release } = await holdRetryThroughRecovery(isMock)
        const pointer = { pointerType: 'mouse', pointerId: 1, button: mouse === 'right click' ? 2 : 0, isPrimary: true }
        fireEvent.pointerDown(choice, pointer)
        if (mouse === 'right click') fireEvent.pointerUp(choice, pointer)
        if (mouse === 'drag off') fireEvent.pointerUp(document.body, pointer)
        await release()
        expect(room.post).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).toBeNull()
    },
)

it.each([true, false])('requires a new press after a held Retry becomes a rookie choice (mock: %s)', async isMock => {
    const { choice, prospect, touch, release } = await holdRetryThroughRecovery(isMock)
    await release()
    expect(room.post).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.pointerDown(choice, touch)
    fireEvent.pointerCancel(choice, touch)
    await release()
    expect(room.post).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()

    if (isMock) {
        fireEvent.pointerDown(choice, touch)
        await release()
        expect(room.post).toHaveBeenCalledExactlyOnceWith('/draft/rookies/snake-pick', {
            memberId: 'manager', playerId: prospect.id, toTaxi: false,
        })
    } else {
        fireEvent.click(choice, { detail: 0 })
        expect(await screen.findByRole('dialog', { name: 'Draft Isaiah Cole' })).toBeTruthy()
        expect(room.post).not.toHaveBeenCalled()
    }
})

// The guard above also threw away a deliberate press when another pointer moved or pressed elsewhere.
it.each(['hovering mouse leaves', 'right click lands on the banner'])('keeps a rookie press when a %s', async interruption => {
    const { choice, prospect, touch, release } = await holdRetryThroughRecovery(true)
    await release()
    const mouse = { pointerType: 'mouse', pointerId: 1, isPrimary: true }
    fireEvent.pointerDown(choice, touch)
    if (interruption === 'hovering mouse leaves') fireEvent.pointerLeave(choice, { ...mouse, button: -1, relatedTarget: document.body })
    else {
        const banner = screen.getByText(/On the clock|Your pick/i)
        fireEvent.pointerDown(banner, { ...mouse, button: 2 })
        fireEvent.pointerUp(banner, { ...mouse, button: 2 })
    }
    await release()
    expect(room.post).toHaveBeenCalledExactlyOnceWith('/draft/rookies/snake-pick', {
        memberId: 'manager', playerId: prospect.id, toTaxi: false,
    })
})

it('keeps a mouse press dragged out of the list and back before release', async () => {
    const { choice, release } = await holdRetryThroughRecovery(true)
    await release()
    const mouse = { pointerType: 'mouse', pointerId: 1, button: 0, isPrimary: true }
    fireEvent.pointerDown(choice, { ...mouse, buttons: 1 })
    fireEvent.pointerLeave(choice, { ...mouse, button: -1, buttons: 1, relatedTarget: document.body })
    await act(async () => {
        fireEvent.pointerUp(choice, mouse)
        fireEvent(choice, new PointerEvent('click', { ...mouse, bubbles: true, detail: 1 }))
    })
    expect(room.post).toHaveBeenCalledOnce()
})

// WebKit sends a tap's click under another pointer id, and Safari moves a tap just outside a button onto it.
it.each(['on a rookie, clicked under another id', 'just below a rookie'])('takes a tap %s', async where => {
    const { choice, touch, release } = await holdRetryThroughRecovery(true)
    await release()
    vi.spyOn(choice, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 300, 366, 60))
    const pressed = where.startsWith('on') ? choice : choice.parentElement!
    const finger = { ...touch, clientX: 200, clientY: pressed === choice ? 330 : 363 }
    fireEvent.pointerDown(pressed, finger)
    fireEvent.pointerUp(pressed, finger)
    await act(async () => { fireEvent(choice, new PointerEvent('click', { ...finger, pointerId: 1, pointerType: 'mouse', bubbles: true, detail: 1 })) })
    expect(room.post).toHaveBeenCalledOnce()
})

it('replaces an open selection with Trim when the final pick expires without leaving the room', async () => {
    vi.useFakeTimers()
    const prospect = { ...players[1].players, taxi_eligible: true, draft_overall_pick: 1 }
    const pick = {
        overallPick: 1,
        round: 1,
        pickInRound: 1,
        memberId: 'manager',
        teamName: 'Team',
        player: null,
        skippedAt: null,
        timerExpiresAt: new Date(Date.now() + 5000).toISOString(),
    }
    room.read.mockResolvedValue({
        ...finished,
        draft: {
            ...finished.draft,
            status: 'in_progress',
            timerExpiryBehavior: 'auto_pick',
            pickTimerSeconds: 60,
        },
        picks: [pick],
        nextPick: pick,
        prospects: [prospect],
    })
    room.roster.mockResolvedValue(players.slice(0, 1))
    const router = await mountRoom()
    await press('Select Isaiah Cole')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Drop Marcus Reed' }))
    expect(button('Confirm drafting Isaiah Cole')).toHaveProperty('disabled', false)

    room.post.mockResolvedValue({ processed: true, picked: true })
    room.roster.mockResolvedValue(players.slice(0, 2))
    room.read.mockResolvedValue({
        ...finished,
        draft: { ...finished.draft, completedAt: pick.timerExpiresAt },
        picks: [
            {
                ...pick,
                timerExpiresAt: null,
                player: { id: prospect.id, displayName: prospect.display_name },
            },
        ],
    })
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(room.post).toHaveBeenCalledExactlyOnceWith('/draft/rookies/process-expired-pick', {
        memberId: 'manager',
    })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Trim Your Roster' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(router.state.location.pathname).toBe('/rookie-draft-room')
    expect(screen.queryByRole('dialog')).toBeNull()
    await press('Trim Your Roster')
    expect(screen.getByText('1 over')).toBeTruthy()
    expect(room.drop).not.toHaveBeenCalled()
    await press('Back to League')
    expect(router.state.location.pathname).toBe('/league')
})

it('keeps names inert and makes the named waiver decision cancellable', async () => {
    await mountRoom()
    expect(screen.getByText('2 over')).toBeTruthy()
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
    await mountRoom()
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
    await mountRoom()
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
    await mountRoom()
    await press('Drop Marcus Reed')
    const replacement = rosterPlayer({ id: players[0].id })
    room.roster.mockResolvedValue([replacement, ...players.slice(1)])
    await press('Drop')
    expect(room.drop).not.toHaveBeenCalled()
    expect(button('Drop Player A')).toHaveProperty('disabled', false)
})

it('waits for a new choice if the room is rejoining during the roster check', async () => {
    await mountRoom()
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
