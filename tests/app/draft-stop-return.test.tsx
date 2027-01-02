// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DraftRoomScreen from '@/components/screens/modals/draft-room'
import RookieDraftRoomScreen from '@/components/screens/modals/rookie-draft-room'
import { FeedbackProvider } from '@/components/ui/feedback'
import { setTeamInView } from '@/lib/decision'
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
    vi.restoreAllMocks()
    vi.clearAllMocks()
})

const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

function showDraft(kind: 'auction' | 'rookie', isMock = false, status = 'in_progress') {
    const draft = { id: kind, leagueId: 'league', status, isMock }
    const order = [{ position: 1, memberId: 'commissioner', teamName: 'Comets' }]
    const state = kind === 'auction' ? {
        draft: { ...draft, nominationOrderMode: 'user_nominated' }, order, currentNominatorMemberId: 'commissioner',
        budgets: [], nominations: [], activeBids: [], openNomination: null,
    } : {
        draft: { ...draft, leagueSeasonId: 'season', isCurrentSeason: true }, orders: order, prospects: [], picks: [], nextPick: null,
    }
    room.read.mockResolvedValue(state)
}

function showLeague(id: string) {
    room.league = id
    setTeamInView(`team-in-${id}`)
}

async function openRoom(kind: 'auction' | 'rookie', isMock?: boolean, status?: string) {
    vi.useFakeTimers()
    setSessionOwner('commissioner-account')
    showLeague('league')
    showDraft(kind, isMock, status)
    const path = kind === 'auction' ? '/draft-room' : '/rookie-draft-room'
    const router = createMemoryRouter([
        { path, Component: kind === 'auction' ? DraftRoomScreen : RookieDraftRoomScreen },
        { path: '/league', element: 'League' },
        { path: '/roster', element: 'Roster' },
    ], { initialEntries: [`${path}?draftId=${kind}`] })
    await act(async () => { render(<FeedbackProvider><RouterProvider router={router} /></FeedbackProvider>) })
    return router
}

function holdReply() {
    const reply = Promise.withResolvers<void>()
    room.post.mockReturnValueOnce(reply.promise)
    return {
        accept: () => act(async () => { reply.resolve() }),
        refuse: () => act(async () => { reply.reject(new Error('The server refused it.')) }),
    }
}

async function confirmStop(kind: 'auction' | 'rookie', isMock: boolean) {
    const router = await openRoom(kind, isMock)
    const reply = holdReply()
    await press('Stop draft')
    await press('Stop Draft')
    expect(room.post).toHaveBeenCalledExactlyOnceWith(`/draft/${kind}/stop`, {})
    return { router, ...reply }
}

async function leaveAppAndReturn() {
    for (const state of ['hidden', 'visible'] as const) {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    }
}

const departures = ['change accounts', 'switch leagues', 'return to the original league', 'switch rooms', 'leave the room'] as const
async function depart(router: Awaited<ReturnType<typeof openRoom>>, change: typeof departures[number]) {
    const switchLeague = async (id: string) => {
        showLeague(id)
        await act(() => router.navigate(router.state.location))
    }
    if (change === 'change accounts') setSessionOwner('another-account')
    if (change === 'switch leagues' || change === 'return to the original league') await switchLeague('other-league')
    if (change === 'return to the original league') await switchLeague('league')
    if (change === 'switch rooms') await act(() => router.navigate('/draft-room?draftId=other'))
    if (change === 'leave the room') await act(() => router.navigate('/roster'))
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

it.each(departures)('ignores a late stop when commissioners %s', async change => {
    const { router, accept } = await confirmStop('auction', false)
    await depart(router, change)
    const destination = router.state.location
    await accept()
    expect(router.state.location).toEqual(destination)
})

it.each(departures)('says a stop was refused after commissioners %s', async change => {
    const { router, refuse } = await confirmStop('auction', false)
    await depart(router, change)
    await refuse()
    // The next account must not read the last one's failure.
    const own = change !== 'change accounts'
    expect(document.body.textContent?.includes('Could not stop draft')).toBe(own)
    expect(document.body.textContent).toContain(own ? 'The server refused it.' : 'Your account changed')
})

// A bid's live update blocks new commands until the room is read again. An action already under way must still finish.
it.each([['Stop', 'stop'], ['Reset', 'reset']])('sends a %s confirmed just after a live update', async (name, path) => {
    await openRoom('auction')
    room.post.mockResolvedValue(undefined)
    await press(`${name} draft`)
    act(() => room.change())
    await press(`${name} Draft`)
    expect(room.post).toHaveBeenCalledExactlyOnceWith(`/draft/auction/${path}`, {})
})

it.each([['Stop', 'in_progress'], ['Reset', 'in_progress'], ['Pause', 'in_progress'], ['Resume', 'paused']])(
    'says why the server refused a %s after a live update', async (name, status) => {
        await openRoom('auction', false, status)
        const { refuse } = holdReply()
        await press(`${name} draft`)
        if (name === 'Stop' || name === 'Reset') await press(`${name} Draft`)
        act(() => room.change())
        await refuse()
        expect(document.body.textContent).toContain(`Could not ${name.toLowerCase()} draft`)
        expect(document.body.textContent).toContain('The server refused it.')
    },
)

it('shows the paused room when a live update beats the pause reply', async () => {
    await openRoom('auction')
    const { accept } = holdReply()
    await press('Pause draft')
    showDraft('auction', false, 'paused')
    act(() => room.change())
    await accept()
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(screen.getByRole('button', { name: 'Resume draft' })).toHaveProperty('disabled', false)
})

describe.each([['Stop'], ['Reset']])('a %s confirmation left open', name => {
    it('is sent after commissioners leave the app and return', async () => {
        await openRoom('auction')
        room.post.mockResolvedValue(undefined)
        await press(`${name} draft`)
        await leaveAppAndReturn()
        await press(`${name} Draft`)
        expect(room.post).toHaveBeenCalledExactlyOnceWith(`/draft/auction/${name.toLowerCase()}`, {})
    })

    it.each(departures)('is sent or says why not when commissioners %s', async change => {
        const router = await openRoom('auction')
        room.post.mockResolvedValue(undefined)
        await press(`${name} draft`)
        await depart(router, change)
        await press(`${name} Draft`)
        if (change === 'leave the room' || change === 'switch rooms') {
            expect(room.post).toHaveBeenCalledExactlyOnceWith(`/draft/auction/${name.toLowerCase()}`, {})
        } else {
            expect(room.post).not.toHaveBeenCalled()
            expect(document.body.textContent).toMatch(/was not sent|before it was sent/)
        }
    })
})

it('returns to League when a stop is accepted after commissioners leave the app and return', async () => {
    const { router, accept } = await confirmStop('auction', false)
    await leaveAppAndReturn()
    await accept()
    expect(router.state.location).toMatchObject({ pathname: '/league', search: '?tab=draft' })
})
