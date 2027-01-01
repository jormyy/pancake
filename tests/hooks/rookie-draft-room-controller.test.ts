// @vitest-environment happy-dom
import React from 'react'
import { RequestError } from '@/lib/shared/errors'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRookieDraftRoomController } from '@/hooks/useRookieDraftRoomController'
import type { RookieDraftState } from '@/lib/rookieDraft'
const screenCache = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: (key: string) => screenCache.get(key), writePersistentCache: (key: string, value: unknown) => screenCache.set(key, value) }))

const mocks = vi.hoisted(() => ({
    activate: vi.fn(),
    drop: vi.fn(),
    visibility: 'visible',
    getRevision: vi.fn(), version: null as null | ((snapshot: { changes: { topic: string }[] }) => void),
    getRoster: vi.fn(),
    getState: vi.fn(),
    makePick: vi.fn(),
    select: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
}))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: (scope: { params: { draftId: string } }) => mocks.getState(scope.params.draftId) }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: (_league: string, listener: typeof mocks.version) => { mocks.version = listener; return () => { mocks.version = null } } }))
vi.mock('@/lib/rookieDraft', () => ({
    activateRookieDraftLeague: mocks.activate,
    commissionerSnakePick: vi.fn(),
    getRookieDraftPollRevision: mocks.getRevision,
    getRookieDraftState: mocks.getState,
    makeSnakePick: mocks.makePick,
    makeRookieSelection: mocks.select,
    processExpiredSnakePick: vi.fn(),
    subscribeToRookieDraft: mocks.subscribe,
    unsubscribeFromRookieDraft: mocks.unsubscribe,
}))
vi.mock('@/lib/roster', () => ({ dropPlayer: mocks.drop, getRoster: mocks.getRoster, toggleTaxi: vi.fn() }))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), getErrorMessage: (error: unknown) => error instanceof Error ? error.message : String(error) }))

setSessionOwner('draft-test-user')


const draftState = (id: string, status = 'in_progress'): RookieDraftState => ({
    prospects: [],
    draft: {
        id, leagueId: 'league', leagueSeasonId: 'draft-season', isCurrentSeason: true, status, isMock: false, pickTimerSeconds: 60,
        timerExpiryBehavior: 'auto_pick', rounds: 3, startedAt: null, completedAt: null,
        pauseReason: null, pausedAt: null, pausedRemainingSeconds: null,
    },
    picks: [], orders: [], nextPick: null,
})

const deferred = <Value,>() => {
    let resolve!: (value: Value) => void
    let reject!: (reason: Error) => void
    const promise = new Promise<Value>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

const page = Object.defineProperty(new EventTarget(), 'visibilityState', { get: () => mocks.visibility })
const appState = (state: 'active' | 'background') => {
    mocks.visibility = state === 'active' ? 'visible' : 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
    vi.stubGlobal('document', page)
    mocks.visibility = 'visible'
    screenCache.clear()
    vi.clearAllMocks()
    mocks.getRevision.mockResolvedValue('stable')
    mocks.getRoster.mockResolvedValue([])
    mocks.activate.mockResolvedValue(true)
    mocks.drop.mockResolvedValue(undefined)
    mocks.subscribe.mockReturnValue({})
})

