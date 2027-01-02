// @vitest-environment happy-dom
// A missed rookie pick clock acts within seconds of zero under every expiry rule, even when the manager on the clock
// has no room open. Left to the minute job, a walkthrough of a 12-team draft saw it act 45 to 120 seconds late.
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { useRookieDraftRoomController } from '@/hooks/useRookieDraftRoomController'
import type { RookieTimerExpiryBehavior } from '@/lib/draft'
import type { RookieDraftState } from '@/lib/rookieDraft'

const server = vi.hoisted(() => ({ board: null as RookieDraftState | null, expire: vi.fn(), reportedAt: [] as number[], unreadable: false }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/lib/cache/screen-cache', () => ({
    readScreenView: async (_scope: unknown, options: { checkVersion: boolean }) => {
        if (server.unreadable) throw new Error('Unreadable board')
        return options.checkVersion === false ? { prospects: [] } : structuredClone(server.board)
    },
}))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/rookieDraft', () => ({
    getRookieDraftState: vi.fn(), getRookiePlayers: vi.fn(async () => []), getRookieDraftPollRevision: vi.fn(async () => 'stable'),
    subscribeToRookieDraft: vi.fn(() => ({})), unsubscribeFromRookieDraft: vi.fn(async () => {}),
    makeSnakePick: vi.fn(), commissionerSnakePick: vi.fn(), processExpiredSnakePick: server.expire,
    activateRookieDraftLeague: vi.fn(async () => true),
}))
vi.mock('@/lib/roster', () => ({ getRoster: async () => [], dropPlayer: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))

const ON_THE_CLOCK = 'desert-runners'
const WATCHING = 'harbor-city-foxes'
const ZERO_IN_MS = 2_000
let deadline = 0
let room: ReturnType<typeof useRookieDraftRoomController>
let renderer: RenderResult | null = null

// Round 1 of a one-minute draft: Desert Runners are on the clock with two seconds left, Harbor City Foxes pick next.
const board = (rule: RookieTimerExpiryBehavior): RookieDraftState => {
    const picks = [[ON_THE_CLOCK, 'Desert Runners'], [WATCHING, 'Harbor City Foxes']].map(([memberId, teamName], index) => ({
        overallPick: index + 1, round: 1, pickInRound: index + 1, memberId, teamName,
        pickedAt: null, skippedAt: null, skipReason: null, player: null,
        timerExpiresAt: index === 0 ? new Date(deadline).toISOString() : null,
    }))
    return {
        draft: {
            id: 'draft', leagueId: 'league', leagueSeasonId: 'season', isCurrentSeason: true, status: 'in_progress', isMock: false,
            pickTimerSeconds: 60, timerExpiryBehavior: rule, rounds: 1, startedAt: '2026-10-13T11:58:00Z', completedAt: null,
            pauseReason: null, pausedAt: null, pausedRemainingSeconds: null,
        },
        prospects: [], picks, orders: [], nextPick: picks[0],
    }
}
// What the database does with the first report after the deadline, so the room reloads the settled board.
const settle = (rule: RookieTimerExpiryBehavior) => {
    const state = server.board!, now = new Date().toISOString()
    state.picks[0].timerExpiresAt = null
    if (rule === 'pause_draft' || rule === 'commissioner_pick') {
        state.draft.status = 'paused'
        state.draft.pausedAt = now
        state.draft.pauseReason = rule === 'pause_draft' ? 'timer_expired_pause' : 'timer_expired_commissioner_pick'
        return { processed: true, picked: false }
    }
    if (rule === 'skip_pick') Object.assign(state.picks[0], { skippedAt: now, skipReason: 'timer_expired' })
    else Object.assign(state.picks[0], { pickedAt: now, player: { id: 'adeyemi', displayName: 'Darius Adeyemi', nbaTeam: 'ATL', position: 'PG', nbaId: null } })
    state.picks[1].timerExpiresAt = new Date(Date.now() + 60_000).toISOString()
    state.nextPick = state.picks[1]
    return { processed: true, picked: rule === 'auto_pick' }
}
const Probe = ({ memberId }: { memberId: string }) => {
    room = useRookieDraftRoomController({ draftId: 'draft', memberId, leagueId: 'league', rosterSize: 20 })
    return null
}
const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) await act(async () => { await vi.advanceTimersByTimeAsync(100) })
}
const openRoom = async (rule: RookieTimerExpiryBehavior, memberId: string) => {
    server.board = board(rule)
    server.expire.mockImplementation(async () => { server.reportedAt.push(Date.now()); return settle(rule) })
    await act(async () => { renderer = renderDetached(React.createElement(Probe, { memberId })) })
}

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-13T12:00:00Z'))
    deadline = Date.now() + ZERO_IN_MS
    setSessionOwner('rookie-clock-test')
    const page = Object.defineProperty(new EventTarget(), 'visibilityState', { configurable: true, get: () => 'visible' })
    vi.stubGlobal('document', page)
    server.expire.mockReset()
    server.reportedAt = []
    server.unreadable = false
})
afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = null
    vi.useRealTimers(); vi.unstubAllGlobals()
})

it.each(['auto_pick', 'skip_pick', 'pause_draft', 'commissioner_pick'] as const)(
    'another manager\'s open room settles a missed %s clock within three seconds of zero', async (rule) => {
        await openRoom(rule, WATCHING)
        await advance(ZERO_IN_MS + 3_000)
        expect(server.expire).toHaveBeenCalledExactlyOnceWith('draft', WATCHING)
        expect(server.reportedAt[0] - deadline).toBeGreaterThanOrEqual(0)
        expect(server.reportedAt[0] - deadline).toBeLessThanOrEqual(3_000)
    })

it.each(['skip_pick', 'pause_draft', 'commissioner_pick'] as const)(
    'the on-clock manager\'s own room reports a missed %s clock within a second of zero', async (rule) => {
        await openRoom(rule, ON_THE_CLOCK)
        await advance(ZERO_IN_MS + 1_000)
        expect(server.expire).toHaveBeenCalledExactlyOnceWith('draft', ON_THE_CLOCK)
        expect(server.reportedAt[0] - deadline).toBeGreaterThanOrEqual(0)
        expect(server.reportedAt[0] - deadline).toBeLessThanOrEqual(1_000)
    })

it('shows no error to a manager whose room reported another team\'s clock and failed', async () => {
    await openRoom('auto_pick', WATCHING)
    server.expire.mockRejectedValue(new Error('Draft-pick asset is no longer owned by the manager on the clock'))
    await advance(ZERO_IN_MS + 3_000)
    expect(server.expire).toHaveBeenCalledWith('draft', WATCHING)
    expect(room.pickError).toBeNull()
})

it('stops reporting a clock that never settles until the room is reopened or returned to', async () => {
    await openRoom('auto_pick', WATCHING)
    server.expire.mockResolvedValue({ processed: false })
    await advance(ZERO_IN_MS + 300_000)
    expect(server.expire).toHaveBeenCalledTimes(8)
})

it('does not poll a clock at zero while the room cannot act on it', async () => {
    await openRoom('auto_pick', WATCHING)
    await advance(ZERO_IN_MS - 1_000)
    // Returning to a board that cannot be read leaves actions closed.
    server.unreadable = true
    for (const state of ['hidden', 'visible']) await act(async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
        document.dispatchEvent(new Event('visibilitychange'))
    })
    await advance(30_000)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await advance(30_000)
    expect(timers.mock.calls.filter(([, delay]) => delay === 500)).toEqual([])
    expect(server.expire).not.toHaveBeenCalled()
})
