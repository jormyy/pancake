// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { searchPayload } from '../helpers/search-view-fixture'
import { usePlayerSearch } from '@/hooks/use-player-search'

// A player profile unmounts Players. Its bookmark can change the Saved read key before Back.
it('projects only the remaining Saved players on the first return render, without authorizing writes from the old page', async () => {
    const watched = ['player070', 'player071', 'player072']
    const remaining = ['player070', 'player072']
    const next = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockResolvedValueOnce(searchPayload(watched)).mockReturnValue(next.promise)
    const paints: string[][] = []
    const open = (includePlayerIds: string[], member = 'member') => renderHook(() => {
        const { results } = usePlayerSearch('league', new Map(), new Set(), member, {
            ownerId: 'account', memoryKey: 'saved', includePlayerIds, defaultAvailability: 'all',
        })
        const ids = results.players.map(row => row.id)
        paints.push(ids)
        return { ids, snapshot: results.isSnapshot, page: results.nextPageKey }
    })
    const first = open(watched)
    await waitFor(() => expect(first.result.current.ids).toEqual(watched))
    first.unmount()
    paints.length = 0
    const back = open(remaining)
    expect(paints[0]).toEqual(remaining)
    expect(back.result.current).toEqual({ ids: remaining, snapshot: true, page: null })
    await act(async () => next.resolve(searchPayload(['player072', 'player070'])))
    await waitFor(() => expect(back.result.current.snapshot).toBe(false))
    expect(back.result.current.ids).toEqual(['player072', 'player070'])
    back.unmount()

    boundary.read.mockReturnValue(held<never>().promise)
    const other = open(remaining, 'other-member')
    expect(other.result.current.ids).toEqual([])
    other.unmount()
    boundary.generation += 1
    const newSession = open(['player070'])
    expect(newSession.result.current.ids).toEqual([])
    newSession.unmount()
})
