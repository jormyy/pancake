// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ScreenScope } from '@/lib/cache/screen-cache'
import { trade } from '../../helpers/fixtures'

const offers: ScreenScope = {
    screen: 'trades', accountId: 'manager', leagueId: 'league', memberId: 'member-b',
    params: { tab: 'offers', offerDecisions: true, limit: 10 },
}
const context = { leagueId: 'league', memberId: 'member-b', seasonId: 'current', pendingIncomingCount: 0 }
const empty = { context, trades: [], hasMore: false }
const incoming = {
    context: { ...context, pendingIncomingCount: 1, pendingIncomingExpiries: ['2026-08-30T00:00:00Z'] },
    trades: [trade({ status: 'pending', completedAt: null, expiresAt: '2026-08-30T00:00:00Z' })], hasMore: false,
}

function fullStorage() {
    const full = new Proxy(window.localStorage, {
        get(storage, method) {
            if (method === 'setItem') return () => { throw new DOMException('Storage is full', 'QuotaExceededError') }
            return Reflect.get(storage, method)
        },
    })
    return vi.spyOn(window, 'localStorage', 'get').mockReturnValue(full)
}

afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
})

// A larger Offers response can fail to replace a saved all-clear. Reload must not revive it or drop a queued bid.
it('keeps a bid through a failed screen save, then restores only the recovered account’s offers', async () => {
    const { setSessionOwner } = await import('@/lib/session-cache-registry')
    setSessionOwner(offers.accountId)
    const { queueMutation } = await import('@/lib/cache/mutation-queue')
    const claimId = '10000000-0000-4000-8000-000000000001'
    const bid = {
        accountId: offers.accountId, leagueId: context.leagueId, memberId: context.memberId,
        rowIds: [claimId], path: `/waivers/claims/${claimId}/bid`, body: JSON.stringify({ memberId: context.memberId, bidAmount: 17 }),
    }
    void queueMutation(bid)
    const cache = await import('@/lib/cache/screen-cache')
    cache.saveScreenView(offers, empty, '34')
    const quota = fullStorage()
    cache.saveScreenView(offers, incoming, '35')
    expect(cache.cachedScreenView(offers)?.value).toEqual(incoming)
    quota.mockRestore()
    vi.resetModules()
    const session = await import('@/lib/session-cache-registry')
    session.setSessionOwner(offers.accountId)
    const reloaded = await import('@/lib/cache/screen-cache')
    const { pendingMutations } = await import('@/lib/cache/mutation-queue')
    expect(pendingMutations(offers.accountId)).toMatchObject([{ ...bid, status: 'pending' }])
    expect(reloaded.cachedScreenView(offers)).toBeUndefined()
    expect(reloaded.latestScreenContext(offers.accountId, context.leagueId)).toBeUndefined()
    reloaded.saveScreenView(offers, incoming, '35')
    vi.resetModules()
    const recovered = await import('@/lib/cache/screen-cache')
    expect(recovered.cachedScreenView({ ...offers, accountId: 'other-manager' })).toBeUndefined()
    expect(recovered.cachedScreenView(offers)?.value).toEqual(incoming)
})

const day = (index: number): ScreenScope => ({
    ...offers, screen: 'lineup', params: { date: new Date(Date.UTC(2026, 9, 27 + index)).toISOString().slice(0, 10) },
})

// Without a complete disk index, counting only successful writes left every visited day in memory under quota pressure.
it('applies the 48-screen limit to in-memory lineup days even when no save fits on disk', async () => {
    const { cachedScreenView, saveScreenView } = await import('@/lib/cache/screen-cache')
    fullStorage()
    for (let i = 0; i <= 48; i++) saveScreenView(day(i), { context, selectedDate: day(i).params?.date, games: [] }, '35')
    expect(cachedScreenView(day(0))).toBeUndefined()
    expect(cachedScreenView(day(1))?.value).toMatchObject({ selectedDate: '2026-10-28' })
    expect(cachedScreenView(day(48))?.value).toMatchObject({ selectedDate: '2026-12-14' })
})

