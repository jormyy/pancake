// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { memberTransactionState } from '../helpers/fixtures'
import { useMyDeadlines } from '@/hooks/use-my-deadlines'
import { invalidateScreenViews } from '@/lib/cache/screen-cache'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import { notifyLeagueChange } from '@/lib/league-changes'
import { todayLeague } from '@/lib/timezone'

const state = vi.hoisted(() => ({
    user: 'account', member: 'member', validated: true, bracket: vi.fn(),
    league: { id: 'league', status: 'active', timezone: 'America/Los_Angeles', trade_deadline: '2027-02-11', weekly_add_limit: 5, waiver_mode: 'rolling' },
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: state.user } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: state.member, leagues: state.league }, currentLeague: state.league, membershipValidated: state.validated, refresh: vi.fn(),
}) }))
vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.bracket }))

function settings(seasonId = 'season') {
    return { context: { leagueId: state.league.id, memberId: state.member, seasonId, seasonYear: 2027, weekNumber: 4, today: todayLeague(state.league.timezone), version: 1, stale: false } }
}
function snapshot(used = 3, season = 'season', options: { limit?: number; stale?: boolean } = {}) {
    const limit = options.limit ?? state.league.weekly_add_limit
    const league = { ...state.league, weekly_add_limit: limit }
    return {
        context: { ...settings(season).context, stale: options.stale ?? false, league, member: { user_id: state.user }, season: { id: season, is_current: true } },
        waiverPriority: 3, claims: [], transactionState: memberTransactionState({ weeklyAddLimit: limit, weeklyAddCount: used, waiverMode: 'rolling',
            leagueSeasonId: season, addLimitResetsAt: '2027-02-08T05:00:00Z' }),
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
    state.member = 'member'
    state.user = 'account'
    state.validated = true
    state.league = { id: 'league', status: 'active', timezone: 'America/Los_Angeles', trade_deadline: '2027-02-11', weekly_add_limit: 5, waiver_mode: 'rolling' }
    state.bracket.mockReset()
})

