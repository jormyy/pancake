// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it } from 'vitest'
import { latestScreenContext, readScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { TradesView } from '@/lib/cache/view-types'
import { boundary, held } from '../helpers/screen-view-boundary'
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

// Before activation the database can page by pending status even after every visible deadline passes.
it.each([false, true])('reaches the eleventh legacy offer after a filtered page, retry=%s', async retry => {
    const context = { leagueId: 'league', memberId: 'member', pendingIncomingCount: 11 }
    const expired = Array.from({ length: 10 }, (_, i) => ({ ...offer, id: `expired-${i}`, expiresAt: new Date(Date.now() - 60_000).toISOString() }))
    boundary.read.mockResolvedValueOnce({ context, trades: expired, hasMore: true, nextCursor: { token: 'after-ten' } })
    if (retry) boundary.read.mockRejectedValueOnce(new Error('Unavailable page'))
    boundary.read.mockResolvedValueOnce({ context, trades: [offer], hasMore: false, nextCursor: null })
    await feed.render()
    if (retry) {
        expect(feed.offers.loadMoreError).toBe('Unavailable page')
        await act(async () => { await feed.offers.loadMore() })
    }
    expect(feed.offers.trades.at(-1)?.id).toBe('comets')
    expect(feed.offers.offerCounts).toBeUndefined()
    expect(feed.offers.hasMore).toBe(false)
})

// The row, decision total and both badges must agree immediately after the server confirms Undo.
it.each(['first page', 'second page', 'alert'])('keeps one restored reply through a delayed and failed refresh after Undo from the %s', async source => {
    const deadline = new Date(Date.now() + 3_600_000).toISOString()
    const partial = { ...offer, expiresAt: deadline, isMultiTeam: true,
        participants: ['member-a', 'member', 'member-c'].map((memberId, sortOrder) => ({
            memberId, sortOrder, isInitiator: !sortOrder, teamName: ['Owls', 'Kings', 'Comets'][sortOrder],
            acceptedAt: sortOrder === 2 ? null : '2026-08-27T10:00:00Z',
        })) }
    const first = source === 'first page'
    const sent = Array.from({ length: 10 }, (_, i) => ({ ...waiting, id: `sent-${i}` }))
    const context = { leagueId: 'league', memberId: 'member', seasonId: 'current', pendingIncomingCount: 0,
        pendingIncomingExpiries: null, tradeCountAt: '2026-08-27T10:01:00Z' }
    const offerCounts = { ...counts, incoming: 0, waiting: first ? 1 : 11, validUntil: deadline }
    const later = { ...context, tradeCountAt: '2026-08-27T10:02:00Z' }
    const delayed = held<unknown>()
    boundary.read.mockResolvedValueOnce({ context, offerCounts, trades: first ? [partial] : sent,
        hasMore: !first, nextCursor: first ? null : { token: 'after-ten' } })
    if (!first) boundary.read.mockResolvedValueOnce({ ...inbox, trades: [partial], offerCounts, context: later })
    boundary.read.mockReturnValueOnce(delayed.promise)
    await feed.render()
    if (source === 'second page') await act(async () => { await feed.offers.loadMore() })
    const selected = source === 'alert' ? (await readScreenView<TradesView>(screenScope('trades', 'league', 'member',
        { tab: 'offers', offerDecisions: true, offerId: partial.id, limit: 1 }, 'account'))).trades[0]
        : feed.offers.trades.at(-1)!
    let refresh!: Promise<boolean>
    await act(async () => { feed.offers.clearMyAcceptance(selected); refresh = feed.offers.refresh() })
    const check = () => {
        expect(feed.offers.offerCounts).toMatchObject({ incoming: 1, waiting: first ? 0 : 10 })
        expect(latestScreenContext('account', 'league')).toMatchObject({ pendingIncomingCount: 1, pendingIncomingExpiries: [deadline] })
        const restored = feed.offers.trades.filter(row => row.id === partial.id)
        expect(restored).toHaveLength(1)
        expect(restored[0].participants[1].acceptedAt).toBeNull()
    }
    check()
    if (!first) {
        act(() => saveScreenView(screenScope('home', 'league', 'member', {}, 'account'), { context }, '1'))
        check()
    }
    await act(async () => { delayed.reject(new Error('Refresh unavailable')); await refresh })
    expect(feed.offers.error).toBe('Refresh unavailable')
    check()
})
