// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { settleBackground } from '../helpers/frames'
import { trade } from '../helpers/fixtures'
import { useTradesFeed } from '@/hooks/use-trades-feed'

// A retained inbox must not flip every decision to a saved snapshot between two successful reads.
it.each([
    { count: 11, edited: false },
    { count: 101, edited: false },
    { count: 101, edited: true },
])('rechecks $count replies without a partial frame and blocks superseded terms (edited: $edited)', async ({ count, edited }) => {
    const replies = Array.from({ length: count }, (_, index) => trade({ id: `reply-${index}`, status: 'pending',
        completedAt: null, recipientMemberId: 'member', proposerFaabAmount: 5 }))
    const page = (start: number, limit: number) => ({
        trades: replies.slice(start, start + limit), hasMore: start + limit < count,
        nextCursor: start + limit < count ? { token: `after-${start + limit}` } : null,
        offerCounts: { incoming: count, waiting: 0, vetoes: 0, review: 0, fixes: 0, validUntil: null },
    })
    const tail = held<void>()
    let checking = false
    boundary.read.mockImplementation(async ({ params }) => {
        const start = Number(String(params.cursor ?? 'after-0').split('-')[1])
        if (checking && start) await tail.promise
        return page(start, Number(params.limit))
    })
    const frames: { rows: number; blocked: boolean }[] = []
    const screen = renderHook(() => {
        const offers = useTradesFeed('member', 'league')
        if (checking) frames.push({ rows: offers.trades.length, blocked: offers.isSnapshot })
        return offers
    })
    try {
        await waitFor(() => expect(screen.result.current.hasMore).toBe(true))
        for (let offset = 10; offset < count; offset += 10) await act(async () => screen.result.current.loadMore())
        expect(screen.result.current.trades).toHaveLength(count)
        expect(screen.result.current.isSnapshot).toBe(false)
        boundary.focused = false
        screen.rerender()
        boundary.read.mockClear()
        if (edited) replies[0] = { ...replies[0], version: 2, proposerFaabAmount: 7 }
        checking = true
        boundary.focused = true
        screen.rerender()
        await settleBackground()
        expect(boundary.read.mock.calls[0][0].params.limit).toBe(Math.min(99, count))
        if (count > 99) {
            expect(boundary.read.mock.calls[1][0].params.cursor).toBe('after-99')
            expect(screen.result.current.refreshing).toBe(true)
            expect(screen.result.current.isSnapshot).toBe(edited)
            expect(screen.result.current.trades[0].version).toBe(1)
        }
        await act(async () => tail.resolve())
        await waitFor(() => expect(screen.result.current.refreshing).toBe(false))
        expect(screen.result.current.trades[0].proposerFaabAmount).toBe(edited ? 7 : 5)
        expect(screen.result.current.isSnapshot).toBe(false)
        expect(boundary.read.mock.calls.every(([request]) => Number(request.params.limit) <= 99)).toBe(true)
        expect(frames.every(frame => frame.rows === count)).toBe(true)
        if (!edited) expect(frames.some(frame => frame.blocked)).toBe(false)
        if (count === 11) {
            expect(boundary.read).toHaveBeenCalledTimes(1)
            replies[10] = { ...replies[10], version: 2, proposerFaabAmount: 3 }
            await act(async () => { await screen.result.current.refresh() })
            expect(screen.result.current.trades[10].proposerFaabAmount).toBe(3)
        }
    } finally { screen.unmount() }
})
