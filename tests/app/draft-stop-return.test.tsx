// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import DraftRoomScreen from '@/components/screens/modals/draft-room'
import RookieDraftRoomScreen from '@/components/screens/modals/rookie-draft-room'
import { FeedbackProvider } from '@/components/ui/feedback'
import { setSessionOwner } from '@/lib/session-cache-registry'

const room = vi.hoisted(() => ({
    league: 'league', read: vi.fn(), post: vi.fn(),
    change: vi.fn<() => void>(), reconnect: vi.fn<() => Promise<boolean>>(),
}))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'commissioner' }, currentLeague: { id: room.league }, isCommissioner: true,
}) }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: room.read }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/lib/shared/api', () => ({ apiPost: room.post }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: (_topic: string, handlers: { onChange: () => void; onReconnect: () => Promise<boolean> }) => {
        room.change.mockImplementation(handlers.onChange)
        room.reconnect.mockImplementation(handlers.onReconnect)
        return {}
    },
    unsubscribeFromTableChanges: vi.fn(), reportRealtimeCleanup: vi.fn(),
}))

afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
})

async function confirmStop(kind: 'auction' | 'rookie', isMock: boolean) {
    vi.useFakeTimers()
    setSessionOwner('commissioner-account')
    room.league = 'league'
    const reply = Promise.withResolvers<void>()
    room.post.mockReturnValueOnce(reply.promise)
    const draft = { id: kind, leagueId: room.league, status: 'in_progress', isMock }
    const order = [{ position: 1, memberId: 'commissioner', teamName: 'Comets' }]
    const state = kind === 'auction' ? {
        draft: { ...draft, nominationOrderMode: 'user_nominated' }, order, currentNominatorMemberId: 'commissioner',
        budgets: [], nominations: [], activeBids: [], openNomination: null,
    } : {
        draft: { ...draft, leagueSeasonId: 'season', isCurrentSeason: true }, orders: order, picks: [], nextPick: null,
    }
    room.read.mockResolvedValue(state)
    const path = kind === 'auction' ? '/draft-room' : '/rookie-draft-room'
    const router = createMemoryRouter([
        { path, Component: kind === 'auction' ? DraftRoomScreen : RookieDraftRoomScreen },
        { path: '/league', element: 'League' },
        { path: '/roster', element: 'Roster' },
    ], { initialEntries: [`${path}?draftId=${kind}`] })
    await act(async () => { render(<FeedbackProvider><RouterProvider router={router} /></FeedbackProvider>) })
    fireEvent.click(screen.getByRole('button', { name: 'Stop draft' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop Draft' })) })
    expect(room.post).toHaveBeenCalledExactlyOnceWith(`/draft/${kind}/stop`, {})
    return { router, accept: () => act(async () => { reply.resolve() }) }
}

// The auction admin journey can receive the draft update before the stop request returns.
it.each([false, true])('returns to League when a live update beats the auction stop reply (mock: %s)', async isMock => {
    const { router, accept } = await confirmStop('auction', isMock)
    act(() => room.change())
    expect(router.state.location.pathname).toBe('/draft-room')
    await accept()
    expect(router.state.location).toMatchObject({ pathname: '/league', search: '?tab=draft' })
})

it.each([false, true])('returns to League when a rookie room reconnects during stop (mock: %s)', async isMock => {
    const { router, accept } = await confirmStop('rookie', isMock)
    const refresh = Promise.withResolvers<null>()
    room.read.mockReturnValueOnce(refresh.promise)
    act(() => { void room.reconnect() })
    await accept()
    expect(router.state.location).toMatchObject({ pathname: '/league', search: '?tab=draft' })
    await act(async () => { refresh.resolve(null) })
})

it.each(['change accounts', 'switch leagues', 'return to the original league', 'switch rooms', 'leave the room'] as const)(
    'ignores a late stop when commissioners %s', async change => {
        const { router, accept } = await confirmStop('auction', false)
        const switchLeague = async (id: string) => {
            room.league = id
            await act(() => router.navigate(router.state.location))
        }
        if (change === 'change accounts') setSessionOwner('another-account')
        if (change === 'switch leagues' || change === 'return to the original league') await switchLeague('other-league')
        if (change === 'return to the original league') await switchLeague('league')
        if (change === 'switch rooms') await act(() => router.navigate('/draft-room?draftId=other'))
        if (change === 'leave the room') await act(() => router.navigate('/roster'))
        const destination = router.state.location
        await accept()
        expect(router.state.location).toEqual(destination)
    },
)