describe('useRookieDraftRoomController', () => {
    it('settles on draft not found without a read when the link lacks a draft ID', async () => {
        let room!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = () => {
            room = useRookieDraftRoomController({ memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        }
        const view = renderDetached(React.createElement(Probe))
        try {
            expect(room).toMatchObject({ loading: false, state: null, loadError: null })
            expect(mocks.getState).not.toHaveBeenCalled()
        } finally { view.unmount() }
    })

    it('hides old read errors before rendering another draft', async () => {
        const nextRoom = deferred<RookieDraftState>()
        mocks.getState.mockImplementation((id: string) => id === 'a' ? Promise.reject(new Error('Old room failure')) : nextRoom.promise)
        const snapshots: { draftId: string; room: string | null; pool: string | null }[] = []
        const Harness = ({ draftId }: { draftId: string }) => {
            const value = useRookieDraftRoomController({ draftId, memberId: 'member', leagueId: 'league', rosterSize: 1 })
            snapshots.push({ draftId, room: value.loadError, pool: value.prospectsLoadError })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Harness, { draftId: 'a' })) })
        expect(snapshots.at(-1)).toMatchObject({ room: 'Old room failure', pool: null })
        await act(async () => renderer.rerender(React.createElement(Harness, { draftId: 'b' })))
        expect(snapshots.filter((value) => value.draftId === 'b').every((value) => value.room === null && value.pool === null)).toBe(true)
        await act(async () => { nextRoom.resolve(draftState('b')) })
        await act(async () => renderer.unmount())
    })

    it('keeps prospect read failures separate and retryable', async () => {
        mocks.getState.mockResolvedValue(draftState('draft'))
        mocks.getState.mockResolvedValueOnce({ ...draftState('draft'), prospects: null })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        expect(latest.state?.draft.id).toBe('draft')
        expect(Reflect.get(latest, 'prospectsLoadError')).toBe('Prospects read unavailable')
        expect(latest.pickError).toBeNull()
        await act(async () => { await latest.refresh() })
        expect(Reflect.get(latest, 'prospectsLoadError')).toBeNull()
        await act(async () => { renderer.unmount() })
    })

    it('keeps a failed initial room read retryable and clears only its read error on recovery', async () => {
        mocks.getState.mockRejectedValueOnce(new Error('Draft read unavailable'))
        mocks.getState.mockResolvedValue(draftState('draft'))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        expect(latest.state).toBeNull()
        expect(Reflect.get(latest, 'loadError')).toBe('Draft read unavailable')
        expect(latest.pickError).toBeNull()
        await act(async () => { await latest.refresh() })
        expect(latest.state?.draft.id).toBe('draft')
        expect(Reflect.get(latest, 'loadError')).toBeNull()
        mocks.makePick.mockRejectedValueOnce(new Error('Pick rejected'))
        await act(async () => { await latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: 'FA', position: 'PG', nba_id: null, nba_draft_number: 1 }) })
        expect(latest.pickError).toBe('Pick rejected')
        expect(Reflect.get(latest, 'loadError')).toBeNull()
        await act(async () => { renderer.unmount() })
    })

    it('keeps a completed historical room read-only while the current room can trim', async () => {
        let current = false
        mocks.getState.mockImplementation(() => Promise.resolve({ ...draftState('draft', 'completed'), draft: {
            ...draftState('draft', 'completed').draft, leagueSeasonId: 'draft-season', isCurrentSeason: current,
        } }))
        mocks.getRoster.mockResolvedValue([{ id: 'current-veteran', is_on_ir: false, is_on_taxi: false },
            { id: 'current-rookie', is_on_ir: false, is_on_taxi: false }])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        expect(latest.state?.draft.id).toBe('draft')
        expect(latest.trimOverflow).toBeNull()
        expect(mocks.getRoster).not.toHaveBeenCalled()
        await act(async () => { await latest.handleTrimDrop('current-veteran'); await latest.resolveByDrop('current-veteran') })
        expect(mocks.drop).not.toHaveBeenCalled()
        current = true
        await act(async () => { await latest.refresh() })
        expect(latest.trimOverflow?.excess).toBe(1)
        await act(async () => { await latest.handleTrimDrop('current-veteran') })
        expect(mocks.drop).toHaveBeenCalledWith('current-veteran', 'draft-season', 'draft')
        await act(async () => { renderer.unmount() })
    })

    it('removes completion actions when the same draft is reset, then checks its next completion', async () => {
        let status = 'completed'
        mocks.getState.mockImplementation(() => Promise.resolve(draftState('draft', status)))
        mocks.getRoster.mockResolvedValue([{ id: 'veteran', is_on_ir: false, is_on_taxi: false },
            { id: 'rookie', is_on_ir: false, is_on_taxi: false }])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        expect(latest.trimOverflow?.excess).toBe(1)
        const previousTrim = latest.handleTrimDrop
        status = 'in_progress'
        mocks.getRoster.mockResolvedValue([{ id: 'veteran', is_on_ir: false, is_on_taxi: false }])
        await act(async () => { await latest.refresh() })
        expect(latest.trimOverflow).toBeNull()
        await act(async () => { await previousTrim('veteran'); await latest.handleTrimDrop('veteran') })
        expect(mocks.drop).not.toHaveBeenCalled()
        status = 'completed'
        await act(async () => { appState('background'); appState('active') })
        expect(mocks.activate).toHaveBeenCalledWith('draft')
        await act(async () => { renderer.unmount() })
    })
    it('discards a completed roster read that finishes after same-draft reset', async () => {
        const roster = deferred<any[]>()
        let status = 'completed'
        mocks.getState.mockImplementation(() => Promise.resolve(draftState('draft', status)))
        mocks.getRoster.mockReturnValue(roster.promise)
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        status = 'in_progress'
        await act(async () => { await latest.refresh() })
        await act(async () => { roster.resolve([]); await roster.promise })
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(latest.trimOverflow).toBeNull()
        await act(async () => { renderer.unmount() })
    })
    it('discards roster completion and old drop callbacks when its season retires', async () => {
        const pending = deferred<any[]>()
        let isCurrentSeason = true
        mocks.getState.mockImplementation(() => Promise.resolve({ ...draftState('draft', 'completed'), draft: {
            ...draftState('draft', 'completed').draft, isCurrentSeason,
        } }))
        mocks.getRoster.mockReturnValue(pending.promise)
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        const oldDrop = latest.handleTrimDrop
        expect(mocks.getRoster).toHaveBeenCalledWith('member', 'league', 'draft-season')
        isCurrentSeason = false
        await act(async () => { await latest.refresh() })
        await act(async () => { pending.resolve([{ id: 'a' }, { id: 'b' }]); await pending.promise; await oldDrop('a') })
        expect(latest.trimOverflow).toBeNull()
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(mocks.drop).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
    it('clears a stale trim list when the read after a successful drop fails', async () => {
        const roster = ['a', 'b', 'c'].map((id) => ({ id, is_on_ir: false, is_on_taxi: false }))
        mocks.getState.mockImplementation(() => Promise.resolve(draftState('draft', 'completed')))
        mocks.getRoster.mockResolvedValueOnce(roster).mockResolvedValueOnce(roster).mockRejectedValue(new Error('read failed'))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 2 })
            return null
        })) })
        expect(latest.trimOverflow?.excess).toBe(1)
        await act(async () => { await latest.handleTrimDrop('a') })
        expect(mocks.drop).toHaveBeenCalledTimes(1)
        expect(latest.trimOverflow).toBeNull()
        const recoveryMessage = 'Player dropped. Refresh the roster before making another change.'
        expect(latest.completionError).toBe(recoveryMessage)
        await act(async () => {
            appState('background')
            appState('active')
        })
        expect(latest.completionError).toBe(recoveryMessage)
        expect(mocks.getRoster).toHaveBeenCalledTimes(3)
        expect(mocks.drop).toHaveBeenCalledTimes(1)
        mocks.getRoster.mockResolvedValue(roster.slice(1))
        await act(async () => { await latest.refresh() })
        expect(mocks.getRoster).toHaveBeenCalledTimes(4)
        expect(latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledWith('draft')
        await act(async () => { renderer.unmount() })
    })
    it('requires a fresh roster after a lost drop reply before another trim action', async () => {
        const roster = ['a', 'b'].map((id) => ({ id, is_on_ir: false, is_on_taxi: false }))
        mocks.getState.mockImplementation(async () => draftState('draft', 'completed'))
        mocks.getRoster.mockImplementation(async () => [...roster])
        mocks.drop.mockImplementationOnce(async () => {
            roster.shift()
            throw new Error('Reply lost after commit')
        })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        expect(latest.trimOverflow?.excess).toBe(1)
        await act(async () => { await latest.handleTrimDrop('a') })
        expect(latest.trimOverflow).toBeNull()
        expect(latest.completionError).toBe('Could not confirm the drop. Refresh the roster before making another change.')
        await act(async () => { await latest.handleTrimDrop('b') })
        expect(mocks.drop).toHaveBeenCalledTimes(1)
        await act(async () => { await latest.refresh() })
        expect(latest.trimOverflow).toBeNull()
        expect(latest.completionError).toBeNull()
        expect(mocks.activate).toHaveBeenCalledWith('draft')
        await act(async () => { renderer.unmount() })
    })
    it('filters changed picks locally and retries a failed explicit pool refresh', async () => {
        vi.useFakeTimers()
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        const players = ['a', 'b'].map((id) => ({ id, display_name: id, nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 }))
        const board = draftState('draft')
        mocks.getState.mockImplementation(async () => ({ ...board, prospects: players }))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
                return null
            })) })
            await act(async () => { latest.setQuery('PG'); await vi.advanceTimersByTimeAsync(300) })
            await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
            expect(latest.prospects.map(p => p.id)).toEqual(['a', 'b'])
            const before = mocks.getState.mock.calls.length
            board.picks = [{ overallPick: 1, round: 1, pickInRound: 1, memberId: 'other', teamName: 'Other', pickedAt: 'now',
                skippedAt: null, skipReason: null, timerExpiresAt: null,
                player: { id: 'a', displayName: 'a', nbaTeam: null, position: 'PG', nbaId: null } }]
            await act(async () => { mocks.subscribe.mock.calls.at(-1)?.[1](); await vi.advanceTimersByTimeAsync(300) })
            expect(mocks.getState.mock.calls.length).toBe(before + 1)
            mocks.getState.mockResolvedValueOnce({ ...board, prospects: null })
            expect(latest.prospects.map(p => p.id)).toEqual(['b'])
            await act(async () => { await latest.refresh() })
            expect(mocks.getState.mock.calls.length).toBe(before + 2)
            expect(latest.prospectsLoadError).toContain('Prospects read unavailable')
            await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
            expect(mocks.getState.mock.calls.length).toBe(before + 2)
            expect(latest.query).toBe('PG')
            await act(async () => { await latest.refresh() })
            expect(mocks.getState.mock.calls.length).toBe(before + 3)
            expect(latest.prospects.map(p => p.id)).toEqual(['b'])
        } finally {
            await act(async () => { renderer?.unmount() })
            vi.useRealTimers()
            consoleError.mockRestore()
        }
    })
    it('shows another manager pick after a draft league version change', async () => {
        vi.useFakeTimers()
        const board = draftState('draft')
        mocks.getState.mockImplementation(async () => structuredClone(board))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        try {
            await act(async () => { renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
                return null
            })) })
            expect(latest.state?.picks).toEqual([])
            board.picks = [{ overallPick: 1, round: 1, pickInRound: 1, memberId: 'other', teamName: 'Other', pickedAt: 'now',
                skippedAt: null, skipReason: null, timerExpiresAt: null,
                player: { id: 'a', displayName: 'a', nbaTeam: null, position: 'PG', nbaId: null } }]
            await act(async () => {
                mocks.subscribe.mock.calls.at(-1)?.[1]()
                mocks.version?.({ changes: [{ topic: 'draft' }] })
                await vi.advanceTimersByTimeAsync(300)
            })
            expect(latest.state?.picks.map(pick => pick.player?.id)).toEqual(['a'])
        } finally {
            await act(async () => { renderer?.unmount() })
            vi.useRealTimers()
        }
    })

    it('never checks or drops another selected league roster from this draft', async () => {
        mocks.getState.mockImplementation(() => Promise.resolve(draftState('draft', 'completed')))
        mocks.getRoster.mockResolvedValue([{ id: 'other-roster', is_on_ir: false, is_on_taxi: false }])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'other-member', leagueId: 'other-league', rosterSize: 0 })
            return null
        })) })
        expect(mocks.getRoster).not.toHaveBeenCalled()
        expect(latest.trimOverflow).toBeNull()
        await act(async () => { await latest.handleTrimDrop('other-roster') })
        expect(mocks.drop).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
    it('never reads or trims the real roster when a mock completes', async () => {
        const completed = draftState('mock', 'completed')
        completed.draft.isMock = true
        mocks.getState.mockResolvedValue(completed)
        mocks.getRoster.mockResolvedValue([{ id: 'real-player', is_on_ir: false, is_on_taxi: false }])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => {
            renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'mock', memberId: 'member', leagueId: 'league', rosterSize: 0 })
                return null
            }))
        })
        expect(mocks.getRoster).not.toHaveBeenCalled()
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(latest.trimOverflow).toBeNull()
        await act(async () => {
            await latest.handleTrimDrop('real-player')
            await latest.resolveByDrop('real-player')
        })
        expect(mocks.drop).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
    it('retries a failed completed-roster check after refresh', async () => {
        mocks.getState.mockImplementation(() => Promise.resolve(draftState('a', 'completed')))
        mocks.getRoster.mockRejectedValueOnce(new Error('roster unavailable')).mockResolvedValue([])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => {
            renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'a', memberId: 'member', leagueId: 'league', rosterSize: 20 })
                return null
            }))
        })
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => { await latest.refresh() })
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)
        expect(mocks.activate).toHaveBeenCalledWith('a')
        await act(async () => { renderer.unmount() })
    })
    describe('when a finished room joins its live connection', () => {
        const active = (...ids: string[]) => ids.map(id => ({ id, is_on_ir: false, is_on_taxi: false }))
        async function openFinishedRoom() {
            const joined = deferred<RookieDraftState>()
            mocks.getState.mockResolvedValue(draftState('draft', 'completed'))
            const room = {} as { latest: ReturnType<typeof useRookieDraftRoomController> }
            const Probe = () => {
                room.latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
                return null
            }
            const renderer = await act(async () => renderDetached(React.createElement(Probe)))
            return {
                room,
                join: async () => {
                    mocks.getState.mockReturnValueOnce(joined.promise)
                    await act(async () => { void mocks.subscribe.mock.calls.at(-1)![2]() })
                    expect(room.latest.actionsReady).toBe(false)
                },
                finishJoin: async () => {
                    await act(async () => { joined.resolve(draftState('draft', 'completed')) })
                    expect(room.latest.actionsReady).toBe(true)
                },
                close: () => act(async () => { renderer.unmount() }),
            }
        }

        // Opening the room starts the roster check before the join re-reads the room.
        it.each([
            ['asks a manager over the limit to drop a player', active('veteran', 'rookie'), 1, 0],
            ['finishes the draft for a manager within it', active('rookie'), undefined, 1],
        ])('%s', async (_result, players, excess, activations) => {
            const roster = deferred<typeof players>()
            mocks.getRoster.mockReturnValueOnce(roster.promise)
            const { room, join, finishJoin, close } = await openFinishedRoom()
            await join()
            await act(async () => { roster.resolve(players) })
            await finishJoin()
            expect(room.latest.trimOverflow?.excess).toBe(excess)
            expect(mocks.activate).toHaveBeenCalledTimes(activations)
            await close()
        })

        it('asks for the next drop after one that was accepted during the join', async () => {
            const drop = deferred<undefined>()
            mocks.getRoster.mockResolvedValue(active('first', 'second', 'third'))
            mocks.drop.mockReturnValueOnce(drop.promise)
            const { room, join, finishJoin, close } = await openFinishedRoom()
            await act(async () => { void room.latest.handleTrimDrop('first') })
            expect(mocks.drop).toHaveBeenCalledWith('first', 'draft-season', 'draft')
            await join()
            mocks.getRoster.mockResolvedValue(active('second', 'third'))
            await act(async () => { drop.resolve(undefined) })
            await finishJoin()
            expect(room.latest.trimOverflow).toMatchObject({ excess: 1, dropList: [{ id: 'second' }, { id: 'third' }] })
            await close()
        })
    })

    it('gates the previous board on the first render after the draft changes', async () => {
        const second = deferred<RookieDraftState | null>()
        mocks.getState.mockImplementation((id: string) => id === 'a' ? Promise.resolve(draftState('a')) : second.promise)
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const snapshots: { requested: string; stateId?: string; loading: boolean }[] = []
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useRookieDraftRoomController({ draftId, memberId: 'member', leagueId: 'league', rosterSize: 20 })
            snapshots.push({ requested: draftId, stateId: latest.state?.draft.id, loading: latest.loading })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'a' })); await Promise.resolve() })
        expect(latest.state?.draft.id).toBe('a')

        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'b' })) })

        expect(snapshots.find((snapshot) => snapshot.requested === 'b')).toEqual({
            requested: 'b', stateId: undefined, loading: true,
        })
        await act(async () => { second.resolve(draftState('b')); await second.promise })
        expect(latest.state?.draft.id).toBe('b')
        await act(async () => { renderer.unmount() })
    })

    it('runs post-draft activation once for each completed draft identity', async () => {
        mocks.getState.mockImplementation((id: string) => Promise.resolve(draftState(id, 'completed')))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useRookieDraftRoomController({ draftId, memberId: 'member', leagueId: 'league', rosterSize: 20 })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'a' })); await Promise.resolve(); await Promise.resolve() })
        expect(mocks.activate).toHaveBeenCalledWith('a')

        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'b' })); await Promise.resolve(); await Promise.resolve() })

        expect(mocks.activate).toHaveBeenCalledWith('b')
        expect(mocks.activate).toHaveBeenCalledTimes(2)
        expect(latest.state?.draft.id).toBe('b')
        await act(async () => { renderer.unmount() })
    })

    it('discards overflow state from a pick that completes after the draft changes', async () => {
        const pick = deferred<{ rosterOverflow: boolean; taxiSlotsAvailable: boolean }>()
        mocks.makePick.mockReturnValue(pick.promise)
        mocks.getState.mockImplementation((id: string) => Promise.resolve(draftState(id)))
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useRookieDraftRoomController({ draftId, memberId: 'member', leagueId: 'league', rosterSize: 20 })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'a' })); await Promise.resolve() })
        let pending!: Promise<void>
        await act(async () => {
            pending = latest.handlePick({
                id: 'rookie', display_name: 'Rookie', nba_team: 'LAL', position: 'PG', nba_id: null, nba_draft_number: 1,
            })
            await Promise.resolve()
        })
        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'b' })); await Promise.resolve() })
        await act(async () => { pick.resolve({ rosterOverflow: true, taxiSlotsAvailable: true }); await pending })

        expect(latest.state?.draft.id).toBe('b')
        expect(latest.rosterOverflow).toBeNull()
        expect(latest.rosterForDrop).toEqual([])
        expect(latest.picking).toBe(false)
        expect(mocks.getRoster).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
})


