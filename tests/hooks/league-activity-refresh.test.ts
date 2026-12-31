// @vitest-environment happy-dom
import { boundary, bumpView, held } from '../helpers/screen-view-boundary'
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

// A player profile unmounts League. Activity must return to the same visit's loaded rows, not its first page.
it('keeps the second Activity page on Back and revalidates through it without a short frame', async () => {
    const page = (start: number) => ({ rows: Array.from({ length: 20 }, (_, i) => ({ id: `pickup-${start + i}`,
        playerName: `Player ${start + i}`, teamName: 'Comets', transactionType: 'fa_add',
        occurredAt: new Date(Date.UTC(2026, 9, 27, 12, -start - i)).toISOString() })), offset: start + 20, hasMore: true })
    const frames: number[] = []
    const open = () => renderHook((member: string) => {
        const feed = useLeagueTabResources('league', member, 'history')
        frames.push(feed.transactions.length)
        return feed
    }, { initialProps: 'member' })
    boundary.read.mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(20))
    const start = open()
    await waitFor(() => expect(start.result.current.activityHasMore).toBe(true))
    await act(async () => { await start.result.current.loadMoreActivity() })
    expect(start.result.current.transactions).toHaveLength(40)
    start.unmount()
    frames.length = 0
    const back = open()
    try {
        expect(back.result.current.transactions.at(-1)?.id).toBe('pickup-39')
        const next = held<ReturnType<typeof page>>()
        boundary.read.mockResolvedValueOnce(page(0)).mockReturnValueOnce(next.promise)
        await act(async () => { await bumpView() })
        expect(back.result.current.isTabRefreshing).toBe(true)
        const fresh = page(20)
        fresh.rows[19].teamName = 'Owls'
        await act(async () => next.resolve(fresh))
        await waitFor(() => expect(back.result.current.transactions.at(-1)?.teamName).toBe('Owls'))
        expect(new Set(frames)).toEqual(new Set([40]))
        back.rerender('other')
        expect(back.result.current.transactions).toEqual([])
    } finally { back.unmount() }
})

// A visible Load More can be pressed while Activity is checking its first page.
it('honours one queued page against the new Activity cursor, not the pre-refresh rows', async () => {
    const fresh = held<ReturnType<typeof activity>>()
    boundary.read.mockResolvedValueOnce(activity(1, 'Casey Reed')).mockReturnValueOnce(fresh.promise)
        .mockResolvedValueOnce(activity(3, 'Jordan Park'))
    const { result, unmount } = renderHook(() => useLeagueTabResources('league', 'member', 'history'))
    try {
        await waitFor(() => expect(result.current.activityHasMore).toBe(true))
        let request!: Promise<void>
        await act(async () => { request = result.current.refreshTab('history') })
        expect(result.current.isTabRefreshing).toBe(true)
        await act(async () => { void result.current.loadMoreActivity(); void result.current.loadMoreActivity() })
        expect(result.current.activityLoadingMore).toBe(true)
        expect(boundary.read).toHaveBeenCalledTimes(2)
        await act(async () => { fresh.resolve({ ...activity(2, 'Alex Moss'), hasMore: true }); await request })
        await waitFor(() => expect(result.current.activityLoadingMore).toBe(false))
        expect(boundary.read.mock.calls.map(([scope]) => scope.params.offset)).toEqual([undefined, undefined, 2])
        expect(result.current.transactions.map(row => row.playerName)).toEqual(['Alex Moss', 'Jordan Park'])
    } finally { unmount() }
})
