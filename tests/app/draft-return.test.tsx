// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import League from '@/components/screens/tabs/league'
import DraftRoomTab from '@/components/screens/tabs/draft'
import { FeedbackProvider } from '@/components/ui/feedback'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

const api = vi.hoisted(() => ({
    view: vi.fn(),
    cached: vi.fn(),
    lookup: vi.fn(),
    warning: vi.fn(),
    post: vi.fn(),
    status: 'offseason',
}))
vi.mock('@/lib/cache/screen-cache', () => ({
    cachedScreenView: api.cached,
    readScreenView: api.view,
    screenCacheKey: JSON.stringify,
    subscribeScreenView: () => () => {},
    subscribeScreenContext: () => () => {},
    latestScreenContext: () => ({ seasonId: 'season' }),
}))
vi.mock('@/lib/shared/api', () => ({ apiReadPost: api.warning, apiPost: api.post }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/draft', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/draft')>()),
    acquireJoinableDraft: () => ({ promise: api.lookup(), release: vi.fn() }),
}))
vi.mock('@/lib/rookieDraft', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/rookieDraft')>()),
    getActiveRookieDraft: () => api.lookup(),
}))
vi.mock('@/lib/deferred-screens', () => ({ deferredDraftRoom: () => <div>Auction</div> }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: 'member', leagues: { id: 'league' } },
        currentLeague: { id: 'league', status: api.status },
        membershipValidated: true,
        isCommissioner: true,
    }),
}))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: vi.fn() }))
vi.mock('@/lib/window-dimensions', () => ({
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))

const lobby = {
    activeDraft: null,
    rooms: [
        {
            id: 'room',
            status: 'pending',
            roomName: 'Practice',
            draftType: 'auction',
            isCreator: true,
            isJoined: true,
            creatorTeamName: 'Team',
            participants: [{ memberId: 'member' }, { memberId: 'other' }],
        },
    ],
}

beforeEach(() => {
    vi.resetAllMocks()
    clearSessionCaches()
    setSessionOwner('account')
    api.status = 'offseason'
    api.view.mockResolvedValue(lobby)
    api.warning.mockResolvedValue({ warning: { code: null } })
    api.post.mockResolvedValue({ draft: { id: 'room' } })
    api.lookup.mockResolvedValue(null)
})
afterEach(() => {
    vi.restoreAllMocks()
})

async function mount(path = '/league?tab=draft') {
    const router = createMemoryRouter(
        [
            { path: '/league', Component: League },
            { path: '/draft', Component: DraftRoomTab },
            { path: '/draft-room', element: 'Auction' },
            { path: '/rookie-draft-room', element: 'Rookies' },
        ],
        { initialEntries: [path] },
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

const press = (name: string | RegExp) =>
    act(async () => {
        fireEvent.click(screen.getByRole('button', { name }))
    })
const startRookie = /Start rookie draft,/

it('unlocks Start when the opening-night check finishes while hidden', async () => {
    const check = Promise.withResolvers<unknown>()
    api.warning.mockReturnValueOnce(check.promise)
    await mount()
    await press(startRookie)
    const start = () => screen.getByRole('button', { name: startRookie })
    expect(start()).toHaveProperty('disabled', true)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => check.resolve({ warning: { code: null } }))
    visibility.mockReturnValue('visible')
    await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(start()).toHaveProperty('disabled', false)
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(startRookie)
    expect(screen.getByRole('dialog', { name: 'Start Rookie Draft?' })).toBeTruthy()
    expect(api.post).not.toHaveBeenCalled()
})

it.each(['mock Start', 'rookie warning'])(
    'ignores a late %s after switching to Picks',
    async (kind) => {
        const pending = Promise.withResolvers<unknown>()
        const mock = kind === 'mock Start'
        const request = mock ? api.post : api.warning
        request.mockReturnValueOnce(pending.promise)
        const router = await mount()
        await press(mock ? 'Start Practice' : startRookie)
        expect(request).toHaveBeenCalledOnce()
        await press('League sections')
        await press('Picks')
        expect(router.state.location.search).toBe('?tab=picks')
        await act(async () =>
            pending.resolve(mock ? { draft: { id: 'room' } } : { warning: { code: null } }),
        )
        expect(router.state.location).toMatchObject({ pathname: '/league', search: '?tab=picks' })
        expect(screen.queryByRole('dialog', { name: 'Start Rookie Draft?' })).toBeNull()
    },
)

const liveRookie = { ...lobby, activeDraft: { id: 'rookie', draftType: 'snake', status: 'in_progress', isMock: false } }

it('finishes a Sync whose lookup was interrupted by leaving the app', async () => {
    const check = Promise.withResolvers<unknown>()
    api.status = 'drafting'
    api.cached.mockReturnValue({ value: liveRookie })
    api.view.mockResolvedValue(liveRookie)
    api.lookup.mockReturnValueOnce(check.promise)
    await mount()
    await press('Sync traded picks')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { check.resolve(liveRookie.activeDraft) })
    expect(api.post).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Sync traded picks' })).toHaveProperty('disabled', false)
})

it.each([
    ['auction', 'hidden', 'started'],
    ['rookie', 'offline', 'started'],
    ['auction', 'offline', 'refused'],
    ['sync', 'hidden', 'synced'],
    ['sync', 'offline', 'refused'],
] as const)(
    '%s shows its %s reply on return: %s',
    async (kind, interruption, result) => {
        const auction = kind === 'auction'
        const sync = kind === 'sync'
        const start = sync ? 'Sync traded picks' : auction ? /Start auction draft,/ : startRookie
        const reply = Promise.withResolvers<unknown>()
        api.status = sync ? 'drafting' : auction ? 'setup' : 'offseason'
        const current = sync ? liveRookie : lobby
        api.cached.mockReturnValue({ value: current })
        api.view.mockResolvedValue(current)
        api.lookup.mockResolvedValue(current.activeDraft)
        api.post.mockReturnValueOnce(reply.promise)
        const router = await mount()
        await press(start)
        if (!sync) await press(auction ? 'Start Auction' : 'Start Rookie')
        expect(api.post).toHaveBeenCalledOnce()

        const visible = vi.spyOn(document, 'visibilityState', 'get')
        const online = vi.spyOn(navigator, 'onLine', 'get')
        const interrupt = (away: boolean) =>
            act(async () => {
                if (interruption === 'hidden') {
                    visible.mockReturnValue(away ? 'hidden' : 'visible')
                    document.dispatchEvent(new Event('visibilitychange'))
                } else {
                    online.mockReturnValue(!away)
                    window.dispatchEvent(new Event(away ? 'offline' : 'online'))
                }
            })
        await interrupt(true)
        const draft = {
            id: 'started',
            league_id: 'league',
            draft_type: auction ? 'auction' : 'snake',
            status: 'in_progress',
        }
        await act(async () => {
            if (result === 'refused') reply.reject(new Error('League not ready'))
            else reply.resolve({ draft })
        })
        expect(router.state.location.pathname).toBe('/league')
        // A refusal is told at once, since this person may open another screen before they are back online.
        expect(screen.getByRole('button', { name: start })).toHaveProperty('disabled', result !== 'refused')
        await interrupt(false)
        if (result !== 'started') {
            expect(screen.getByRole('button', { name: start })).toHaveProperty('disabled', false)
            expect(screen.getByText(result === 'refused' ? 'League not ready' : 'Pick slots updated to reflect traded picks.')).toBeTruthy()
            expect(api.post).toHaveBeenCalledOnce()
            return
        }
        expect(router.state.location).toMatchObject({
            pathname: auction ? '/draft-room' : '/rookie-draft-room',
            search: '?draftId=started',
        })
        expect(screen.queryByRole('button', { name: start })).toBeNull()
        expect(api.post).toHaveBeenCalledOnce()
    },
)

it('offers a fresh lookup when an online return to a cached rookie room fails', async () => {
    api.lookup
        .mockResolvedValueOnce({ id: 'first', draftType: 'snake' })
        .mockRejectedValueOnce(new Error('Room unavailable'))
        .mockResolvedValueOnce({ id: 'next', draftType: 'snake' })
    const router = await mount('/draft')
    expect(router.state.location.search).toBe('?draftId=first')
    await act(() => router.navigate('/draft'))
    expect(api.lookup).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Room unavailable')).toBeTruthy()
    await press('Try Again')
    expect(router.state.location).toMatchObject({
        pathname: '/rookie-draft-room',
        search: '?draftId=next',
    })
})

it('retries the failed cached League draft view from the inline status notice', async () => {
    api.cached.mockReturnValue({ value: lobby })
    api.view.mockRejectedValueOnce(new Error('Lobby unavailable'))
    await mount()
    const name = /Live draft status could not refresh/
    const retry = await screen.findByRole('button', { name })
    await act(async () => {
        fireEvent.click(retry)
    })
    expect(api.view).toHaveBeenCalledTimes(2)
    expect(api.view).toHaveBeenLastCalledWith(
        api.view.mock.calls[0][0],
        expect.objectContaining({ force: true }),
    )
    expect(api.lookup).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getByRole('button', { name: startRookie })).toHaveProperty('disabled', false)
})