describe('annual draft overflow completion', () => {
    it('uses one final trim and removes it after the actual remaining roster fits', async () => {
        const roster = [
            { id: 'old-roster', is_on_ir: false, is_on_taxi: false, players: { id: 'old', display_name: 'Old' } },
            { id: 'new-roster', is_on_ir: false, is_on_taxi: false, players: { id: 'rookie', display_name: 'Rookie' } },
        ]
        mocks.getState.mockResolvedValue(draftState('annual'))
        mocks.getRoster.mockImplementation(async () => [...roster])
        mocks.drop.mockImplementation(async (id: string) => { roster.splice(roster.findIndex((r) => r.id === id), 1) })
        mocks.makePick.mockImplementation(async () => {
            mocks.getState.mockResolvedValue(draftState('annual', 'completed'))
            return { rosterOverflow: true, taxiSlotsAvailable: false }
        })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => {
            renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'annual', memberId: 'member', leagueId: 'league', rosterSize: 1 })
                return null
            }))
        })
        await act(async () => {
            await latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 })
        })
        expect(latest.trimOverflow?.excess).toBe(1)
        expect(latest.rosterOverflow).toBeNull()
        await act(async () => { await latest.handleTrimDrop('old-roster') })
        expect(mocks.drop).toHaveBeenCalledWith('old-roster', 'draft-season', 'annual')
        expect(latest.trimOverflow).toBeNull()
        expect(latest.rosterOverflow).toBeNull()
        expect(latest.rosterForDrop).toEqual([])
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(mocks.getState).toHaveBeenCalledTimes(3)
        await act(async () => { renderer.unmount() })
    })
})


