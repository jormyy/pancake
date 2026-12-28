// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'
import type { DraftState } from '@/lib/draft'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import type { RealtimeSubscriptionStatus } from '@/lib/realtime'
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))

const mocks = vi.hoisted(() => ({
    getDraftState: vi.fn<() => Promise<DraftState | null>>(),
    revision: vi.fn(async () => 'revision-1'),
    callbacks: [] as ((status: RealtimeSubscriptionStatus) => void)[],
    channels: [] as { on: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> }[],
    remove: vi.fn(async () => undefined),
}))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: () => mocks.getDraftState() }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/supabase', async () => {
    const { realtime, readStoredAuthState } = await import('../helpers/realtime-session')
    return { readStoredAuthState, supabase: { realtime,
        channel: () => {
            const channel = {
                on: vi.fn(() => channel),
                subscribe: vi.fn((callback: (status: RealtimeSubscriptionStatus) => void) => {
                    mocks.callbacks.push(callback)
                    return channel
                }),
            }
            mocks.channels.push(channel)
            return channel
        },
        removeChannel: mocks.remove,
    } }
})
vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn() }))
vi.mock('@/lib/draft', async (original) => ({
    ...await original<typeof import('@/lib/draft')>(),
    getDraftState: mocks.getDraftState,
    getDraftPollRevision: mocks.revision,
}))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))

let renderer: RenderResult | undefined
let latest!: ReturnType<typeof useAuctionDraftRoomController>
const Probe = ({ draftId = 'draft-1' }: { draftId?: string }) => {
    latest = useAuctionDraftRoomController({ draftId, memberId: 'member-1' })
    return null
}
const mount = async () => { await act(async () => { renderer = renderDetached(React.createElement(Probe)) }) }
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const status = async (next: RealtimeSubscriptionStatus) => {
    await act(async () => { mocks.callbacks.at(-1)?.(next) })
}
beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.callbacks.length = 0
    mocks.channels.length = 0
    mocks.getDraftState.mockReset().mockResolvedValue(draftState())
    mocks.revision.mockReset().mockResolvedValue('revision-1')
})
afterEach(() => {
    act(() => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

function draftState(): DraftState {
    return {
        draft: {
            id: 'draft-1',
            leagueId: 'league-1',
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
        order: [{ position: 1, memberId: 'member-1', teamName: 'Team' }],
        budgets: [],
        nominations: [],
        activeBids: [],
        openNomination: null,
        currentNominatorMemberId: 'member-1',
    }
}



const notify = async () => {
    await act(async () => { mocks.channels.at(-1)!.on.mock.calls[0][2]({
        payload: { schema: 'public', table: 'nominations', eventType: 'UPDATE', new: {}, old: {} },
    }) })
}

it('admits a sustained bid stream within 500 ms', async () => {
    await mount()
    await status('SUBSCRIBED')
    mocks.getDraftState.mockClear()
    for (let index = 0; index < 5; index++) {
        await notify()
        await advance(100)
    }
    expect(mocks.getDraftState.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(mocks.getDraftState.mock.calls.length).toBeLessThanOrEqual(2)
})

it('renders a slow read while new bid events queue one follow-up', async () => {
    await mount()
    await status('SUBSCRIBED')
    let finish!: (value: DraftState) => void
    mocks.getDraftState.mockClear().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await notify()
    await advance(250)
    for (let index = 0; index < 3; index++) { await notify(); await advance(300) }
    expect(mocks.getDraftState).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 10 } }) })
    expect(latest.state?.draft.currentNominationOrder).toBe(10)
    await advance(250)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(2)
})

it('holds updates throughout a mounted auction and releases on teardown', async () => {
    vi.stubGlobal('window', new EventTarget())
    await mount()
    expect(isPwaUpdateHeld()).toBe(true)
    await status('CHANNEL_ERROR')
    expect(isPwaUpdateHeld()).toBe(true)
    act(() => renderer!.unmount())
    renderer = undefined
    expect(isPwaUpdateHeld()).toBe(false)
})

it('cancels queued bid reads on teardown', async () => {
    await mount()
    mocks.getDraftState.mockClear()
    await notify()
    act(() => renderer!.unmount())
    renderer = undefined
    await advance(1000)
    expect(mocks.getDraftState).not.toHaveBeenCalled()
})