async function typeTimer(text: string, rookie = false) {
    if (rookie) api.status = 'drafting'
    await mount()
    await press('New mock room')
    if (rookie) {
        fireEvent.click(screen.getByRole('radio', { name: 'Rookie room' }))
        fireEvent.click(screen.getByRole('radio', { name: 'Minutes' }))
    }
    return enterTimerDigits(text, rookie)
}

function enterTimerDigits(text: string, rookie: boolean) {
    const input = screen.getByLabelText<HTMLInputElement>(
        rookie ? 'Custom pick duration' : 'Custom timer seconds',
    )
    fireEvent.change(input, { target: { value: '' } })
    for (const digit of text) fireEvent.change(input, { target: { value: input.value + digit } })
    fireEvent.blur(input)
    return input
}

it.each([
    ['auction', '305', '305-second timer', 305],
    ['rookie', '52', '52m per pick', 3120],
] as const)(
    'confirms and submits the full %s timer when a typed prefix matches a preset',
    async (kind, text, duration, seconds) => {
        const rookie = kind === 'rookie'
        api.status = rookie ? 'offseason' : 'setup'
        await mount()
        const shown = enterTimerDigits(text, rookie).value
        await press(rookie ? startRookie : /Start auction draft,/)
        const review = screen.getByRole('dialog', { name: /^Start .* Draft\?$/ }).textContent
        await press(rookie ? 'Start Rookie' : 'Start Auction')
        expect({ shown, review, sent: api.post.mock.calls[0]?.[1].timerSeconds }).toEqual({
            shown: text,
            review: expect.stringContaining(duration),
            sent: seconds,
        })
    },
)

it.each([
    ['305', 'seconds', 305],
    ['150', 'seconds', 150],
    ['15', 'minutes', 900],
] as const)(
    'saves the complete mock timer when typing %s %s digit by digit',
    async (text, unit, seconds) => {
        const input = await typeTimer(text, unit === 'minutes')
        const shown = input.value
        await press('Create mock draft room')
        expect({ shown, sent: api.post.mock.calls[0]?.[1].timerSeconds }).toEqual({
            shown: text,
            sent: seconds,
        })
    },
)

it('blocks creation for an invalid custom mock timer until a valid timer is chosen', async () => {
    const input = await typeTimer('4')
    expect(input.value).toBe('4')
    expect(screen.getByRole('alert').textContent).toContain('5 through 3600')
    await press('Create mock draft room')
    expect(api.post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: '30 seconds' }))
    await press('Create mock draft room')
    expect(api.post).toHaveBeenCalledExactlyOnceWith(
        '/draft/mock-room/create',
        expect.objectContaining({ timerSeconds: 30 }),
    )
})