describe('annual draft late roster lookup', () => {
    it('discards an old rejected roster lookup after changing drafts', async () => {
        const roster = deferred<never[]>()
        mocks.getState.mockImplementation(async (id: string) => draftState(id))
        mocks.getRoster.mockReturnValue(roster.promise)
        mocks.makePick.mockResolvedValue({ rosterOverflow: true, taxiSlotsAvailable: false })
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ draftId }: { draftId: string }) => {
            latest = useRookieDraftRoomController({ draftId, memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { draftId: 'old' })) })
        let pending!: Promise<void>
        await act(async () => {
            pending = latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 })
        })
        expect(mocks.getRoster).toHaveBeenCalled()
        await act(async () => { renderer.rerender(React.createElement(Probe, { draftId: 'new' })) })
        await act(async () => { roster.reject(new Error('Old roster failed')); await pending })
        expect(latest.state?.draft.id).toBe('new')
        expect(latest.rosterOverflow).toBeNull()
        expect(latest.rosterForDrop).toEqual([])
        await act(async () => { renderer.unmount() })
        consoleError.mockRestore()
    })
})


describe('annual draft roster read recovery', () => {
    it('keeps navigation available and explains recovery when an acquired roster cannot load', async () => {
        mocks.getState.mockResolvedValue(draftState('annual'))
        mocks.getRoster.mockRejectedValue(new Error('Roster unavailable'))
        mocks.makePick.mockResolvedValue({ rosterOverflow: true, taxiSlotsAvailable: false })
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => {
            renderer = renderDetached(React.createElement(() => {
                latest = useRookieDraftRoomController({ draftId: 'annual', memberId: 'member', leagueId: 'league', rosterSize: 1 })
                return null
            }))
        })
        await act(async () => {
            await latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 })
        })
        expect(latest.rosterOverflow).toBeNull()
        expect(latest.pickError).toBe('Player drafted, but roster details could not load. Open Roster to resolve any overflow.')
        expect(latest.picking).toBe(false)
        await act(async () => { renderer.unmount() })
        consoleError.mockRestore()
    })
})