it('catches up after a reachable error and socket rejoin', async () => {
    await mount()
    await status('SUBSCRIBED')
    expect(latest.state?.draft.currentNominationOrder).toBe(0)
    const initialReads = mocks.getDraftState.mock.calls.length
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 1 } })
    await status('CHANNEL_ERROR')
    await advance(1_000)
    await status('SUBSCRIBED')
    expect(latest.state?.draft.currentNominationOrder).toBe(1)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(initialReads + 1)
    await status('SUBSCRIBED')
    expect(mocks.getDraftState).toHaveBeenCalledTimes(initialReads + 1)
    expect(mocks.revision).not.toHaveBeenCalled()
})

it('catches up once for nominations missed before the first private join', async () => {
    await mount()
    expect(mocks.getDraftState).toHaveBeenCalledOnce()
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 2 } })
    await status('SUBSCRIBED')
    expect(latest.state?.draft.currentNominationOrder).toBe(2)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(2)
    expect(mocks.channels).toHaveLength(1)
})

it('rebuilds a terminally closed channel and loads the room once', async () => {
    await mount()
    await status('SUBSCRIBED')
    mocks.getDraftState.mockClear()
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 4 } })
    await status('CLOSED')
    await advance(3_000)
    await status('SUBSCRIBED')
    expect(latest.state?.draft.currentNominationOrder).toBe(4)
    expect(mocks.channels).toHaveLength(2)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(1)
})

it('retries a failed recovery while retaining usable state', async () => {
    await mount()
    await status('SUBSCRIBED')
    mocks.getDraftState.mockClear()
    mocks.getDraftState.mockRejectedValueOnce(new Error('Read unavailable'))
    await status('TIMED_OUT')
    await status('SUBSCRIBED')
    expect(latest.state?.draft.currentNominationOrder).toBe(0)
    expect(latest.loadError).toBe('Read unavailable')
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 2 } })
    await advance(2_000)
    expect(latest.state?.draft.currentNominationOrder).toBe(2)
    expect(latest.loadError).toBeNull()
    expect(mocks.getDraftState).toHaveBeenCalledTimes(2)
})

it('retains hidden and offline catch-up until the page is usable', async () => {
    const documentEvents = new EventTarget()
    let visibilityState = 'visible'
    Object.defineProperty(documentEvents, 'visibilityState', { get: () => visibilityState })
    const browserEvents = new EventTarget()
    const network = { onLine: true }
    vi.stubGlobal('document', documentEvents)
    vi.stubGlobal('window', browserEvents)
    vi.stubGlobal('navigator', network)
    await mount()
    await status('SUBSCRIBED')
    mocks.getDraftState.mockClear()
    visibilityState = 'hidden'
    network.onLine = false
    await status('CHANNEL_ERROR')
    await status('SUBSCRIBED')
    expect(mocks.getDraftState).toHaveBeenCalledTimes(0)
    visibilityState = 'visible'
    await act(async () => { documentEvents.dispatchEvent(new Event('visibilitychange')) })
    expect(mocks.getDraftState).toHaveBeenCalledTimes(0)
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, currentNominationOrder: 3 } })
    network.onLine = true
    await act(async () => { browserEvents.dispatchEvent(new Event('online')) })
    expect(latest.state?.draft.currentNominationOrder).toBe(3)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(1)
    await act(async () => { browserEvents.dispatchEvent(new Event('online')); documentEvents.dispatchEvent(new Event('visibilitychange')) })
    expect(mocks.getDraftState).toHaveBeenCalledTimes(1)
})

it('disposes recovery after an owner change, including late status and read callbacks', async () => {
    await mount()
    await status('SUBSCRIBED')
    const oldStatus = mocks.callbacks.at(-1)!
    let resolve!: (state: DraftState) => void
    mocks.getDraftState.mockReturnValueOnce(new Promise(done => { resolve = done }))
    await status('CHANNEL_ERROR')
    await status('SUBSCRIBED')
    mocks.getDraftState.mockResolvedValue({ ...draftState(), draft: { ...draftState().draft, id: 'draft-2', currentNominationOrder: 5 } })
    await act(async () => { renderer?.rerender(React.createElement(Probe, { draftId: 'draft-2' })) })
    expect(latest.state?.draft.id).toBe('draft-2')
    const reads = mocks.getDraftState.mock.calls.length
    await act(async () => { oldStatus('CHANNEL_ERROR'); oldStatus('SUBSCRIBED'); resolve(draftState()) })
    await advance(4_000)
    expect(latest.state?.draft.currentNominationOrder).toBe(5)
    expect(mocks.getDraftState).toHaveBeenCalledTimes(reads)
    expect(mocks.remove).toHaveBeenCalledWith(mocks.channels[0])
})
