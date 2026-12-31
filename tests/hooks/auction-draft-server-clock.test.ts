// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DraftState } from '@/lib/draft'

// A phone whose clock runs 75 seconds fast counted every 60-second auction nomination down from 0:00, so its
// Bid button stayed off, and it asked the server to close the nomination long before the deadline. One running
// 45 seconds slow showed 1:40 on a fresh nomination. The deadline is server time.
const runtime = vi.hoisted(() => ({ visibility: 'visible', state: vi.fn(), close: vi.fn(), saved: null as { state: unknown } | null }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: (_scope: unknown, options?: { force?: boolean }) => runtime.state(options) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => runtime.saved, writePersistentCache: vi.fn() }))
vi.mock('@/lib/draft', () => ({
    subscribeToDraft: vi.fn(() => ({})), unsubscribeFromDraft: vi.fn(async () => {}),
    closeExpiredNominations: runtime.close, nominatePlayer: vi.fn(), placeBid: vi.fn(), withdrawNomination: vi.fn(),
}))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))

const page = Object.defineProperty(new EventTarget(), 'visibilityState', { get: () => runtime.visibility })
const room: DraftState = {
    draft: {
        id: 'draft', leagueId: 'league', status: 'in_progress', draftType: 'auction', isMock: false,
        currentNominationOrder: 1, nominationOrderMode: 'user_nominated', budgetPerTeam: 200, scheduledAt: null,
        roomName: null, createdByMemberId: null, pickTimerSeconds: 60, timerExpiryBehavior: 'auction_no_bid',
        rounds: null, startedAt: '2026-06-25T18:59:40.000Z', pauseReason: null, pausedAt: null, pausedRemainingSeconds: null,
    },
    order: [], budgets: [], nominations: [], activeBids: [], currentNominatorMemberId: 'rival',
    openNomination: {
        id: 'nomination', status: 'open', nominatingMemberId: 'rival', currentBidAmount: 4, currentBidderId: 'rival',
        countdownExpiresAt: '2026-06-25T19:00:55.000Z', winningMemberId: null, finalPrice: null,
        nominatedAt: '2026-06-25T18:59:50.000Z', nominationOrder: 1, player: null,
    },
}

let clock: typeof import('@/lib/server-clock')
let controller: typeof import('@/hooks/useAuctionDraftRoomController').useAuctionDraftRoomController
let auction: ReturnType<typeof controller>
let screen: RenderResult | undefined
let drawn: number[] = []
const Probe = () => {
    auction = controller({ draftId: 'draft', memberId: 'member' })
    if (auction.state?.openNomination) drawn.push(auction.timeLeft)
    return null
}
// The view response that carried the room arrived 100 ms after its request, stamped 19:00:00 by the server, so
// the server's clock read 19:00:00.0 to 19:00:02.1 at receipt: the 19:00:55 deadline was 52.9 to 55 seconds away,
// and the room shows whole seconds left, rounded down.
const serverAnswers = () => clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', Date.now() - 100, Date.now())
const expectServerTimeLeft = () => {
    expect(auction.timeLeft).toBeGreaterThanOrEqual(52)
    expect(auction.timeLeft).toBeLessThanOrEqual(55)
    return auction.timeLeft
}

beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubGlobal('document', page)
    runtime.visibility = 'visible'
    runtime.saved = null
    drawn = []
    runtime.state.mockReset().mockResolvedValue(room)
    runtime.close.mockReset().mockResolvedValue({ closed: 1 })
    clock = await import('@/lib/server-clock')
    controller = (await import('@/hooks/useAuctionDraftRoomController')).useAuctionDraftRoomController
    ;(await import('@/lib/session-cache-registry')).setSessionOwner('manager')
})
afterEach(async () => {
    await act(async () => screen?.unmount())
    screen = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it('lets a manager whose phone runs 75 seconds fast bid until the server deadline', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    serverAnswers()
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    const left = expectServerTimeLeft()
    expect(drawn.filter(shown => shown < 52 || shown > 55)).toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync((left - 2) * 1_000) })
    expect(auction.timeLeft).toBe(2)
})

it('asks the server to close the nomination only once its deadline has passed', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    serverAnswers()
    runtime.state.mockResolvedValueOnce(room).mockResolvedValue({ ...room, openNomination: null })
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    // The earliest the server can reach its deadline is 52.9 seconds after the response; the latest is 55.
    await act(async () => { await vi.advanceTimersByTimeAsync(52_000) })
    expect(runtime.close).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
    expect(auction.timeLeft).toBe(0)
    expect(runtime.close).toHaveBeenCalledOnce()
    expect(runtime.close).toHaveBeenCalledWith('draft')
    expect(runtime.state).toHaveBeenLastCalledWith({ force: true })
    expect(auction.state?.openNomination).toBeNull()
})

it('shows a phone running 45 seconds slow the time the server has left', async () => {
    vi.setSystemTime(new Date('2026-06-25T18:59:15.000Z'))
    serverAnswers()
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expectServerTimeLeft()
})

it('moves a room painted from its saved copy to the server time once the server answers', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    runtime.saved = { state: room }
    let answer!: (value: DraftState) => void
    runtime.state.mockReturnValue(new Promise<DraftState>(resolve => { answer = resolve }))
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expect(auction.timeLeft).toBe(0)
    await act(async () => {
        serverAnswers()
        answer(structuredClone(room))
    })
    const left = expectServerTimeLeft()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(auction.timeLeft).toBe(left - 1)
    expect(runtime.close).not.toHaveBeenCalled()
})

it('keeps the server time when the phone clock is set right during a nomination', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    serverAnswers()
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expectServerTimeLeft()
    // Ten seconds on, the phone's clock jumps back the 75 seconds it ran fast, and the next response, a player
    // search, comes back 100 ms after its request stamped 19:00:10, when at most 45 seconds were left. A second
    // later the server's clock reads 19:00:11.0 to 19:00:13.1, so 41.9 to 44 seconds are left.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    vi.setSystemTime(Date.now() - 75_000)
    drawn = []
    await act(async () => { clock.observeServerDate('Thu, 25 Jun 2026 19:00:10 GMT', Date.now() - 100, Date.now()) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(auction.timeLeft).toBeGreaterThanOrEqual(41)
    expect(auction.timeLeft).toBeLessThanOrEqual(44)
    expect(drawn.filter(shown => shown < 41 || shown > 45)).toEqual([])
})

it('reads a reopened room from the server before counting it down', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    // The screen cache answers a reopened room from its saved copy unless forced, and only a server response
    // carries a Date header.
    runtime.state.mockImplementation(async (options?: { force?: boolean }) => {
        if (options?.force) serverAnswers()
        return structuredClone(room)
    })
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expectServerTimeLeft()
    expect(runtime.close).not.toHaveBeenCalled()
})