it('restarts a completion check discarded while the app is hidden', async () => {
    const first = deferred<any[]>()
    mocks.getState.mockImplementation(() => Promise.resolve(draftState('draft', 'completed')))
    mocks.getRoster.mockReturnValueOnce(first.promise).mockResolvedValue([])
    let renderer!: RenderResult
    await act(async () => { renderer = renderDetached(React.createElement(() => {
        useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 2 })
        return null
    })) })
    expect(mocks.getRoster).toHaveBeenCalledTimes(1)
    await act(async () => { appState('background') })
    await act(async () => { first.resolve([]); await first.promise })
    expect(mocks.activate).not.toHaveBeenCalled()
    await act(async () => { appState('active') })
    expect(mocks.getRoster).toHaveBeenCalledTimes(2)
    expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('draft')
    await act(async () => { renderer.unmount() })
})


it('paints a saved rookie room and prospect pool throughout remount revalidation', async () => {
    mocks.getState.mockResolvedValue({ ...draftState('saved'), prospects: [{ id: 'prospect', display_name: 'Saved Prospect' }] })
    let latest!: ReturnType<typeof useRookieDraftRoomController>
    const frames: (string | undefined)[] = []
    const Probe = () => {
        latest = useRookieDraftRoomController({ draftId: 'saved', memberId: 'member', leagueId: 'league', rosterSize: 20 })
        frames.push(latest.state?.draft.id)
        return null
    }
    let renderer!: RenderResult
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    await act(async () => renderer.unmount())
    mocks.getState.mockReturnValue(new Promise(() => {}))
    frames.length = 0
    await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every(value => value === 'saved')).toBe(true)
    expect(latest.prospects.map(player => player.id)).toEqual(['prospect'])
    expect(latest.actionsReady).toBe(false)
    await act(async () => renderer.unmount())
})

it('lets an ordinary manager trim a completed rookie roster and activate the league', async () => {
    let leagueStatus = 'drafting'
    const roster = [
        { id: 'keep', is_on_ir: false, is_on_taxi: false },
        { id: 'drop', is_on_ir: false, is_on_taxi: false },
    ]
    mocks.getState.mockResolvedValue(draftState('completed', 'completed'))
    mocks.getRoster.mockImplementation(async () => [...roster])
    mocks.drop.mockImplementation(async (id: string) => {
        roster.splice(roster.findIndex(row => row.id === id), 1)
        if (roster.length <= 1) leagueStatus = 'active'
    })
    mocks.activate.mockImplementation(async () => {
        if (roster.length > 1) return false
        leagueStatus = 'active'
        return true
    })
    let latest!: ReturnType<typeof useRookieDraftRoomController>
    const Probe = () => {
        latest = useRookieDraftRoomController({ draftId: 'completed', memberId: 'ordinary-manager', leagueId: 'league', rosterSize: 1 })
        return null
    }
    let renderer!: RenderResult
    try {
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(latest.trimOverflow?.excess).toBe(1)
        expect(leagueStatus).toBe('drafting')
        await act(async () => { await latest.handleTrimDrop('drop') })
        expect(mocks.drop).toHaveBeenCalledWith('drop', 'draft-season', 'completed')
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(mocks.getState).toHaveBeenCalledTimes(2)
        expect(leagueStatus).toBe('active')
        expect(latest.trimOverflow).toBeNull()
        expect(latest.completionError).toBeNull()
    } finally { await act(async () => renderer?.unmount()) }
})


it('reloads the room after an overflow drop without repeating server activation', async () => {
    mocks.getState.mockResolvedValue(draftState('overflow'))
    mocks.getRoster.mockResolvedValue([{ id: 'drop', is_on_ir: false, is_on_taxi: false }])
    mocks.makePick.mockResolvedValue({ rosterOverflow: true, taxiSlotsAvailable: false })
    let latest!: ReturnType<typeof useRookieDraftRoomController>
    let renderer!: RenderResult
    try {
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'overflow', memberId: 'member', leagueId: 'league', rosterSize: 0 })
            return null
        })) })
        await act(async () => { await latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 }) })
        expect(latest.rosterOverflow).not.toBeNull()
        const reads = mocks.getState.mock.calls.length
        await act(async () => { await latest.resolveByDrop('drop') })
        expect(mocks.drop).toHaveBeenCalledWith('drop', 'draft-season', 'overflow')
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(mocks.getState).toHaveBeenCalledTimes(reads + 1)
    } finally { await act(async () => renderer?.unmount()) }
})

