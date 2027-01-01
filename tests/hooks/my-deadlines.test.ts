// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { memberTransactionState } from '../helpers/fixtures'
import { useMyDeadlines } from '@/hooks/use-my-deadlines'
import { invalidateScreenViews } from '@/lib/cache/screen-cache'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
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
function snapshot(used = 3, season = 'season') {
    return {
        context: { ...settings(season).context, league: state.league, member: { user_id: state.user }, season: { id: season, is_current: true } },
        waiverPriority: 3, claims: [], transactionState: memberTransactionState({ weeklyAddLimit: 5, weeklyAddCount: used, waiverMode: 'rolling',
            leagueSeasonId: season, addLimitResetsAt: '2027-02-08T05:00:00Z' }),
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-02-04T18:00:00Z'))
    state.member = 'member'
    state.user = 'account'
    state.validated = true
    state.league = { ...state.league, status: 'active' }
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

    it('discards stale, wrong-season and offline values, retries, and refreshes on reconnect and claim changes', async () => {
        const stale = snapshot()
        stale.context.stale = true
        boundary.read.mockResolvedValueOnce(stale).mockResolvedValueOnce(snapshot(2, 'past')).mockResolvedValueOnce(snapshot())
            .mockResolvedValueOnce(snapshot(4)).mockResolvedValueOnce(snapshot(5))
        const view = renderHook(() => useMyDeadlines(settings()))
        await waitFor(() => expect(view.result.current.failed).toBe(true))
        expect(view.result.current.data).toBeNull()
        await act(async () => view.result.current.retry())
        await waitFor(() => expect(view.result.current.failed).toBe(true))
        expect(view.result.current.data).toBeNull()
        await act(async () => view.result.current.retry())
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('2 of 5'))
        act(() => { boundary.online = false; window.dispatchEvent(new Event('offline')) })
        expect(view.result.current.status).toMatch(/Offline/)
        expect(view.result.current.data).toBeUndefined()
        act(() => { boundary.online = true; window.dispatchEvent(new Event('online')) })
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('1 of 5'))
        act(() => notifyMemberClaimsChanged(state.member))
        await waitFor(() => expect(view.result.current.data?.adds?.count).toBe('0 of 5'))
        view.unmount()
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
it('hydrates verified deadlines on remount, skips dirty or post-offline copies, and resolves setup leagues synchronously', async () => {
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
        expect(afterInvalidation.result.current.status).toBe('Checking…')
        expect(afterInvalidation.result.current.data).toBeUndefined()
        await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(3))
        await act(async () => dirtyCheck.resolve(snapshot(4)))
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
