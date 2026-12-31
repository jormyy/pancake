// @vitest-environment happy-dom
import React from 'react'
import { setSessionOwner } from '@/lib/session-cache-registry'
import * as serverClock from '@/lib/server-clock'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'
import { AuctionLivePanel } from '@/components/league/draft-room/AuctionLivePanel'
import type { DraftState } from '@/lib/draft'
const screenCache = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: (key: string) => screenCache.get(key), writePersistentCache: (key: string, value: unknown) => screenCache.set(key, value) }))
beforeEach(() => screenCache.clear())

const mocks = vi.hoisted(() => ({
    getDraftState: vi.fn(),
    placeBid: vi.fn(),
    closeExpiredNominations: vi.fn(),
    visibility: 'visible',
    change: vi.fn<() => void>(),
    catchup: vi.fn<(topic?: 'draft' | 'catchup') => void>(),
    reconnectCallback: null as null | (() => Promise<boolean>),
    statusCallback: null as ((status: 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR') => void) | null,
    unsubscribeFromDraft: vi.fn(async () => undefined),
}))

vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: (scope: { params: { draftId: string } }, options?: { force: boolean }) => mocks.getDraftState(scope.params.draftId, options) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: (_league: string, receive: (change: unknown) => void) => {
    mocks.catchup.mockImplementation((topic = 'catchup') => receive({ changes: [{ topic, scope: topic === 'draft' ? { topics: ['draft'], tables: ['nominations'] } : {} }] }))
    return () => mocks.catchup.mockReset()
} }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))

vi.mock('@/lib/draft', () => ({
    closeExpiredNominations: mocks.closeExpiredNominations,
    nominatePlayer: vi.fn(),
    placeBid: mocks.placeBid,
    searchPlayers: vi.fn(async () => []),
    subscribeToDraft: vi.fn((
        _draftId: string,
        _leagueId: string | null,
        _onChange: () => void,
        onStatus: typeof mocks.statusCallback,
        onReconnect: () => Promise<boolean>,
    ) => {
        mocks.change.mockImplementation(_onChange)
        mocks.reconnectCallback = onReconnect
        mocks.statusCallback = onStatus
        return { topic: 'draft' }
    }),
    unsubscribeFromDraft: mocks.unsubscribeFromDraft,
    withdrawNomination: vi.fn(),
}))
vi.mock('@/lib/alert', () => ({ getErrorMessage: String, showAlert: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))

setSessionOwner('draft-test-user')


function state(draftId: string): DraftState {
    return {
        draft: {
            id: draftId,
            leagueId: `league-${draftId}`,
            status: 'paused',
            draftType: 'auction',
            isMock: false,
            currentNominationOrder: 0,
            nominationOrderMode: 'user_nominated',
            budgetPerTeam: 200,
            scheduledAt: null,
            roomName: null,
            createdByMemberId: null,
            pickTimerSeconds: 30,
            timerExpiryBehavior: 'auction_no_bid',
            rounds: null,
            startedAt: null,
            pauseReason: 'member_absent',
            pausedAt: null,
            pausedRemainingSeconds: 10,
        },
        order: [{ position: 1, memberId: 'member', teamName: 'Team' }],
        budgets: [],
        nominations: [],
        activeBids: [],
        openNomination: null,
        currentNominatorMemberId: 'member',
    }
}

function liveState(draftId: string): DraftState {
    const base = state(draftId)
    const openNomination = {
        id: `nomination-${draftId}`,
        status: 'open' as const,
        nominatingMemberId: 'member',
        currentBidAmount: 1,
        currentBidderId: null,
        countdownExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        winningMemberId: null,
        finalPrice: null,
        nominatedAt: new Date().toISOString(),
        nominationOrder: 1,
        player: { displayName: 'Player', nbaTeam: 'LAL', position: 'PG', nbaId: null, age: 22 },
    }
    return { ...base, openNomination, nominations: [openNomination], draft: { ...base.draft, status: 'in_progress' } }
}

afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    mocks.statusCallback = null
    mocks.visibility = 'visible'
    vi.unstubAllGlobals()
})

