// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { useTradesFeed } from '@/hooks/use-trades-feed'
import type { TradePage } from '@/hooks/use-trade-view-page'
import { settleBackground } from '../helpers/frames'
import { trade } from '../helpers/fixtures'

const replies = Array.from({ length: 11 }, (_, i) => trade({ id: `offer-${i}`, status: 'pending', completedAt: null,
    proposerMemberId: `owner-${i}`, recipientMemberId: 'member' }))
const first = { trades: replies.slice(0, 10), hasMore: true, nextCursor: { token: 'after-ten' },
    offerCounts: { incoming: 11, waiting: 0, vetoes: 0, review: 0, fixes: 0, validUntil: null } }
const last = { ...first, trades: replies.slice(10), nextCursor: null, hasMore: false }

// Showing only the first ten while validating a paged inbox displaces the eleventh reply on Back or reconnect.
it.each(['Back', 'reconnect'])('keeps every reply until its refreshed cursor settles on %s', async source => {
    const visit: { page?: TradePage } = {}
    const frames: string[][] = []
    const open = () => renderHook(() => {
        const feed = useTradesFeed('member', 'league', boundary.online, { visit })
        frames.push(feed.trades.map(row => row.id))
        return feed
    })
    const tail = held<typeof last>()
    boundary.read.mockResolvedValueOnce(first).mockResolvedValueOnce(last).mockResolvedValueOnce(first).mockReturnValueOnce(tail.promise)
    let screen = open()
    try {
        await waitFor(() => expect(screen.result.current.hasMore).toBe(true))
        await act(async () => { await screen.result.current.loadMore() })
        const ids = replies.map(row => row.id)
        expect(frames.at(-1)).toEqual(ids)
        frames.length = 0
        if (source === 'Back') {
            screen.unmount()
            screen = open()
        } else {
            boundary.online = false
            screen.rerender()
            boundary.online = true
            screen.rerender()
        }
        await settleBackground()
        expect(frames.every(frame => frame.length === 11)).toBe(true)
        expect(screen.result.current.isSnapshot).toBe(true)
        if (source === 'reconnect') {
            await act(async () => tail.reject(new Error('Replies unavailable')))
            expect(screen.result.current.error).toBe('Replies unavailable')
            expect(screen.result.current.isSnapshot).toBe(true)
            expect(frames.at(-1)).toEqual(ids)
            boundary.read.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...last, trades: [{ ...replies[10], version: 2 }] })
            await act(async () => { await screen.result.current.refresh() })
        } else {
            await act(async () => tail.resolve({ ...last, trades: [{ ...replies[10], version: 2 }] }))
        }
        await waitFor(() => expect(screen.result.current.trades.at(-1)?.version).toBe(2))
        expect(screen.result.current.isSnapshot).toBe(false)
        expect(frames.some(frame => frame.join() !== ids.join())).toBe(false)
        boundary.read.mockResolvedValueOnce({ ...last, trades: first.trades, offerCounts: { ...first.offerCounts, incoming: 10 } })
        await act(async () => { await screen.result.current.refresh() })
        expect(screen.result.current.trades.map(row => row.id)).toEqual(ids.slice(0, 10))
    } finally { screen.unmount() }
})
