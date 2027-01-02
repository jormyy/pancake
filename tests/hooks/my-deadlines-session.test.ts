// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberTransactionState } from '../helpers/fixtures'
import { useMyDeadlines } from '@/hooks/use-my-deadlines'
import { clearScreenViews } from '@/lib/cache/screen-cache'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { todayLeague } from '@/lib/timezone'

const state = vi.hoisted(() => ({
    user: 'account',
    member: 'member',
    league: { id: 'league', status: 'active', timezone: 'America/Los_Angeles', trade_deadline: '2027-02-11', weekly_add_limit: 7, waiver_mode: 'rolling' },
    read: vi.fn(),
}))

vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: state.user } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: state.member, leagues: state.league },
        currentLeague: state.league,
        membershipValidated: true,
        refresh: vi.fn(),
    }),
}))
vi.mock('@/lib/supabase', () => ({
    supabase: {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: state.user }, access_token: 'fixture' } } }),
        },
    },
}))
vi.mock('@/lib/league-version', () => ({
    compareLeagueVersions: (a: string, b: string) => (BigInt(a) > BigInt(b) ? 1 : BigInt(a) < BigInt(b) ? -1 : 0),
    leagueVersionSnapshot: () => ({ version: '1', changes: [] }),
    seedLeagueVersion: (_league: string, value: unknown) => String(value),
    readLeagueVersion: async () => ({ version: '1', changes: [] }),
    subscribeLeagueVersion: () => () => {},
}))

function settings() {
    return {
        context: {
            leagueId: state.league.id,
            memberId: state.member,
            seasonId: 'season',
            seasonYear: 2027,
            weekNumber: 4,
            today: todayLeague(state.league.timezone),
            version: 1,
            stale: false,
        },
    }
}

function snapshot(limit: number, stale = false) {
    const league = { ...state.league, weekly_add_limit: limit }
    return {
        context: { ...settings().context, stale, league, member: { user_id: state.user }, season: { id: 'season', is_current: true } },
        waiverPriority: 3,
        claims: [],
        transactionState: memberTransactionState({
            weeklyAddLimit: limit,
            weeklyAddCount: 0,
            waiverMode: 'rolling',
            leagueSeasonId: 'season',
            addLimitResetsAt: '2027-02-08T05:00:00Z',
        }),
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
    clearScreenViews()
    state.user = 'account'
    state.member = 'member'
    state.league = { id: 'league', status: 'active', timezone: 'America/Los_Angeles', trade_deadline: '2027-02-11', weekly_add_limit: 7, waiver_mode: 'rolling' }
    state.read.mockReset()
    setSessionOwner('account')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(await state.read()), { status: 200 })))
})

afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

// Signing out and back in as the same account without a remount must update the subscribed session generation and resume reads.
describe('My deadlines follows real session generation changes', () => {
    it('resumes fresh reads after same-person sign-out and sign-in while Updating without remount or parent rerender', async () => {
        state.read
            .mockResolvedValueOnce(snapshot(7, false))
            .mockResolvedValueOnce(snapshot(8, true))
            .mockResolvedValueOnce(snapshot(8, false))

        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')

            state.league = { ...state.league, weekly_add_limit: 8 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')
            expect(state.read).toHaveBeenCalledTimes(2)

            await act(async () => {
                setSessionOwner(null)
                setSessionOwner('account')
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(state.read).toHaveBeenCalledTimes(3)
            expect(view.result.current.data?.adds?.count).toBe('8 of 8')
            expect(view.result.current.status).toBeNull()
            expect(view.result.current.failed).toBe(false)
        } finally { view.unmount() }
    })

    it('clears deadlines and halts stale polling on sign-out, then recovers on sign-in', async () => {
        state.read
            .mockResolvedValueOnce(snapshot(7, false))
            .mockResolvedValueOnce(snapshot(8, true))
            .mockResolvedValueOnce(snapshot(8, false))

        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            state.league = { ...state.league, weekly_add_limit: 8 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.status).toBe('Updating…')
            expect(state.read).toHaveBeenCalledTimes(2)

            await act(async () => {
                setSessionOwner(null)
                await vi.advanceTimersByTimeAsync(10_000)
            })
            expect(view.result.current.data).toBeUndefined()
            expect(state.read).toHaveBeenCalledTimes(2)

            await act(async () => {
                setSessionOwner('account')
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(state.read).toHaveBeenCalledTimes(3)
            expect(view.result.current.data?.adds?.count).toBe('8 of 8')
            expect(view.result.current.status).toBeNull()
        } finally { view.unmount() }
    })
})

it('reads once when focus follows the return to the page', async () => {
    const page = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    state.read.mockResolvedValue(snapshot(7))
    const view = renderHook(() => useMyDeadlines(settings()))
    const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(100) })
    await settle()
    page.mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    const held = Promise.withResolvers<ReturnType<typeof snapshot>>()
    state.read.mockClear()
    state.read.mockReturnValue(held.promise)
    page.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await act(async () => { held.resolve(snapshot(7)) })
    await settle()
    expect(state.read).toHaveBeenCalledOnce()
    view.unmount()
    page.mockRestore()
})