describe('rookie countdown deadlines', () => {
    it.each([
        ['2026-03-08T01:30:00-05:00', '2026-03-08T03:30:00-04:00', 3600],
        ['2026-11-01T01:30:00-04:00', '2026-11-01T01:30:00-05:00', 3600],
        ['2026-03-08T01:30:00-08:00', '2026-03-08T03:30:00-07:00', 3600],
        ['2026-11-01T01:30:00-07:00', '2026-11-01T01:30:00-08:00', 3600],
        ['2026-10-31T12:00:00Z', '2026-11-07T12:00:00Z', 604800],
    ])('rebuilds the persisted deadline from %s', async (now, deadline, expected) => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(now))
        const board = draftState('timer-draft')
        board.draft.pickTimerSeconds = 604800
        board.nextPick = { overallPick: 1, round: 1, pickInRound: 1, memberId: 'other', teamName: 'Other',
            pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: deadline, player: null }
        mocks.getState.mockResolvedValue(board)
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        const Probe = () => {
            latest = useRookieDraftRoomController({ draftId: 'timer-draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        }
        try {
            await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
            expect(latest.secondsLeft).toBe(expected)
            await act(async () => { await vi.advanceTimersByTimeAsync(1250) })
            expect(latest.secondsLeft).toBe(expected - 1)
            await act(async () => { renderer.unmount() })
            await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
            expect(latest.secondsLeft).toBe(expected - 1)
        } finally { await act(async () => { renderer?.unmount() }); vi.useRealTimers() }
    })
})


describe('annual draft trim while roster settings load', () => {
    const setup = async () => {
        const roster = [
            { id: 'synthetic-old', is_on_ir: false, is_on_taxi: false, players: { id: 'old', display_name: 'Old' } },
            { id: 'synthetic-mid', is_on_ir: false, is_on_taxi: false, players: { id: 'mid', display_name: 'Mid' } },
            { id: 'synthetic-rookie', is_on_ir: false, is_on_taxi: false, players: { id: 'rookie', display_name: 'Rookie' } },
        ]
        mocks.getState.mockResolvedValue(draftState('annual', 'completed'))
        mocks.getRoster.mockImplementation(async () => [...roster])
        mocks.drop.mockImplementation(async (id: string) => { roster.splice(roster.findIndex((r) => r.id === id), 1) })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ rosterSize }: { rosterSize: number | null }) => {
            latest = useRookieDraftRoomController({ draftId: 'annual', memberId: 'member', leagueId: 'league', rosterSize })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { rosterSize: 1 })) })
        expect(latest.trimOverflow?.excess).toBe(2)
        return { renderer, Probe, get latest() { return latest } }
    }

    it('synthetic roster: keeps the drop it confirmed and waits to recheck when limits disappear during the drop', async () => {
        const view = await setup()
        const dropReply = deferred<undefined>()
        mocks.drop.mockImplementationOnce(async (id: string) => {
            await dropReply.promise
            const roster = await mocks.getRoster.getMockImplementation()!()
            expect(roster.some((row: { id: string }) => row.id === id)).toBe(true)
        })
        let pending!: Promise<void>
        await act(async () => { pending = view.latest.handleTrimDrop('synthetic-old') })
        await act(async () => view.renderer.rerender(React.createElement(view.Probe, { rosterSize: null })))
        await act(async () => { dropReply.resolve(undefined); await pending })
        expect(mocks.drop).toHaveBeenCalledExactlyOnceWith('synthetic-old', 'draft-season', 'annual')
        expect(view.latest.trimOverflow).toBeNull()
        expect(view.latest.completionError).toBeNull()
        expect(view.latest.trimAwaitingLimits).toBe(true)
        const reads = mocks.getRoster.mock.calls.length
        await act(async () => view.renderer.rerender(React.createElement(view.Probe, { rosterSize: 1 })))
        expect(mocks.getRoster.mock.calls.length).toBe(reads + 1)
        expect(view.latest.trimAwaitingLimits).toBe(false)
        expect(view.latest.trimOverflow).toMatchObject({ excess: 2, rosterSize: 1 })
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => { view.renderer.unmount() })
    })

    it('synthetic roster: after limits disappear mid-drop, a larger returned limit ends the trim without another prompt', async () => {
        const view = await setup()
        const dropReply = deferred<undefined>()
        const removeFromRoster = mocks.drop.getMockImplementation()!
        mocks.drop.mockImplementationOnce(async (id: string) => {
            await dropReply.promise
            await removeFromRoster(id)
        })
        let pending!: Promise<void>
        await act(async () => { pending = view.latest.handleTrimDrop('synthetic-old') })
        await act(async () => view.renderer.rerender(React.createElement(view.Probe, { rosterSize: null })))
        await act(async () => { dropReply.resolve(undefined); await pending })
        expect(view.latest.trimAwaitingLimits).toBe(true)
        expect(view.latest.trimOverflow).toBeNull()
        await act(async () => view.renderer.rerender(React.createElement(view.Probe, { rosterSize: 3 })))
        expect(view.latest.trimAwaitingLimits).toBe(false)
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.drop).toHaveBeenCalledTimes(1)
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => { view.renderer.unmount() })
    })

    it('synthetic roster: keeps the known-limit trim continuation unchanged', async () => {
        const view = await setup()
        await act(async () => { await view.latest.handleTrimDrop('synthetic-old') })
        expect(view.latest.trimOverflow?.excess).toBe(1)
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => { view.renderer.unmount() })
    })
})

