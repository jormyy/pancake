// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RookieDraftState } from '@/lib/rookieDraft'

// A phone whose clock ran 75 seconds fast showed 0:00 with 55 seconds left on its own rookie pick, so its
// manager could not pick, and one 45 seconds slow showed 1:41 with 0:56 left. The deadline is server time.
const runtime = vi.hoisted(() => ({ visibility: 'visible', state: vi.fn(), expired: vi.fn(), saved: null as { state: unknown } | null }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: (_scope: unknown, options?: { checkVersion?: boolean; force?: boolean }) => options?.checkVersion === false ? Promise.resolve({ prospects: [] }) : runtime.state(options) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: (key: string) => key.endsWith(':prospects') ? null : runtime.saved, writePersistentCache: vi.fn() }))
vi.mock('@/lib/rookieDraft', () => ({
    subscribeToRookieDraft: vi.fn(() => ({})), unsubscribeFromRookieDraft: vi.fn(async () => {}),
    activateRookieDraftLeague: vi.fn(), commissionerSnakePick: vi.fn(), makeSnakePick: vi.fn(), makeRookieSelection: vi.fn(),
    processExpiredSnakePick: runtime.expired,
}))
vi.mock('@/lib/roster', () => ({ dropPlayer: vi.fn(), getRoster: vi.fn(async () => []) }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))

const page = Object.defineProperty(new EventTarget(), 'visibilityState', { get: () => runtime.visibility })
const room: RookieDraftState = {
    draft: {
        id: 'draft', leagueId: 'league', leagueSeasonId: 'season', isCurrentSeason: true,
        status: 'in_progress', isMock: false, pickTimerSeconds: 60, timerExpiryBehavior: 'auto_pick', rounds: 3,
        startedAt: '2026-06-25T18:59:55.000Z', completedAt: null, pauseReason: null, pausedAt: null, pausedRemainingSeconds: null,
    },
    prospects: [], picks: [], orders: [], nextPick: {
        overallPick: 1, round: 1, pickInRound: 1, memberId: 'member', teamName: 'Lakeside Lanterns',
        pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: '2026-06-25T19:00:55.000Z', player: null,
    },
}

let clock: typeof import('@/lib/server-clock')
let controller: typeof import('@/hooks/useRookieDraftRoomController').useRookieDraftRoomController
let rookie: ReturnType<typeof controller>
let screen: RenderResult | undefined
const Probe = () => {
    rookie = controller({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 20 })
    return null
}
// The view response that carried the room arrived 100 ms after its request, stamped 19:00:00 by the server, so
// the server's clock read 19:00:00.0 to 19:00:02.1 at receipt and the 19:00:55 deadline was 53 to 55 seconds away.
const serverAnswers = () => clock.observeServerDate('Thu, 25 Jun 2026 19:00:00 GMT', Date.now() - 100, Date.now())
const expectServerTimeLeft = () => {
    expect(rookie.secondsLeft).toBeGreaterThanOrEqual(53)
    expect(rookie.secondsLeft).toBeLessThanOrEqual(55)
    return Number(rookie.secondsLeft)
}

beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubGlobal('document', page)
    runtime.visibility = 'visible'
    runtime.saved = null
    runtime.state.mockReset().mockResolvedValue(room)
    runtime.expired.mockReset().mockResolvedValue({ processed: true })
    clock = await import('@/lib/server-clock')
    controller = (await import('@/hooks/useRookieDraftRoomController')).useRookieDraftRoomController
    ;(await import('@/lib/session-cache-registry')).setSessionOwner('manager')
})
afterEach(async () => {
    await act(async () => screen?.unmount())
    screen = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

it('lets a manager whose phone runs 75 seconds fast pick until the server deadline', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    serverAnswers()
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    const left = expectServerTimeLeft()
    await act(async () => { await vi.advanceTimersByTimeAsync((left - 2) * 1_000) })
    expect(rookie.secondsLeft).toBe(2)
    expect(runtime.expired).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(rookie.secondsLeft).toBe(0)
    expect(runtime.expired).toHaveBeenCalledOnce()
})

it('shows a phone running 45 seconds slow the time the server has left', async () => {
    vi.setSystemTime(new Date('2026-06-25T18:59:15.000Z'))
    serverAnswers()
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expectServerTimeLeft()
})

it('restarts a clock the phone ran out early once the server answers', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    runtime.expired.mockResolvedValue({ processed: false })
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    expect(rookie.secondsLeft).toBe(0)
    await act(async () => { serverAnswers() })
    const left = expectServerTimeLeft()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(rookie.secondsLeft).toBe(left - 1)
})

it('reads a reopened room from the server before counting it down', async () => {
    vi.setSystemTime(new Date('2026-06-25T19:01:15.000Z'))
    // A reopened room paints from the copy the phone saved, and the screen cache answers from its own saved copy
    // unless forced; only a server response carries a Date header.
    runtime.saved = { state: room }
    runtime.state.mockImplementation(async (options?: { force?: boolean }) => {
        if (options?.force) serverAnswers()
        return structuredClone(room)
    })
    await act(async () => { screen = renderDetached(React.createElement(Probe)) })
    const left = expectServerTimeLeft()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(rookie.secondsLeft).toBe(left - 5)
    expect(runtime.expired).not.toHaveBeenCalled()
})
