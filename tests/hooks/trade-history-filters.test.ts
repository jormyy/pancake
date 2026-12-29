// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { tradePayload } from '../helpers/trade-view-fixture'
import { useTradeHistoryFeed } from '@/hooks/use-trade-history-feed'

// A History search or filter change must not inherit a later page, error or count from an earlier selection.
it('scopes History requests and cursor replies to the visible filters, including a return to the same search', async () => {
    const participant = { statuses: ['rejected' as const], mine: true, search: 'Jokić' }
    const opening = { statuses: ['completed' as const, 'accepted' as const], mine: false, search: '' }
    const old = held<ReturnType<typeof tradePayload>>()
    boundary.read.mockResolvedValueOnce({ ...tradePayload(['settled'], 'older'), historyCount: 11 })
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce({ ...tradePayload(['declined']), historyCount: 1 })
    const { result, rerender, unmount } = renderHook(filters => useTradeHistoryFeed('member', 'league', true, 'account', filters), { initialProps: undefined as typeof participant | typeof opening | undefined })
    await waitFor(() => expect(result.current.trades.map(row => row.id)).toEqual(['settled']))
    let pending!: Promise<void>
    await act(async () => { pending = result.current.loadMore(); await result.current.loadMore() })
    rerender(participant)
    await waitFor(() => expect(result.current.trades.map(row => row.id)).toEqual(['declined']))
    expect(result.current.count).toBe(1)
    expect(boundary.read.mock.calls.map(([request]) => request.params)).toMatchObject([
        { ...opening, tab: 'history', limit: 10 }, { ...opening, cursor: 'older' }, participant,
    ])
    rerender(opening)
    await act(async () => { old.reject(new Error('Old page failed')); await pending })
    expect(result.current.trades.map(row => row.id)).toEqual(['settled'])
    expect(result.current.count).toBe(11)
    expect(result.current.error).toBeNull()
    unmount()
})
