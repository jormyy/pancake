// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'

vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/draft', () => ({
    subscribeToDraft: (_id: string, _league: null, _change: () => void, status: (state: string) => void) => status('SUBSCRIBED'),
    unsubscribeFromDraft: async () => undefined,
}))

function room(...names: string[]) {
    return {
        context: { leagueId: 'league', memberId: 'manager', seasonId: 'season', version: boundary.version },
        draft: { id: 'auction', leagueId: 'league', draftType: 'auction', status: 'in_progress', isMock: false },
        currentNominatorMemberId: 'manager', openNomination: null, nominations: [], activeBids: [],
        order: [{ position: 1, memberId: 'manager', teamName: 'Gold' }],
        budgets: [{ memberId: 'manager', teamName: 'Gold', remaining: 200, initialBudget: 200 }],
        searchResults: names.map(name => ({ id: name.toLowerCase(), display_name: name, position: 'PG' })),
    }
}

const names = (controller: ReturnType<typeof useAuctionDraftRoomController>) => controller.searchResults.map(row => row.display_name)
async function mount() {
    const frames: ReturnType<typeof names>[] = []
    const { result } = renderHook(() => {
        const controller = useAuctionDraftRoomController({ draftId: 'auction', memberId: 'manager' })
        if (controller.nominating) frames.push(names(controller))
        return controller
    })
    await act(async () => { await result.current.refresh() })
    expect(result.current.realtimeConnected).toBe(true)
    act(() => result.current.setNominating(true))
    return { result, frames }
}

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    boundary.read.mockResolvedValue(room('Andre Banks', 'Jordan Cole'))
})
afterEach(cleanup)

it('opens and reopens the nomination picker with the room order on its first render, without another read', async () => {
    const { result, frames } = await mount()
    expect(frames[0]).toEqual(['Andre Banks', 'Jordan Cole'])
    act(() => result.current.cancelNominating())
    frames.length = 0
    act(() => result.current.setNominating(true))
    expect(frames[0]).toEqual(['Andre Banks', 'Jordan Cole'])
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(boundary.read).toHaveBeenCalledTimes(1)
})

it('restores the room immediately on clearing a typed query, even when its reply arrives late', async () => {
    const { result } = await mount()
    const late = held<ReturnType<typeof room>>()
    boundary.read.mockReturnValueOnce(late.promise)
    act(() => result.current.setSearchQuery(' Fox '))
    await act(async () => { await vi.advanceTimersByTimeAsync(299) })
    expect(boundary.read).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(boundary.read.mock.calls.at(-1)?.[0].params.query).toBe('Fox')
    act(() => result.current.setSearchQuery(''))
    expect(names(result.current)).toEqual(['Andre Banks', 'Jordan Cole'])
    await act(async () => late.resolve(room('Leon Fox')))
    expect(names(result.current)).toEqual(['Andre Banks', 'Jordan Cole'])
    expect(result.current.searchLoading).toBe(false)
})

it('withdraws the old options on a roster change and uses the replacement room without closing the picker', async () => {
    const { result } = await mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(names(result.current)).toContain('Andre Banks')
    const next = held<ReturnType<typeof room>>()
    boundary.read.mockReturnValueOnce(next.promise)
    act(() => {
        boundary.version = '2'
        boundary.changes = [{ version: '2', topic: 'roster', scope: { tables: ['roster_players'] }, created_at: new Date().toISOString() }]
        for (const notify of boundary.listeners.get('league') ?? []) notify({ version: '2', changes: boundary.changes })
    })
    expect(names(result.current)).toEqual([])
    await act(async () => next.resolve(room('Jordan Cole')))
    expect(names(result.current)).toEqual(['Jordan Cole'])
})