describe('auction draft resource identity', () => {
    it('shows the cached minimum on every initial render and retains a higher typed bid on refresh', async () => {
        const cached = liveState('draft-a')
        cached.openNomination!.currentBidAmount = 20
        screenCache.set('pancake:auction-room:v1:draft-test-user:member:draft-a', { state: cached })
        let resolve!: (value: DraftState) => void
        mocks.getDraftState.mockReturnValue(new Promise<DraftState>(done => { resolve = done }))
        const values: string[] = []
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = () => {
            latest = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' })
            values.push(latest.bidText)
            return null
        }
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
            expect(new Set(values)).toEqual(new Set(['21']))
            await act(async () => { latest.setBidText('30') })
            await act(async () => { resolve(cached) })
            expect(latest.bidText).toBe('30')
        } finally { await act(async () => renderer?.unmount()) }
    })

    it('batches both notifications from each auction bid and unlocks only the verified minimum', async () => {
        vi.useFakeTimers()
        let amount = 1
        mocks.getDraftState.mockImplementation(async () => {
            const state = liveState('draft-a')
            state.openNomination!.currentBidAmount = amount
            return state
        })
        let room!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = () => { room = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' }); return null }
        const screen = renderDetached(React.createElement(Probe))
        try {
            await act(async () => { mocks.statusCallback?.('SUBSCRIBED'); await mocks.reconnectCallback?.() })
            expect(room.realtimeConnected).toBe(true)
            mocks.getDraftState.mockClear()
            // Intervals from the saved-room browser run: each bid advances both the nomination and its league version.
            const duringBurst: boolean[] = []
            for (const delay of [0, 17, 24, 21, 25, 19, 21, 15, 20, 18, 20, 16, 17, 16, 19, 23, 15, 16, 18, 20, 16, 20, 17, 21]) {
                await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
                amount++
                await act(async () => { mocks.change(); mocks.catchup('draft') })
                duringBurst.push(room.actionsReady)
            }
            await act(async () => { await vi.advanceTimersByTimeAsync(250) })
            expect(mocks.getDraftState).toHaveBeenCalledTimes(2)
            expect(duringBurst).not.toContain(true)
            expect(room.realtimeConnected && room.bidText).toBe('26')
        } finally { await act(async () => screen.unmount()) }
    })

    it.each(['before join', 'during catch-up', 'during league catch-up', 'after join', 'after resuming', 'leaving the room'])('handles a missed 25-dollar bid %s', async phase => {
        vi.useFakeTimers()
        const clock = vi.spyOn(serverClock, 'serverClockKnown').mockReturnValue(true)
        const held = Promise.withResolvers<DraftState>()
        const live = liveState('draft-a')
        live.openNomination!.currentBidAmount = 25
        if (phase !== 'before join') mocks.getDraftState.mockResolvedValueOnce(liveState('draft-a'))
        if (phase === 'after join') mocks.getDraftState.mockResolvedValueOnce(liveState('draft-a'))
        // The screen cache shares a pending room response even with forced reads.
        mocks.getDraftState.mockReturnValue(held.promise)
        const visibility = vi.spyOn(document, 'visibilityState', 'get')
        const left = phase === 'leaving the room'
        const unlocked: string[] = []
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = ({ id }: { id: string }) => {
            latest = useAuctionDraftRoomController({ draftId: id, memberId: 'member' })
            if (latest.realtimeConnected) unlocked.push(latest.bidText)
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { id: 'draft-a' })) })
        try {
            await act(async () => {
                mocks.statusCallback?.('SUBSCRIBED')
                void mocks.reconnectCallback?.()
                if (phase === 'after join') {
                    await vi.advanceTimersByTimeAsync(0)
                    mocks.catchup()
                    mocks.catchup()
                } else if (phase === 'during league catch-up') mocks.catchup()
                else if (phase !== 'before join') mocks.change()
            })
            if (phase === 'after resuming' || left) {
                for (const state of ['hidden', 'visible'] as const) await act(async () => {
                    visibility.mockReturnValue(state)
                    document.dispatchEvent(new Event('visibilitychange'))
                })
            }
            mocks.getDraftState.mockResolvedValue(left ? liveState('draft-b') : live)
            if (left) await act(async () => renderer.rerender(React.createElement(Probe, { id: 'draft-b' })))
            const reads = mocks.getDraftState.mock.calls.length
            await act(async () => { held.resolve(liveState('draft-a')) })
            // A restored manager must be able to bid as soon as the verified price arrives, without a burst timer.
            if (!left) expect(latest.realtimeConnected && latest.bidText).toBe('26')
            await act(async () => { await vi.advanceTimersByTimeAsync(500) })
            expect(unlocked).not.toContain('2')
            expect(mocks.getDraftState).toHaveBeenCalledTimes(reads + (left ? 0 : 1))
            if (!left) expect(mocks.getDraftState).toHaveBeenLastCalledWith('draft-a', { force: true })
            expect(latest.state?.draft.id).toBe(left ? 'draft-b' : 'draft-a')
            expect(latest.bidText).toBe(left ? '2' : '26')
            expect(latest.realtimeConnected).toBe(!left)
        } finally { visibility.mockRestore(); clock.mockRestore(); await act(async () => renderer.unmount()) }
    })

    it('fails closed until subscription and authoritative recovery both finish', async () => {
        mocks.getDraftState.mockResolvedValue(state('draft-a'))
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = () => {
            latest = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)); await Promise.resolve() })
        await act(async () => {
            mocks.statusCallback?.('CHANNEL_ERROR')
        })
        expect(latest.realtimeConnected).toBe(false)
        expect(latest.loadError).toBe('Live draft connection lost. Tap to retry.')
        await act(async () => {
            mocks.statusCallback?.('SUBSCRIBED')
        })
        expect(latest.realtimeConnected).toBe(false)
        await act(async () => { await mocks.reconnectCallback?.() })
        expect(latest.realtimeConnected).toBe(true)
        expect(latest.loadError).toBeNull()
        await act(async () => { renderer.unmount() })
    })

    it('clears the previous draft while the next draft is loading', async () => {
        let resolveNext!: (value: DraftState) => void
        const next = new Promise<DraftState>((resolve) => { resolveNext = resolve })
        mocks.getDraftState.mockResolvedValueOnce(state('draft-a')).mockReturnValue(next)
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const snapshots: { requested: string; visible?: string }[] = []
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useAuctionDraftRoomController({ draftId, memberId: 'member' })
            snapshots.push({ requested: draftId, visible: latest.state?.draft.id })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'draft-a' })); await Promise.resolve() })
        expect(latest.state?.draft.id).toBe('draft-a')
        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'draft-b' })) })
        expect(snapshots.find((snapshot) => snapshot.requested === 'draft-b')).toEqual({
            requested: 'draft-b',
            visible: undefined,
        })
        expect(latest.state).toBeNull()
        await act(async () => { resolveNext(state('draft-b')); await next })
        expect(latest.state?.draft.id).toBe('draft-b')
        await act(async () => { renderer.unmount() })
    })

    it('does not let an old draft mutation re-enter the loader after identity changes', async () => {
        let resolveBid!: () => void
        const bid = new Promise<void>((resolve) => { resolveBid = resolve })
        mocks.placeBid.mockReturnValue(bid)
        mocks.getDraftState.mockImplementation(async (draftId: string) =>
            draftId === 'draft-a' ? liveState(draftId) : state(draftId))
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useAuctionDraftRoomController({ draftId, memberId: 'member' })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'draft-a' })); await Promise.resolve() })
        await act(async () => {
            mocks.statusCallback?.('SUBSCRIBED')
        })
        let pending!: Promise<void>
        await act(async () => { pending = latest.handleBid(); await Promise.resolve() })
        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'draft-b' })); await Promise.resolve() })
        const readsAfterSwitch = mocks.getDraftState.mock.calls.length
        await act(async () => { resolveBid(); await pending })

        expect(mocks.getDraftState).toHaveBeenCalledTimes(readsAfterSwitch)
        expect(latest.state?.draft.id).toBe('draft-b')
        expect(latest.bidding).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('fails closed until the draft subscription is live', async () => {
        mocks.getDraftState.mockResolvedValue(liveState('draft-a'))
        const Probe = () => {
            latest = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' })
            return null
        }
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)); await Promise.resolve() })

        await act(async () => { await latest.handleBid() })
        expect(mocks.placeBid).not.toHaveBeenCalled()
        expect(latest.realtimeConnected).toBe(false)

        await act(async () => {
            mocks.statusCallback?.('SUBSCRIBED')
        })
        expect(latest.realtimeConnected).toBe(true)
        await act(async () => { mocks.statusCallback?.('TIMED_OUT') })
        expect(latest.realtimeConnected).toBe(false)
        expect(latest.loadError).toBe('Live draft connection lost. Tap to retry.')
        await act(async () => { renderer.unmount() })
    })
})

