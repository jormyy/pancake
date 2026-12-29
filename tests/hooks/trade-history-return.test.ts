// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, bumpView } from '../helpers/screen-view-boundary'
import { tradePayload } from '../helpers/trade-view-fixture'
import { useTradeHistoryFeed } from '@/hooks/use-trade-history-feed'
import type { TradePage } from '@/hooks/use-trade-view-page'
import { saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { openingHistory } from '@/lib/trade-history'

const filters = { ...openingHistory, search: 'jokic' }
const player = (n: number) => saveScreenView(screenScope('player', 'league', 'member', { playerId: `player-${n}` }, 'account'), { player: { id: `player-${n}` } }, '1')

// History must retain the page behind a player visit and keep an open search live even at the screen cache limit.
it.each([0, 48])('restores the search through the loaded cursor on Back with %i other screens saved', async saved => {
    for (let n = 0; n < saved; n++) player(n)
    const newest = Array.from({ length: 10 }, (_, i) => `deal-${11 - i}`)
    boundary.read.mockImplementation(async ({ params }) => params.cursor
        ? { ...tradePayload(['deal-1']), historyCount: 11 } : { ...tradePayload(newest, 'next'), historyCount: 11 })
    const visit: { page?: TradePage } = {}
    const open = () => renderHook(() => useTradeHistoryFeed('member', 'league', true, 'account', filters, visit))
    const first = open()
    await waitFor(() => expect(first.result.current.hasMore).toBe(true))
    await act(async () => { await first.result.current.loadMore() })
    const expected = [...newest, 'deal-1']
    expect(first.result.current.trades.map(row => row.id)).toEqual(expected)
    first.unmount()
    player(1000)
    const back = open()
    expect(back.result.current.trades.map(row => row.id)).toEqual(expected)
    expect(back.result.current.loading).toBe(false)
    back.unmount()
})

it.each([0, 48])('refreshes the open search after a trade change with %i other screens saved', async saved => {
    for (let n = 0; n < saved; n++) player(n)
    boundary.read.mockResolvedValue({ ...tradePayload(['first']), historyCount: 1 })
    const { result, unmount } = renderHook(() => useTradeHistoryFeed('member', 'league', true, 'account', filters))
    await waitFor(() => expect(result.current.trades.map(row => row.id)).toEqual(['first']))
    boundary.read.mockResolvedValue({ ...tradePayload(['new', 'first']), historyCount: 2 })
    await act(async () => { await bumpView('league', 'trade') })
    await waitFor(() => expect(result.current.trades.map(row => row.id)).toEqual(['new', 'first']))
    unmount()
})