describe('My deadlines reads on League Settings focus', () => {
    it('requires a validated owner, skips other tabs, and removes personal facts on loss of access', async () => {
        boundary.read.mockResolvedValue(snapshot())
        state.validated = false
        const view = renderHook(() => useMyDeadlines(settings()))
        state.validated = true
        state.user = 'different-account'
        view.rerender()
        state.user = 'account'
        boundary.focused = false
        view.rerender()
        expect(boundary.read).not.toHaveBeenCalled()
        boundary.focused = true
        view.rerender()
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('2 of 5'))
        expect(boundary.read).toHaveBeenCalledExactlyOnceWith({ screen: 'roster', leagueId: 'league', memberId: 'member', params: { section: 'waivers', date: '2027-02-04' } })
        expect(state.bracket).not.toHaveBeenCalled()
        state.validated = false
        view.rerender()
        expect(view.result.current.data).toBeUndefined()
        view.unmount()
    })

    it('ignores late member and season responses and rechecks the actual final for the new season only', async () => {
        state.league = { ...state.league, status: 'playoffs' }
        const old = held<ReturnType<typeof snapshot>>()
        const oldData = snapshot()
        boundary.read.mockReturnValueOnce(old.promise).mockImplementation(async () => snapshot(4, 'new-season'))
        state.bracket.mockResolvedValue({ final: { isFinalized: true, winnerId: 'winner' } })
        const view = renderHook((season: string) => useMyDeadlines(settings(season)), { initialProps: 'season' })
        await waitFor(() => expect(boundary.read).toHaveBeenCalledOnce())
        state.member = 'next-member'
        view.rerender('new-season')
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('1 of 5'))
        await act(async () => old.resolve(oldData))
        expect(state.bracket).toHaveBeenCalledExactlyOnceWith('league', 'new-season')
        expect(view.result.current.data?.trades.title).toBe('The trade deadline no longer applies')
        expect(view.result.current.data?.adds?.count).toBe('1 of 5')
        view.unmount()
    })

    it('refreshes an open Settings group at the server reset before league midnight', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-08T04:59:59Z'))
        const fresh = snapshot(0)
        fresh.transactionState.addLimitResetsAt = '2027-02-15T05:00:00Z'
        boundary.read.mockResolvedValueOnce(snapshot(5)).mockResolvedValueOnce(fresh)
        const view = renderHook(() => useMyDeadlines(settings()))
        await act(async () => vi.advanceTimersByTimeAsync(999))
        expect(view.result.current.data?.adds?.count).toBe('0 of 5')
        await act(async () => vi.advanceTimersByTimeAsync(1))
        expect(view.result.current.data?.adds?.count).toBe('5 of 5')
        view.unmount()
    })

    it('waits on stale responses, rejects wrong-season and offline values, retries real failures, and refreshes on reconnect and claim changes', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
        boundary.read.mockResolvedValueOnce(snapshot(3, 'season', { stale: true })).mockResolvedValueOnce(snapshot(2, 'past')).mockResolvedValueOnce(snapshot())
            .mockResolvedValueOnce(snapshot(4)).mockResolvedValueOnce(snapshot(5))
        const view = renderHook(() => useMyDeadlines(settings()))
        await act(async () => vi.advanceTimersByTimeAsync(0))
        expect(view.result.current.failed).toBe(false)
        expect(view.result.current.data).toBeUndefined()
        expect(view.result.current.status).toBe('Updating…')
        await act(async () => vi.advanceTimersByTimeAsync(2_000))
        expect(view.result.current.failed).toBe(true)
        expect(view.result.current.data).toBeNull()
        expect(view.result.current.status).toBe('Could not verify deadlines.')
        await act(async () => {
            view.result.current.retry()
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(view.result.current.data?.adds?.count).toBe('2 of 5')
        expect(view.result.current.failed).toBe(false)
        expect(view.result.current.status).toBeNull()
        act(() => { boundary.online = false; window.dispatchEvent(new Event('offline')) })
        expect(view.result.current.status).toMatch(/Offline/)
        expect(view.result.current.data).toBeUndefined()
        await act(async () => {
            boundary.online = true
            window.dispatchEvent(new Event('online'))
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(view.result.current.data?.adds?.count).toBe('1 of 5')
        await act(async () => {
            notifyMemberClaimsChanged(state.member)
            await vi.advanceTimersByTimeAsync(0)
        })
        expect(view.result.current.data?.adds?.count).toBe('0 of 5')
        view.unmount()
    })

    // Ordinary league settings saves mark the server view stale during cooldown; keep last known deadlines readable while updating and recover automatically once fresh.
    it('keeps last known deadlines readable while updating after a weekly add limit save and recovers automatically', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
        state.league = { ...state.league, weekly_add_limit: 7 }
        const peerHeld = held<ReturnType<typeof snapshot>>()
        boundary.read
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 7 }))
            .mockReturnValueOnce(peerHeld.promise)
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 8, stale: true }))
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 8, stale: false }))
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 9, stale: true }))
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 9, stale: false }))
        const peer = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(peer.result.current.data?.adds?.count).toBe('7 of 7')
            expect(peer.result.current.status).toBeNull()
            expect(peer.result.current.failed).toBe(false)

            state.league = { ...state.league, weekly_add_limit: 8 }
            peer.rerender()
            expect(peer.result.current.data?.adds?.count).toBe('7 of 7')
            expect(peer.result.current.status).toBe('Updating…')
            expect(peer.result.current.failed).toBe(false)

            await act(async () => {
                peerHeld.resolve(snapshot(0, 'season', { limit: 8, stale: true }))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(peer.result.current.data?.adds?.count).toBe('7 of 7')
            expect(peer.result.current.status).toBe('Updating…')
            expect(peer.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(1_999))
            expect(boundary.read).toHaveBeenCalledTimes(2)
            await act(async () => vi.advanceTimersByTimeAsync(1))
            expect(boundary.read).toHaveBeenCalledTimes(3)
            expect(peer.result.current.data?.adds?.count).toBe('7 of 7')
            expect(peer.result.current.status).toBe('Updating…')
            expect(peer.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(4_000))
            expect(boundary.read).toHaveBeenCalledTimes(4)
            expect(peer.result.current.data?.adds?.count).toBe('8 of 8')
            expect(peer.result.current.status).toBeNull()
            expect(peer.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(10_000))
            expect(boundary.read).toHaveBeenCalledTimes(4)
        } finally { peer.unmount() }

        state.league = { ...state.league, weekly_add_limit: 9 }
        const owner = renderHook(() => useMyDeadlines(settings()))
        try {
            expect(owner.result.current.data?.adds?.count).toBe('8 of 8')
            expect(owner.result.current.status).toBe('Updating…')
            expect(owner.result.current.failed).toBe(false)
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(owner.result.current.data?.adds?.count).toBe('8 of 8')
            expect(owner.result.current.status).toBe('Updating…')
            expect(owner.result.current.failed).toBe(false)

            await act(async () => {
                notifyLeagueChange('league', { topic: 'version', scopes: null, version: '2', changes: [] })
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(owner.result.current.data?.adds?.count).toBe('9 of 9')
            expect(owner.result.current.status).toBeNull()
            expect(owner.result.current.failed).toBe(false)
        } finally { owner.unmount() }
    })

    // A persistently stale server view must back off cleanly and stop with Retry after three minutes rather than polling forever.
    it('uses growing backoff for stale views, stops with Retry after three minutes, and wakes immediately on focus', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
        state.league = { ...state.league, weekly_add_limit: 7 }
        const start = Date.now()
        const staleReadTimes: number[] = []
        let allowFresh = false
        boundary.read.mockImplementationOnce(async () => snapshot(0, 'season', { limit: 7 }))
            .mockImplementation(async () => {
                staleReadTimes.push(Date.now() - start)
                return snapshot(0, 'season', { limit: 8, stale: !allowFresh })
            })
        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')

            state.league = { ...state.league, weekly_add_limit: 8 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(119_999))
            expect(staleReadTimes).toEqual([0, 2_000, 6_000, 14_000, 30_000, 60_000])
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(1))
            expect(staleReadTimes).toEqual([0, 2_000, 6_000, 14_000, 30_000, 60_000, 120_000])
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(60_000))
            expect(staleReadTimes).toEqual([0, 2_000, 6_000, 14_000, 30_000, 60_000, 120_000, 180_000])
            expect(view.result.current.failed).toBe(true)
            expect(view.result.current.data).toBeNull()
            expect(view.result.current.status).toBe('Could not verify deadlines.')

            await act(async () => vi.advanceTimersByTimeAsync(600_000))
            expect(staleReadTimes).toHaveLength(8)

            allowFresh = true
            await act(async () => {
                window.dispatchEvent(new Event('focus'))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(view.result.current.data?.adds?.count).toBe('8 of 8')
            expect(view.result.current.status).toBeNull()
            expect(view.result.current.failed).toBe(false)

            // Reconnect during a long stale gap must wake immediately instead of waiting out the timer.
            allowFresh = false
            state.league = { ...state.league, weekly_add_limit: 9 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.status).toBe('Updating…')
            const readsBeforeOffline = staleReadTimes.length
            act(() => { boundary.online = false; window.dispatchEvent(new Event('offline')) })
            await act(async () => vi.advanceTimersByTimeAsync(10_000))
            expect(staleReadTimes).toHaveLength(readsBeforeOffline)
            allowFresh = true
            await act(async () => {
                boundary.online = true
                window.dispatchEvent(new Event('online'))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(staleReadTimes).toHaveLength(readsBeforeOffline + 1)
            expect(view.result.current.data?.adds?.count).toBe('8 of 8')
            expect(view.result.current.status).toBeNull()
        } finally { view.unmount() }
    })

    // Expired cutoffs must withdraw retained deadlines even while a post-save read is still in flight.
    it('withdraws retained deadlines at their server cutoff while a post-save read is still in flight', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-08T04:59:59Z'))
        const inFlight = held<ReturnType<typeof snapshot>>()
        const postCutoff = snapshot(0, 'season', { limit: 6 })
        postCutoff.transactionState.addLimitResetsAt = '2027-02-15T05:00:00Z'
        boundary.read
            .mockResolvedValueOnce(snapshot(5, 'season', { limit: 5 }))
            .mockReturnValueOnce(inFlight.promise)
            .mockResolvedValueOnce(postCutoff)
        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('0 of 5')

            state.league = { ...state.league, weekly_add_limit: 6 }
            view.rerender()
            expect(view.result.current.data?.adds?.count).toBe('0 of 5')
            expect(view.result.current.status).toBe('Updating…')

            await act(async () => vi.advanceTimersByTimeAsync(1_000))
            expect(view.result.current.data).toBeUndefined()
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => {
                inFlight.resolve(snapshot(5, 'season', { limit: 5 }))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(boundary.read).toHaveBeenCalledTimes(3)
            expect(view.result.current.data?.adds?.count).toBe('6 of 6')
            expect(view.result.current.status).toBeNull()
        } finally { view.unmount() }
    })

    // Reverting a league setting back to its earlier value while the first check is in flight must stay Updating until a post-revert read completes.
    it('never shows a reverted rule value as current before a post-revert check completes', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
        state.league = { ...state.league, weekly_add_limit: 7 }
        const preRevert = held<ReturnType<typeof snapshot>>()
        const postRevert = held<ReturnType<typeof snapshot>>()
        boundary.read
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 7 }))
            .mockReturnValueOnce(preRevert.promise)
            .mockReturnValueOnce(postRevert.promise)
        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')
            expect(view.result.current.status).toBeNull()

            state.league = { ...state.league, weekly_add_limit: 8 }
            view.rerender()
            expect(view.result.current.status).toBe('Updating…')
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(boundary.read).toHaveBeenCalledTimes(2)

            state.league = { ...state.league, weekly_add_limit: 7 }
            view.rerender()
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')
            expect(view.result.current.failed).toBe(false)

            await act(async () => {
                preRevert.resolve(snapshot(0, 'season', { limit: 8 }))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(boundary.read).toHaveBeenCalledTimes(3)
            expect(view.result.current.status).toBe('Updating…')

            await act(async () => {
                postRevert.resolve(snapshot(0, 'season', { limit: 7 }))
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(view.result.current.data?.adds?.count).toBe('7 of 7')
            expect(view.result.current.status).toBeNull()
            expect(view.result.current.failed).toBe(false)
        } finally { view.unmount() }
    })

    // Replacing the league object with identical deadline rules must not restart the effect or reset stale backoff.
    it('ignores shallow league object replacements without extra reads or resetting stale backoff', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
        state.league = { ...state.league, weekly_add_limit: 7 }
        boundary.read
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 7 }))
            .mockResolvedValue(snapshot(0, 'season', { limit: 8, stale: true }))
        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            state.league = { ...state.league, weekly_add_limit: 8 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(14_000))
            expect(boundary.read).toHaveBeenCalledTimes(5)

            state.league = { ...state.league }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(15_999))
            expect(boundary.read).toHaveBeenCalledTimes(5)
            await act(async () => vi.advanceTimersByTimeAsync(1))
            expect(boundary.read).toHaveBeenCalledTimes(6)
        } finally { view.unmount() }
    })

    // Expired cutoffs and real errors during stale waiting must still withdraw old deadlines and stop background timers.
    it('withdraws expired or failed deadlines during stale waiting and cancels timers on unmount', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
        vi.setSystemTime(new Date('2027-02-08T04:59:59Z'))
        boundary.read
            .mockResolvedValueOnce(snapshot(5, 'season', { limit: 5 }))
            .mockResolvedValueOnce(snapshot(5, 'season', { limit: 6, stale: true }))
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 6, stale: true }))
            .mockRejectedValueOnce(new Error('Service unavailable'))
            .mockResolvedValueOnce(snapshot(0, 'season', { limit: 6, stale: true }))
        const view = renderHook(() => useMyDeadlines(settings()))
        try {
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('0 of 5')

            state.league = { ...state.league, weekly_add_limit: 6 }
            view.rerender()
            await act(async () => vi.advanceTimersByTimeAsync(0))
            expect(view.result.current.data?.adds?.count).toBe('0 of 5')
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(1_000))
            expect(view.result.current.data).toBeUndefined()
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.failed).toBe(false)

            await act(async () => vi.advanceTimersByTimeAsync(4_000))
            expect(view.result.current.failed).toBe(true)
            expect(view.result.current.data).toBeNull()
            expect(view.result.current.status).toBe('Could not verify deadlines.')
            const readsAtFailure = boundary.read.mock.calls.length

            await act(async () => vi.advanceTimersByTimeAsync(10_000))
            expect(boundary.read).toHaveBeenCalledTimes(readsAtFailure)

            await act(async () => {
                view.result.current.retry()
                await vi.advanceTimersByTimeAsync(0)
            })
            expect(view.result.current.failed).toBe(false)
            expect(view.result.current.status).toBe('Updating…')
            expect(view.result.current.data).toBeUndefined()
        } finally { view.unmount() }

        const readsAtUnmount = boundary.read.mock.calls.length
        await act(async () => vi.advanceTimersByTimeAsync(10_000))
        expect(boundary.read).toHaveBeenCalledTimes(readsAtUnmount)
    })
})

