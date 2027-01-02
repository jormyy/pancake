// @vitest-environment happy-dom
import { boundary } from '../helpers/screen-view-boundary'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'
import { useRookieDraftRoomController } from '@/hooks/useRookieDraftRoomController'
import { observeServerDate } from '@/lib/server-clock'
import { setLeagueChangesConnected } from '@/lib/league-changes'
import { writePersistentCache } from '@/lib/persistent-cache'

const api = vi.hoisted(() => ({
    join: () => Promise.resolve(false),
    hint: () => {},
}))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: (_topic: string, options: {
        onStatus?: (status: string) => void
        onChange: () => void
        onReconnect: () => Promise<boolean>
    }) => {
        api.hint = options.onChange
        api.join = () => {
            options.onStatus?.('SUBSCRIBED')
            return options.onReconnect()
        }
        return async () => {}
    },
    unsubscribeFromTableChanges: async () => {},
    reportRealtimeCleanup: vi.fn(),
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn() }))
vi.mock('@/lib/roster', () => ({ getRoster: vi.fn(), dropPlayer: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))

const params = { draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 12 }
const mountAuction = () => renderHook(() => useAuctionDraftRoomController(params))
const mountRookie = () => renderHook(() => useRookieDraftRoomController(params))
function snapshot(owner = 'member') {
    const pick = { overallPick: 1, memberId: owner, player: null, timerExpiresAt: new Date(Date.now() + 60_000).toISOString() }
    return {
        context: { leagueId: 'league', memberId: 'member', seasonId: 'season', version: '1' },
        draft: { id: 'draft', leagueId: 'league', leagueSeasonId: 'season', isCurrentSeason: true, status: 'in_progress', isMock: false },
        order: [], budgets: [], nominations: [], activeBids: [], currentNominatorMemberId: owner,
        picks: [pick], nextPick: pick, prospects: [{ id: owner, display_name: 'Rookie' }],
    }
}

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    observeServerDate(new Date().toUTCString(), Date.now(), Date.now())
    setLeagueChangesConnected('league', true)
    boundary.read.mockReset().mockResolvedValue(snapshot())
})
afterEach(() => {
    cleanup()
    setLeagueChangesConnected('league', false)
    vi.useRealTimers()
})

describe.each([
    { room: 'auction', mount: mountAuction, key: 'pancake:auction-room:v1:account:member:draft' },
    { room: 'rookie', mount: mountRookie, key: 'pancake:rookie-room:v1:account:member:league:draft' },
])('$room entry on a connected league', ({ key, mount }) => {
    it('opens with one post-join read and no saved turn while waiting', async () => {
        writePersistentCache(key, { state: snapshot('previous') })
        const { result } = mount()
        expect(result.current.state).toBeNull()
        expect(result.current.loading).toBe(true)
        expect(result.current.actionsReady).toBe(false)
        expect(boundary.read).not.toHaveBeenCalled()
        await act(async () => { await api.join(); await vi.advanceTimersByTimeAsync(500) })
        expect(boundary.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            screen: 'draft-room', leagueId: 'league', memberId: 'member', params: expect.objectContaining({ draftId: 'draft' }),
        }))
        expect(result.current.state?.draft.id).toBe('draft')
        expect(result.current.actionsReady).toBe(true)
    })

    it('cancels the opening fallback on exit, and still loads when the join stalls', async () => {
        const first = mount()
        first.unmount()
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(boundary.read).not.toHaveBeenCalled()
        const { result } = mount()
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(boundary.read).toHaveBeenCalledOnce()
        expect(result.current.state?.draft.id).toBe('draft')
        await act(async () => { await api.join() })
        expect(boundary.read).toHaveBeenCalledTimes(2)
    })

    it('does not inherit a pending screen response across leave and rejoin', async () => {
        const previous = Promise.withResolvers<ReturnType<typeof snapshot>>()
        const old = mount()
        await act(async () => { await api.join() })
        boundary.read.mockClear().mockReturnValueOnce(previous.promise)
        await act(async () => { void api.join() })
        expect(boundary.read).toHaveBeenCalledOnce()
        old.unmount()
        const { result } = mount()
        await act(async () => { void api.join() })
        expect(result.current.state).toBeNull()
        await act(async () => { previous.resolve(snapshot('previous')) })
        expect(boundary.read).toHaveBeenCalledTimes(2)
        expect(result.current.actionsReady).toBe(true)
        const state = result.current.state
        expect(state && ('nextPick' in state ? state.nextPick?.memberId : state.currentNominatorMemberId)).toBe('member')
    })

    it('does not unlock a read overtaken by a change during the join', async () => {
        const older = Promise.withResolvers<ReturnType<typeof snapshot>>()
        const fresh = Promise.withResolvers<ReturnType<typeof snapshot>>()
        boundary.read.mockReturnValueOnce(older.promise).mockReturnValueOnce(fresh.promise)
        const { result } = mount()
        await act(async () => {})
        expect(boundary.read).not.toHaveBeenCalled()
        await act(async () => { void api.join(); api.hint() })
        await act(async () => { older.resolve(snapshot('previous')); await vi.advanceTimersByTimeAsync(500) })
        expect(result.current.state).toBeNull()
        expect(result.current.actionsReady).toBe(false)
        expect(boundary.read).toHaveBeenCalledTimes(2)
        await act(async () => { fresh.resolve(snapshot()) })
        expect(result.current.actionsReady).toBe(true)
    })
})

it('publishes the rookie clock with the first actionable turn, not one render later', async () => {
    const shown: (number | null)[] = []
    renderHook(() => {
        const room = useRookieDraftRoomController(params)
        if (room.actionsReady) shown.push(room.secondsLeft)
    })
    await act(async () => { await api.join() })
    expect(shown[0]).toBeGreaterThan(55)
})
