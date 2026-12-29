// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { trade } from '../helpers/fixtures'
import { tradeHarness, tradePayload } from '../helpers/trade-view-fixture'
import { useTradesFeed } from '@/hooks/use-trades-feed'
import type { TradePage } from '@/hooks/use-trade-view-page'

const feed = tradeHarness()

// An undo can replace the visible offer while a cursor read is in flight. Its result is obsolete, but paging must unlock.
it.each(['success', 'failure'])('can page again after undoing acceptance during a page %s', async outcome => {
    const offer = trade({ status: 'pending', completedAt: null, isMultiTeam: true,
        participants: ['member-a', 'member-b', 'member'].map((memberId, sortOrder) => ({
            memberId, sortOrder, teamName: ['Comets', 'Owls', 'Kings'][sortOrder], isInitiator: sortOrder === 0,
            acceptedAt: sortOrder === 1 ? null : '2026-08-27T02:30:00.000Z',
        })),
    })
    const next = held<ReturnType<typeof tradePayload>>()
    const older = tradePayload(['older'])
    boundary.read.mockResolvedValueOnce({ ...tradePayload([], 'older-offers'), trades: [offer] })
        .mockReturnValueOnce(next.promise).mockResolvedValue(older)
    await feed.render()
    let request!: Promise<void>
    await act(async () => { request = feed.offers.loadMore() })
    expect(feed.offers.loadingMore).toBe(true)
    act(() => feed.offers.clearMyAcceptance(offer.id))
    await act(async () => {
        if (outcome === 'failure') next.reject(new Error('Page unavailable'))
        else next.resolve(older)
        await request
    })
    expect(feed.offers.loadingMore).toBe(false)
    expect(feed.offers.loadMoreError).toBeNull()
    expect(feed.offers.trades.map(row => row.id)).toEqual([offer.id])
    await act(async () => { await feed.offers.loadMore() })
    expect(feed.offers.trades.map(row => row.id)).toEqual([offer.id, 'older'])
    expect(feed.offers.trades[0].participants[2].acceptedAt).toBeNull()
})

it('keeps the paged sent offer on a profile round trip, but not under another member', async () => {
    const visit: { page?: TradePage } = {}
    boundary.read.mockImplementation(async ({ params }) => params?.cursor ? tradePayload(['sent']) : tradePayload(['new'], 'more'))
    const open = (member: string) => renderHook(() => useTradesFeed(member, 'league', true, { accountId: 'account', visit }))
    const first = open('member')
    await waitFor(() => expect(first.result.current.hasMore).toBe(true))
    await act(async () => { await first.result.current.loadMore() })
    first.unmount()
    const back = open('member')
    expect(back.result.current.trades.map(row => row.id)).toEqual(['new', 'sent'])
    back.unmount()
    const other = open('other')
    expect(other.result.current.trades.some(row => row.id === 'sent')).toBe(false)
    other.unmount()
})