describe('annual draft completion when roster settings change during the roster read', () => {
    const syntheticRoster = [
        { id: 'synthetic-a', is_on_ir: false, is_on_taxi: false, players: { id: 'a', display_name: 'Synthetic A' } },
        { id: 'synthetic-b', is_on_ir: false, is_on_taxi: false, players: { id: 'b', display_name: 'Synthetic B' } },
    ]
    const run = async (before: number, after: number | null) => {
        mocks.getState.mockResolvedValue(draftState('annual', 'completed'))
        const firstRead = deferred<typeof syntheticRoster>()
        mocks.getRoster.mockReturnValueOnce(firstRead.promise).mockImplementation(async () => [...syntheticRoster])
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ rosterSize }: { rosterSize: number | null }) => {
            latest = useRookieDraftRoomController({ draftId: 'annual', memberId: 'member', leagueId: 'league', rosterSize })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { rosterSize: before })) })
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)
        await act(async () => renderer.rerender(React.createElement(Probe, { rosterSize: after })))
        await act(async () => { firstRead.resolve([...syntheticRoster]) })
        return { renderer, Probe, get latest() { return latest } }
    }

    it('synthetic roster: waits for unknown capacity instead of activating, then activates with the returned capacity', async () => {
        const view = await run(2, null)
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(view.latest.trimOverflow).toBeNull()
        await act(async () => view.renderer.rerender(React.createElement(view.Probe, { rosterSize: 2 })))
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: asks for a trim instead of activating when capacity shrinks', async () => {
        const view = await run(2, 1)
        expect(mocks.activate).not.toHaveBeenCalled()
        expect(view.latest.trimOverflow?.excess).toBe(1)
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: activates without a trim prompt when capacity grows', async () => {
        const view = await run(1, 3)
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => view.renderer.unmount())
    })

    it.each([[2, null], [1, 1]] as const)('synthetic roster: unchanged capacity %s keeps the original decision', async (size, excess) => {
        const view = await run(size, size)
        expect(view.latest.trimOverflow?.excess ?? null).toBe(excess)
        expect(mocks.activate).toHaveBeenCalledTimes(excess == null ? 1 : 0)
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)
        await act(async () => view.renderer.unmount())
    })
})

describe('annual draft trim prompt after roster settings change', () => {
    const start = async (rosterSize: number) => {
        const roster = [
            { id: 'synthetic-a', is_on_ir: false, is_on_taxi: false, players: { id: 'a', display_name: 'Synthetic A' } },
            { id: 'synthetic-b', is_on_ir: false, is_on_taxi: false, players: { id: 'b', display_name: 'Synthetic B' } },
        ]
        mocks.getState.mockResolvedValue(draftState('annual', 'completed'))
        mocks.getRoster.mockImplementation(async () => [...roster])
        mocks.drop.mockImplementation(async (id: string) => { roster.splice(roster.findIndex((r) => r.id === id), 1) })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        const Probe = ({ rosterSize }: { rosterSize: number | null }) => {
            latest = useRookieDraftRoomController({ draftId: 'annual', memberId: 'member', leagueId: 'league', rosterSize })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe, { rosterSize })) })
        expect(latest.trimOverflow?.excess).toBe(1)
        const prompt = latest
        const resize = (size: number | null) => act(async () => renderer.rerender(React.createElement(Probe, { rosterSize: size })))
        return { roster, prompt, resize, renderer, get latest() { return latest } }
    }

    it('synthetic roster: clears the obsolete trim and activates once when capacity grows, even if the old prompt is tapped', async () => {
        const view = await start(1)
        await view.resize(2)
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.getRoster).toHaveBeenCalledTimes(2)
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => { await view.prompt.handleTrimDrop('synthetic-a') })
        expect(mocks.drop).not.toHaveBeenCalled()
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledTimes(1)
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: hides drop choices while capacity is unavailable, then restores the trim the returned capacity needs', async () => {
        const view = await start(1)
        await view.resize(null)
        expect(view.latest.trimOverflow).toBeNull()
        expect(view.latest.trimAwaitingLimits).toBe(true)
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)
        await view.resize(1)
        expect(view.latest.trimAwaitingLimits).toBe(false)
        expect(view.latest.trimOverflow?.excess).toBe(1)
        expect(mocks.activate).not.toHaveBeenCalled()
        await view.resize(null)
        await view.resize(2)
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        expect(mocks.drop).not.toHaveBeenCalled()
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: sends a confirmed trim once while capacity loads again, and activates when it is back', async () => {
        const view = await start(1)
        await view.resize(null)
        await act(async () => { await view.prompt.handleTrimDrop('synthetic-a') })
        expect(mocks.drop).toHaveBeenCalledExactlyOnceWith('synthetic-a', 'draft-season', 'annual')
        expect(mocks.activate).not.toHaveBeenCalled()
        await view.resize(1)
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: keeps a trim that unchanged capacity still requires and drops the chosen player once', async () => {
        const view = await start(1)
        await view.resize(1)
        expect(view.latest.trimOverflow?.excess).toBe(1)
        expect(mocks.getRoster).toHaveBeenCalledTimes(1)
        await act(async () => { await view.latest.handleTrimDrop('synthetic-a') })
        expect(mocks.drop).toHaveBeenCalledExactlyOnceWith('synthetic-a', 'draft-season', 'annual')
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => view.renderer.unmount())
    })

    it('consumes a trim choice once even before the roster check renders its busy state', async () => {
        const view = await start(1)
        await act(async () => {
            await Promise.all([view.prompt.handleTrimDrop('synthetic-a'), view.prompt.handleTrimDrop('synthetic-b')])
        })
        expect(mocks.drop).toHaveBeenCalledExactlyOnceWith('synthetic-a', 'draft-season', 'annual')
        expect(view.roster.map(row => row.id)).toEqual(['synthetic-b'])
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: skips the drop when capacity grows while the confirm read is pending', async () => {
        const view = await start(1)
        const confirmRead = deferred<typeof view.roster>()
        mocks.getRoster.mockReturnValueOnce(confirmRead.promise)
        let pending!: Promise<void>
        await act(async () => { pending = view.latest.handleTrimDrop('synthetic-a') })
        await view.resize(2)
        await act(async () => { confirmRead.resolve([...view.roster]); await pending })
        expect(mocks.drop).not.toHaveBeenCalled()
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: skips the drop when the current roster already fits at confirm', async () => {
        const view = await start(1)
        view.roster[1].is_on_taxi = true
        await act(async () => { await view.latest.handleTrimDrop('synthetic-a') })
        expect(mocks.drop).not.toHaveBeenCalled()
        expect(view.latest.trimOverflow).toBeNull()
        expect(mocks.activate).toHaveBeenCalledExactlyOnceWith('annual')
        await act(async () => view.renderer.unmount())
    })

    it('synthetic roster: keeps a standalone pick-overflow Drop working while capacity is unavailable', async () => {
        mocks.getState.mockResolvedValue(draftState('overflow'))
        mocks.getRoster.mockResolvedValue([{ id: 'synthetic-drop', is_on_ir: false, is_on_taxi: false }])
        mocks.makePick.mockResolvedValue({ rosterOverflow: true, taxiSlotsAvailable: false })
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'overflow', memberId: 'member', leagueId: 'league', rosterSize: null })
            return null
        })) })
        await act(async () => { await latest.handlePick({ id: 'rookie', display_name: 'Rookie', nba_team: null, position: 'PG', nba_id: null, nba_draft_number: 1 }) })
        expect(latest.rosterOverflow).not.toBeNull()
        await act(async () => { await latest.resolveByDrop('synthetic-drop') })
        expect(mocks.drop).toHaveBeenCalledExactlyOnceWith('synthetic-drop', 'draft-season', 'overflow')
        expect(mocks.activate).not.toHaveBeenCalled()
        await act(async () => renderer.unmount())
    })
})

