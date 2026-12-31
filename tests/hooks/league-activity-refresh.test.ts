// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useLeagueTabResources } from '@/hooks/use-league-tab-resources'

function activity(offset: number, name: string) {
    return {
        rows: [{ id: `pickup-${offset}`, transactionType: 'fa_add', playerName: name, teamName: 'Comets',
            occurredAt: `2026-10-27T12:0${4 - offset}:00Z` }],
        offset, hasMore: offset < 2,
    }
}

// A failed pull refresh used to leave Load More disabled because the cancelled page no longer owned its loading flag.
it.each(['before', 'after'])('can load more when an obsolete page settles %s the retry after a failed refresh', async order => {
    const old = held<ReturnType<typeof activity>>()
    boundary.read.mockResolvedValueOnce(activity(1, 'Casey Reed')).mockReturnValueOnce(old.promise)
        .mockRejectedValueOnce(new Error('Activity unavailable')).mockResolvedValueOnce(activity(2, 'Jordan Park'))
    const { result, unmount } = renderHook(() => useLeagueTabResources('league', 'member', 'history'))
    try {
        await waitFor(() => expect(result.current.activityHasMore).toBe(true))
        let pending!: Promise<void>
        await act(async () => { pending = result.current.loadMoreActivity() })
        expect(result.current.activityLoadingMore).toBe(true)
        await act(async () => { await result.current.refreshTab('history') })
        expect(result.current.tabError).toBe('Activity unavailable')
        const settle = () => act(async () => { old.resolve(activity(2, 'Alex Moss')); await pending })
        if (order === 'before') await settle()
        expect(result.current.activityLoadingMore).toBe(false)
        expect(result.current.transactions.map(row => row.playerName)).toEqual(['Casey Reed'])
        await act(async () => { await result.current.loadMoreActivity() })
        if (order === 'after') await settle()
        expect(result.current.transactions.map(row => row.playerName)).toEqual(['Casey Reed', 'Jordan Park'])
        expect(result.current.activityHasMore).toBe(false)
    } finally { unmount() }
})