// A manager reading Offers should keep the same row and scroll position when background saves exceed the budget.
it('evicts the oldest inactive day instead of the displayed screen when storage is full', async () => {
    const { cachedScreenView, saveScreenView, latestScreenContext } = await import('@/lib/cache/screen-cache')
    const { useScreenView } = await import('@/hooks/use-screen-view')
    const page = { ...incoming, trades: Array.from({ length: 10 }, (_, i) => trade({
        ...incoming.trades[0], id: `offer-${i}`, proposerTeamName: `Team ${i + 1}`,
    })) }
    fullStorage()
    expect(latestScreenContext(offers.accountId, context.leagueId)).toBeUndefined()
    saveScreenView(offers, page, '35')
    function Offers() {
        const { data } = useScreenView<typeof page>(offers, true, { autoLoad: false })
        return data && createElement('section', null, data.trades.map(row => createElement('p', { key: row.id }, row.proposerTeamName)))
    }
    const view = render(createElement(Offers))
    try {
        const row = view.getByText('Team 5')
        const panel = row.closest('section')!
        panel.scrollTop = 128
        act(() => {
            for (let i = 0; i < 48; i++) saveScreenView(day(i), { context, selectedDate: day(i).params?.date, games: [] }, '35')
        })
        view.rerender(createElement(Offers))
        expect(view.getByText('Team 5')).toBe(row)
        expect(panel.scrollTop).toBe(128)
        expect(cachedScreenView(offers)?.value).toEqual(page)
        expect(cachedScreenView(day(0))).toBeUndefined()
    } finally { view.unmount() }
})

// A failed invalidation must not let a reload see an unchanged version as proof of freshness.
it('discards every invalidated disk copy when dirty flags cannot be persisted', async () => {
    const { saveScreenView } = await import('@/lib/cache/screen-cache')
    for (const index of [0, 1, 2]) saveScreenView(day(index), { context, selectedDate: day(index).params?.date, games: [] }, '35')
    vi.resetModules()
    const cache = await import('@/lib/cache/screen-cache')
    const quota = fullStorage()
    expect(cache.cachedScreenView(day(0))).toBeDefined()
    cache.invalidateScreenViews(context.leagueId)
    expect(cache.cachedScreenView(day(0))?.dirty).toBe(true)
    quota.mockRestore()
    vi.resetModules()
    const { cachedScreenView } = await import('@/lib/cache/screen-cache')
    for (const index of [0, 1, 2]) expect(cachedScreenView(day(index))).toBeUndefined()
})

// A reload hydrates previously saved days lazily, even after newer days have started accumulating only in memory.
it('counts saved and memory-only days together when storage fills between visits', async () => {
    const { saveScreenView } = await import('@/lib/cache/screen-cache')
    for (let i = 0; i < 48; i++) saveScreenView(day(i), { context, selectedDate: day(i).params?.date, games: [] }, '35')
    vi.resetModules()
    const cache = await import('@/lib/cache/screen-cache')
    fullStorage()
    cache.saveScreenView(day(48), { context, selectedDate: '2026-12-14', games: [] }, '36')
    for (let i = 1; i < 48; i++) expect(cache.cachedScreenView(day(i))).toBeDefined()
    expect(cache.cachedScreenView(day(0))).toBeUndefined()
    expect(cache.cachedScreenView(day(48))?.version).toBe('36')
})

it('reads a screen again when an earlier version saved its cut-off reply as an empty view', async () => {
    const { saveScreenView } = await import('@/lib/cache/screen-cache')
    saveScreenView(day(0), null, '35')
    saveScreenView(day(1), { context, selectedDate: day(1).params?.date, games: [] }, '35')
    vi.resetModules()
    const { cachedScreenView } = await import('@/lib/cache/screen-cache')
    expect(cachedScreenView(day(0))).toBeUndefined()
    expect(cachedScreenView(day(1))).toBeDefined()
})