describe('rookie selection', () => {
    const rookie = { id: 'rookie', display_name: 'Rookie', nba_team: 'FA', position: 'PG', nba_id: null, draft_overall_pick: 3, taxi_eligible: true }
    const onClock = (memberId = 'member', overallPick = 2): RookieDraftState => ({
        ...draftState('draft'), prospects: [rookie],
        picks: [{ overallPick, round: 1, pickInRound: overallPick, memberId, teamName: 'Mine', pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: null, player: null }],
        nextPick: { overallPick, round: 1, pickInRound: overallPick, memberId, teamName: 'Mine', pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: null, player: null },
    })
    const veteran = { id: 'veteran-row', is_on_ir: false, is_on_taxi: false, acquired_via: 'draft', players: { id: 'veteran', display_name: 'Veteran' } }
    async function mount() {
        let latest!: ReturnType<typeof useRookieDraftRoomController>
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(() => {
            latest = useRookieDraftRoomController({ draftId: 'draft', memberId: 'member', leagueId: 'league', rosterSize: 1 })
            return null
        })) })
        return { get latest() { return latest }, renderer }
    }

    it('sends one selection with the placement, drops and pick on the clock even when tapped twice', async () => {
        mocks.getState.mockResolvedValue(onClock())
        mocks.getRoster.mockResolvedValue([veteran])
        const reply = deferred<unknown>()
        mocks.select.mockReturnValue(reply.promise)
        const room = await mount()
        await act(async () => { await room.latest.beginSelection(rookie) })
        expect(room.latest.selection).toMatchObject({ expectedOverallPick: 2, destination: 'active', roster: [veteran] })
        act(() => { room.latest.toggleSelectionDrop('veteran-row') })
        let first!: Promise<void>
        let second!: Promise<void>
        act(() => { first = room.latest.confirmSelection(); second = room.latest.confirmSelection() })
        expect(mocks.select).toHaveBeenCalledTimes(1)
        expect(mocks.select).toHaveBeenCalledWith('draft', expect.objectContaining({
            memberId: 'member', playerId: 'rookie', destination: 'active', dropRosterPlayerIds: ['veteran-row'], expectedOverallPick: 2,
            requestId: room.latest.selection?.requestId,
        }))
        await act(async () => { reply.resolve({ pick: { overall_pick: 2, round: 1, pick_in_round: 2 } }); await first; await second })
        expect(room.latest.selection).toBeNull()
        expect(room.latest.selectionOutcome).toEqual({ playerName: 'Rookie', overallPick: 2, destination: 'active', droppedNames: ['Veteran'] })
        await act(async () => room.renderer.unmount())
    })

    it('cancels without a request and refuses to open when another team is on the clock', async () => {
        mocks.getState.mockResolvedValue(onClock())
        const room = await mount()
        await act(async () => { await room.latest.beginSelection(rookie) })
        act(() => { room.latest.chooseSelectionDestination('drop') })
        expect(room.latest.selection?.destination).toBe('drop')
        act(() => { room.latest.cancelSelection() })
        expect(room.latest.selection).toBeNull()
        expect(mocks.select).not.toHaveBeenCalled()
        await act(async () => room.renderer.unmount())

        mocks.getState.mockResolvedValue(onClock('other'))
        mocks.getRoster.mockClear()
        const other = await mount()
        await act(async () => { await other.latest.beginSelection(rookie) })
        expect(other.latest.selection).toBeNull()
        expect(mocks.getRoster).not.toHaveBeenCalledWith('member', 'league', expect.anything())
        await act(async () => other.renderer.unmount())
    })

    it('keeps the choice open with the server refusal and a fresh request id', async () => {
        mocks.getState.mockResolvedValue(onClock())
        mocks.getRoster.mockResolvedValueOnce([]).mockResolvedValue([veteran])
        mocks.select.mockRejectedValueOnce(new RequestError('Your active roster would be 1 over the limit of 1. Choose a player to drop.', { status: 409 }))
        const room = await mount()
        await act(async () => { await room.latest.beginSelection(rookie) })
        const sent = room.latest.selection?.requestId
        await act(async () => { await room.latest.confirmSelection() })
        expect(room.latest.selection?.error).toBe('Your active roster would be 1 over the limit of 1. Choose a player to drop.')
        expect(room.latest.selection?.requestId).not.toBe(sent)
        expect(room.latest.picking).toBe(false)
        expect(room.latest.selectionOutcome).toBeNull()
        await act(async () => room.renderer.unmount())
    })

    it('turns a lost reply into the confirmed result once the refreshed board shows the pick', async () => {
        mocks.getState.mockResolvedValue(onClock())
        mocks.getRoster.mockResolvedValueOnce([]).mockResolvedValue([veteran])
        mocks.select.mockRejectedValueOnce(new Error('Network request failed'))
        const room = await mount()
        await act(async () => { await room.latest.beginSelection(rookie) })
        const made = onClock()
        made.picks = [{ ...made.picks[0], player: { id: 'rookie', displayName: 'Rookie', nbaTeam: 'FA', position: 'PG', nbaId: null } }]
        made.nextPick = null
        mocks.getState.mockResolvedValue(made)
        await act(async () => { await room.latest.confirmSelection() })
        expect(room.latest.selection).toBeNull()
        expect(room.latest.selectionOutcome).toMatchObject({ playerName: 'Rookie', overallPick: 2, destination: 'active' })
        await act(async () => room.renderer.unmount())
    })
})