describe('auction settlement requests', () => {
    it('holds a bid through its authoritative refresh and blocks same-render duplicate submissions', async () => {
        let resolveRead!: (value: DraftState) => void
        let hold = false
        mocks.getDraftState.mockImplementation(async () => hold
            ? new Promise<DraftState>(resolve => { resolveRead = resolve })
            : liveState('draft-a'))
        mocks.placeBid.mockResolvedValue(undefined)
        let latest!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = () => { latest = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' }); return null }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { mocks.statusCallback?.('SUBSCRIBED'); latest.setBidText('2') })
        hold = true
        const submit = latest.handleBid
        let first!: Promise<void>
        await act(async () => { first = submit(); void submit() })
        const busyDuringRead = latest.bidding
        const writes = mocks.placeBid.mock.calls.length
        const updated = liveState('draft-a')
        updated.openNomination!.currentBidAmount = 2
        await act(async () => { resolveRead(updated); await first })
        expect(writes).toBe(1)
        expect(busyDuringRead).toBe(true)
        expect(latest.bidding).toBe(false)
        expect(latest.state?.openNomination?.currentBidAmount).toBe(2)
        await act(async () => { renderer.unmount() })
    })

    it('bounds failed expiry retries and stops while the app is hidden', async () => {
        vi.useFakeTimers()
        const live = liveState('draft-a')
        live.openNomination!.countdownExpiresAt = new Date(Date.now() - 1000).toISOString()
        mocks.getDraftState.mockResolvedValue(live)
        mocks.closeExpiredNominations.mockRejectedValue(new Error('offline'))
        const Probe = () => { useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' }); return null }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(1)
        vi.stubGlobal('document', Object.defineProperty(new EventTarget(), 'visibilityState', { get: () => mocks.visibility }))
        mocks.visibility = 'hidden'
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(1)
        mocks.visibility = 'visible'
        await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(5)
        await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(5)
        await act(async () => { renderer.unmount() })
    })

    it.each(['closed', 'late', 'exhausted', 'extended'])('ticks and settles the next deadline in the same room (previous: %s)', async scenario => {
        vi.useFakeTimers()
        const first = liveState('draft-a')
        first.openNomination!.countdownExpiresAt = new Date(Date.now() - 1000).toISOString()
        const between = { ...first, openNomination: null, nominations: [] }
        mocks.getDraftState.mockResolvedValueOnce(first).mockResolvedValue(between)
        const late = Promise.withResolvers<{ closed: number }>()
        mocks.closeExpiredNominations.mockResolvedValue({ closed: 1 })
        if (scenario === 'late') mocks.closeExpiredNominations.mockReturnValueOnce(late.promise)
        if (scenario === 'exhausted' || scenario === 'extended') mocks.closeExpiredNominations.mockResolvedValue({ closed: 0 })
        let room!: ReturnType<typeof useAuctionDraftRoomController>
        const Probe = () => {
            room = useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' })
            return React.createElement(AuctionLivePanel, { controller: room, memberId: 'member', compact: true })
        }
        const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
            await act(async () => { mocks.statusCallback?.('SUBSCRIBED') })
            if (scenario === 'closed') expect(room.state?.openNomination).toBeNull()
            if (scenario === 'exhausted' || scenario === 'extended') await advance(60_000)
            const attempts = scenario === 'exhausted' || scenario === 'extended' ? 5 : 1
            expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(attempts)

            const next = liveState('draft-a')
            if (scenario !== 'extended') next.openNomination!.id = 'second'
            next.openNomination!.countdownExpiresAt = new Date(Date.now() + 4_000).toISOString()
            next.budgets = [{ memberId: 'member', teamName: 'Team', remaining: 200, initialBudget: 200 }]
            mocks.getDraftState.mockResolvedValueOnce(next)
            await act(async () => { await room.refresh() })
            const bid = () => renderer.getByRole('button', { name: 'Bid $2' }) as HTMLButtonElement
            expect(bid().disabled).toBe(false)
            expect(renderer.getByText('0:04')).toBeTruthy()
            const reads = mocks.getDraftState.mock.calls.length
            if (scenario === 'late') await act(async () => { late.resolve({ closed: 1 }) })
            expect(mocks.getDraftState).toHaveBeenCalledTimes(reads)
            await advance(1_000)
            expect(room.timeLeft).toBe(3)
            await advance(3_000)
            expect(renderer.getByText('0:00')).toBeTruthy()
            expect(bid().disabled).toBe(true)
            expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(attempts)
            await advance(1_000)
            expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(attempts + 1)
        } finally { await act(async () => renderer?.unmount()) }
    })

    it('retries an early zero and a batch close that leaves this nomination open, then stops when the room confirms closure', async () => {
        vi.useFakeTimers()
        const live = liveState('draft-a')
        live.openNomination!.countdownExpiresAt = new Date(Date.now() - 1000).toISOString()
        mocks.getDraftState.mockResolvedValueOnce(live).mockResolvedValueOnce(structuredClone(live)).mockResolvedValue({ ...live, openNomination: null })
        mocks.closeExpiredNominations.mockResolvedValueOnce({ closed: 0 }).mockResolvedValue({ closed: 1 })
        const Probe = () => { useAuctionDraftRoomController({ draftId: 'draft-a', memberId: 'member' }); return null }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(1)
        await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(2)
        await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(3)
        await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
        expect(mocks.closeExpiredNominations).toHaveBeenCalledTimes(3)
        await act(async () => { renderer.unmount() })
    })
})

it('paints a cached auction immediately on remount and keeps it throughout a pending recheck', async () => {
    mocks.getDraftState.mockResolvedValue(state('saved-room'))
    let latest!: ReturnType<typeof useAuctionDraftRoomController>
    const frames: (string | undefined)[] = []
    const Probe = () => {
        latest = useAuctionDraftRoomController({ draftId: 'saved-room', memberId: 'member' })
        frames.push(latest.state?.draft.id)
        return null
    }
    let renderer!: RenderResult
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    expect(latest.state?.draft.id).toBe('saved-room')
    await act(async () => renderer.unmount())
    mocks.getDraftState.mockReturnValue(new Promise(() => {}))
    frames.length = 0
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every(value => value === 'saved-room')).toBe(true)
    expect(latest.loading).toBe(true)
    expect(latest.actionsReady).toBe(false)
    await act(async () => renderer.unmount())
})