// An ordinary focus recheck must not clear verified facts before a replacement or failure arrives.
it('keeps this week’s adds on focus and withdraws them if the recheck fails', async () => {
    const reply = held<ReturnType<typeof snapshot>>()
    boundary.read.mockResolvedValueOnce(snapshot()).mockReturnValueOnce(reply.promise)
    const view = renderHook(() => useMyDeadlines(settings()))
    try {
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('2 of 5'))
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2))
        expect(view.result.current.data?.adds?.count).toBe('2 of 5')
        expect(view.result.current.status).toBeNull()
        await act(async () => reply.reject(new Error('Roster unavailable')))
        expect(view.result.current.data).toBeNull()
        expect(view.result.current.failed).toBe(true)
    } finally { view.unmount() }
})

// Returning to League Settings with clean saved data keeps verified deadlines on frame one while still rechecking.
it('hydrates verified deadlines on remount, marks dirty copies updating, clears post-offline copies, and resolves setup leagues synchronously', async () => {
    state.league = { ...state.league, status: 'setup' }
    const setupView = renderHook(() => useMyDeadlines(settings()))
    expect(setupView.result.current.status).toBeNull()
    expect(setupView.result.current.data?.trades.title).toBe('Trades open after the startup draft')
    expect(boundary.read).not.toHaveBeenCalled()
    setupView.unmount()

    state.league = { ...state.league, status: 'active' }
    const recheck = held<ReturnType<typeof snapshot>>()
    const dirtyCheck = held<ReturnType<typeof snapshot>>()
    const reconnect = held<ReturnType<typeof snapshot>>()
    boundary.read.mockResolvedValueOnce(snapshot(3)).mockReturnValueOnce(recheck.promise)
        .mockReturnValueOnce(dirtyCheck.promise).mockReturnValueOnce(reconnect.promise)
    const first = renderHook(() => useMyDeadlines(settings()))
    await waitFor(() => expect(first.result.current.data?.adds?.count).toBe('2 of 5'))
    first.unmount()

    const returned = renderHook(() => useMyDeadlines(settings()))
    expect(returned.result.current.status).toBeNull()
    expect(returned.result.current.data?.adds?.count).toBe('2 of 5')
    await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2))
    await act(async () => recheck.resolve(snapshot(4)))
    expect(returned.result.current.data?.adds?.count).toBe('1 of 5')
    returned.unmount()

    invalidateScreenViews('league')
    const afterInvalidation = renderHook(() => useMyDeadlines(settings()))
    try {
        expect(afterInvalidation.result.current.status).toBe('Updating…')
        expect(afterInvalidation.result.current.data?.adds?.count).toBe('1 of 5')
        await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(3))
        await act(async () => dirtyCheck.resolve(snapshot(4)))
        expect(afterInvalidation.result.current.status).toBeNull()
        expect(afterInvalidation.result.current.data?.adds?.count).toBe('1 of 5')

        act(() => { boundary.online = false; window.dispatchEvent(new Event('offline')) })
        expect(afterInvalidation.result.current.status).toMatch(/Offline/)
        expect(afterInvalidation.result.current.data).toBeUndefined()
        act(() => { boundary.online = true; window.dispatchEvent(new Event('online')) })
        expect(afterInvalidation.result.current.status).toBe('Checking…')
        expect(afterInvalidation.result.current.data).toBeUndefined()
        await act(async () => reconnect.resolve(snapshot(5)))
        expect(afterInvalidation.result.current.data?.adds?.count).toBe('0 of 5')
    } finally { afterInvalidation.unmount() }
})
