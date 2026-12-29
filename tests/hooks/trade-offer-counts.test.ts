// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary } from '../helpers/screen-view-boundary'
import { trade } from '../helpers/fixtures'
import { tradeHarness } from '../helpers/trade-view-fixture'

const feed = tradeHarness()
const offer = trade({ id: 'comets', recipientMemberId: 'member', status: 'pending', completedAt: null })
const waiting = trade({ id: 'owls', proposerMemberId: 'member', status: 'pending', completedAt: null })
const counts = { incoming: 1, waiting: 1, vetoes: 0, fixes: 0, review: 0, validUntil: null }
const inbox = { trades: [offer, waiting], hasMore: false, nextCursor: null, offerCounts: counts }

// Offers must never combine decisions from before a reply with a page from after it.
it('restarts at the first page when an answered offer changes the cursor groups', async () => {
    const answered = { ...inbox, trades: [waiting], offerCounts: { ...counts, incoming: 0 } }
    boundary.read.mockResolvedValueOnce({ ...inbox, trades: [offer], hasMore: true, nextCursor: { token: 'incoming' } })
        .mockResolvedValueOnce(answered).mockResolvedValueOnce(answered)
    await feed.render()
    await act(async () => { await feed.offers.loadMore() })
    expect(feed.offers.trades.map(item => item.id)).toEqual(['owls'])
    expect(feed.offers.offerCounts?.incoming).toBe(0)
    expect(feed.offers.hasMore).toBe(false)
})

// An expiry or response need not change a cached version before the manager returns to Offers.
it('keeps saved replies after a failed return, then replaces them on retry', async () => {
    boundary.read.mockResolvedValueOnce(inbox).mockRejectedValueOnce(new Error('Trades unavailable'))
        .mockResolvedValueOnce({ ...inbox, trades: [waiting], offerCounts: { ...counts, incoming: 0 } })
    await feed.render()
    await feed.render({ tab: 'away' })
    await feed.render()
    expect(feed.offers.error).toBe('Trades unavailable')
    expect(feed.offers.isSnapshot).toBe(true)
    expect(feed.offers.trades.map(item => item.id)).toEqual(['comets', 'owls'])
    expect(feed.offers.offerCounts?.incoming).toBe(1)
    await act(async () => { await feed.offers.refresh() })
    expect(feed.offers.isSnapshot).toBe(false)
    expect(feed.offers.offerCounts?.incoming).toBe(0)
    expect(feed.offers.trades.map(item => item.id)).toEqual(['owls'])
})
