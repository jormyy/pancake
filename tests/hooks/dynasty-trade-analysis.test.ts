import { setSessionOwner } from '@/lib/session-cache-registry'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDynastyTradeAnalysis } from '@/hooks/use-dynasty-trade-analysis'
import type { TradeEstimateQuote } from '@/lib/trade-estimates'
import { storedDraftYear } from '@/lib/picks'
import { analysedPick } from '@/lib/trade-pick-label'
import { draftStartChange } from '../helpers/league-change-fixtures'

const mocks = vi.hoisted(() => ({ request: vi.fn(), revalue: vi.fn(), view: vi.fn(), change: null as null | ((value: { topic: string; changes?: { topic: string }[] }) => void),
    delay: false, pendingRefresh: null as null | (() => void) }))
vi.mock('@/lib/shared/api', () => ({ apiReadPost: (path: string, body: unknown) => { mocks.view(path, body); return path.endsWith('/revalue') ? mocks.revalue(body).then((revaluation: TradeEstimateQuote) => ({ revaluation })) : mocks.request(body).then((quote: TradeEstimateQuote) => ({ quote })) } }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/contexts/panel-activity', () => ({ usePanelActivity: () => true }))
vi.mock('@/lib/league-changes', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/league-changes')>(),
    deferLeagueRefresh: (fn: () => void) => ({ trigger: () => { if (mocks.delay) mocks.pendingRefresh = fn; else fn() }, cancel: vi.fn() }),
    listenForLeagueChanges: (_league: string, fn: typeof mocks.change) => { mocks.change = fn; return () => { mocks.change = null } },
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: Parameters<typeof useDynastyTradeAnalysis>[0] = {
    enabled: true, leagueId: 'league-a', memberId: 'member-a', scoringSettings: { points: 1 }, teams: 10, faabBudget: 100,
    participants: [], items: [{ kind: 'faab', fromMemberId: 'member-a', toMemberId: 'member-b', faabAmount: 10 }],
}
const quote = (id = 'quote-a', seasonYear = 2042): TradeEstimateQuote => ({
    id, seasonYear, modelVersion: 'test', inputVersion: id, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    analysis: { strategy: 'overall', teams: [], assets: [], sources: [], confidence: 0.5, missingInputs: [], assumptions: [] },
})
let renderer: ReactTestRenderer | undefined
let latest: ReturnType<typeof useDynastyTradeAnalysis>
const observations: ReturnType<typeof useDynastyTradeAnalysis>[] = []
function Probe({ input = base }: { input?: typeof base }) {
    latest = useDynastyTradeAnalysis(input)
    observations.push(latest)
    return null
}
async function render(input = base) {
    await act(async () => {
        if (renderer) renderer.update(React.createElement(Probe, { input }))
        else renderer = create(React.createElement(Probe, { input }))
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}
function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
}
beforeEach(() => {
    setSessionOwner('account')
    vi.useFakeTimers()
    vi.resetAllMocks()
    mocks.delay = false
    mocks.pendingRefresh = null
    observations.length = 0
    mocks.request.mockResolvedValue(quote())
})
afterEach(async () => {
    await act(async () => { renderer?.unmount() })
    renderer = undefined
    vi.useRealTimers()
})

it('hides the previous quote immediately when exact terms change or a new request fails', async () => {
    await render()
    expect(latest.quote?.id).toBe('quote-a')
    mocks.request.mockRejectedValueOnce(new Error('estimate unavailable'))
    observations.length = 0
    await render({ ...base, items: [{ ...base.items[0], kind: 'faab', faabAmount: 20 }] })
    expect(observations.every(result => result.quote === null)).toBe(true)
    expect(latest.error).toBe('estimate unavailable')
    expect(mocks.request).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member-a', leagueId: 'league-a', items: [expect.objectContaining({ faabAmount: 20 })] }))
    await act(async () => { latest.retry() })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(latest.error).toBeNull()
    expect(latest.quote?.id).toBe('quote-a')
    expect(mocks.request).toHaveBeenCalledTimes(3)
    expect(mocks.request).toHaveBeenLastCalledWith(expect.objectContaining({ memberId: 'member-a', leagueId: 'league-a', items: [expect.objectContaining({ faabAmount: 20 })] }))
})

it('preserves explicit missing-data analysis instead of replacing it with zero-valued local assets', async () => {
    const limited = quote('limited')
    limited.analysis.missingInputs = ['dynasty rank']
    mocks.request.mockResolvedValue(limited)
    await render()
    expect(latest.analysis).toEqual(limited.analysis)
    expect(latest.quote?.id).toBe('limited')
})

it('uses the server active season and hides old league data on the first new render', async () => {
    await render()
    expect(latest.seasonYear).toBe(2042)
    const pending = deferred<TradeEstimateQuote>()
    mocks.request.mockReturnValueOnce(pending.promise)
    observations.length = 0
    await render({ ...base, leagueId: 'league-b', memberId: 'member-c' })
    expect(observations.every(result => result.analysis === null && result.seasonYear === null)).toBe(true)
    await act(async () => { pending.resolve(quote('quote-b', 2043)); await pending.promise })
    expect(latest.seasonYear).toBe(2043)
})

it('rejects an older response after an account or league switch', async () => {
    const pending = deferred<TradeEstimateQuote>()
    mocks.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(quote('new'))
    await render()
    await render({ ...base, leagueId: 'league-b', memberId: 'member-c' })
    await act(async () => { pending.resolve(quote('old')); await pending.promise })
    expect(latest.quote?.id).toBe('new')
})

it('refreshes source changes and expiry without changing selected terms', async () => {
    await render()
    mocks.request.mockResolvedValue(quote('refreshed'))
    await act(async () => { mocks.change?.({ topic: 'resources' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(latest.quote?.id).toBe('refreshed')
    await act(async () => { await vi.advanceTimersByTimeAsync(600000) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mocks.request.mock.calls.every(call => JSON.stringify(call[0].items) === JSON.stringify(base.items))).toBe(true)
    expect(mocks.request.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(mocks.view).toHaveBeenLastCalledWith('/trades/estimate', expect.objectContaining({ memberId: 'member-a', items: base.items }))
})

// Setting the league's draft order, or starting its rookie draft, gives a traded pick its real slot, which changes the
// pick's value; that arrives only as a version change for draft rows.
it('quotes again when the league sets its draft order or starts its draft, and not for unrelated versions', async () => {
    await render()
    mocks.request.mockResolvedValue(quote('ordered'))
    await act(async () => { mocks.change?.({ topic: 'version', changes: [{ topic: 'announcement' }] }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mocks.request).toHaveBeenCalledTimes(1)
    expect(latest.quote?.id).toBe('quote-a')
    await act(async () => { mocks.change?.({ topic: 'version', changes: [{ topic: 'draft' }] }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(latest.quote?.id).toBe('ordered')
    mocks.request.mockResolvedValue(quote('started'))
    await act(async () => { mocks.change?.(draftStartChange('3')) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mocks.request).toHaveBeenCalledTimes(3)
    expect(latest.quote?.id).toBe('started')
})

it('rejects a prior input response during the source refresh delay', async () => {
    const old = deferred<TradeEstimateQuote>()
    mocks.request.mockReturnValueOnce(old.promise).mockResolvedValueOnce(quote('updated-source'))
    await render()
    mocks.delay = true
    await act(async () => { mocks.change?.({ topic: 'resources' }) })
    await act(async () => { old.resolve(quote('old-source')); await old.promise })
    expect(latest.quote).toBeNull()
    await act(async () => { mocks.pendingRefresh?.() })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(latest.quote?.id).toBe('updated-source')
})

it('revalues saved terms without exposing a quote that can submit an offer', async () => {
    const current = { ...quote(), tradeId: 'completed-trade' }
    mocks.revalue.mockResolvedValue(current)
    await render({ ...base, tradeId: 'completed-trade' })
    expect(mocks.revalue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ memberId: 'member-a', leagueId: 'league-a' }))
    expect(mocks.request).not.toHaveBeenCalled()
    expect(mocks.view).toHaveBeenCalledWith('/trades/completed-trade/revalue', { memberId: 'member-a', leagueId: 'league-a' })
    expect(latest.analysis).toEqual(current.analysis)
    expect(latest.calculatedAt).toBe(current.createdAt)
    expect(latest.quote).toBeNull()
})

it('rejects a historical response after switching to editable terms', async () => {
    const previous = deferred<TradeEstimateQuote & { tradeId: string }>()
    mocks.revalue.mockReturnValue(previous.promise)
    await render({ ...base, tradeId: 'completed-trade' })
    await render(base)
    await act(async () => { previous.resolve({ ...quote('old'), tradeId: 'completed-trade' }); await previous.promise })
    expect(latest.quote?.id).toBe('quote-a')
})

// The ask covers every pick, so the trade analysis names each pick with its slot rather than the valuation service's bare label.
it('labels each analysed pick with its slot, and the draft order slot once it is set', async () => {
    const pick = (pickId: string, slots: { projectedSlot: number; draftSlot?: number }) => ({ kind: 'pick' as const, pickId, seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'A', ...slots })
    const valued = (assetId: string, label: string) => ({ kind: 'pick' as const, assetId, label, values: { overall: 619, contend: 619, rebuild: 619 },
        ranges: {}, components: { production: 0, projection: 0, market: 705, age: 0, healthMultiplier: 1, movementMultiplier: 1, replacement: 0, rosterSlot: 0, package: 0, shortTermPoints: 0, longTermValue: 705 }, sources: [], confidence: 0.7, missingInputs: [], assumptions: [] })
    const analysed = quote()
    analysed.analysis.assets = [valued('projected', '2028 Round 1 · A'), valued('ordered', '2028 Round 1 · A'), valued('elsewhere', '2029 Round 2 · B')]
    mocks.request.mockResolvedValue(analysed)
    const picks = [pick('projected', { projectedSlot: 4 }), pick('ordered', { projectedSlot: 4, draftSlot: 7 })]
    await render({ ...base,
        participants: [{ memberId: 'member-a', destinationIds: ['member-b'], defaultDestinationId: 'member-b', roster: [], picks,
            selectedPlayerIds: new Set<string>(), selectedPickIds: new Set(['projected', 'ordered']), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {} }],
        items: picks.map(({ pickId }) => ({ kind: 'pick' as const, pickId, fromMemberId: 'member-a', toMemberId: 'member-b' })) })
    expect(latest.analysis?.assets.map(asset => asset.label)).toEqual(['2028 Round 1 (proj.\u00a01.04) · A', '2028 Round 1 (1.07) · A', '2029 Round 2 · B'])
    expect(latest.analysis?.assets.map(analysedPick)).toEqual([
        { seasonYear: 2028, round: 1, originalTeamName: 'A', projectedSlot: 4, draftSlot: undefined },
        { seasonYear: 2028, round: 1, originalTeamName: 'A', projectedSlot: 4, draftSlot: 7 },
        null,
    ])
})

// The ask: the slot changes as each day's projection refreshes, and the real slot replaces it once the draft order is set.
// A pick no team can send any more is read by ID, and that read replaces the saved trade copy too.
it('relabels analysed picks from the newest pick data without a new quote, preferring a participant\'s read over the saved trade copy', async () => {
    const pick = (pickId: string, slots: { projectedSlot: number; draftSlot?: number }) => ({ kind: 'pick' as const, pickId, seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'A', ...slots })
    const valued = (assetId: string) => ({ kind: 'pick' as const, assetId, label: '2028 Round 1 · A', values: { overall: 619, contend: 619, rebuild: 619 },
        ranges: {}, components: { production: 0, projection: 0, market: 705, age: 0, healthMultiplier: 1, movementMultiplier: 1, replacement: 0, rosterSlot: 0, package: 0, shortTermPoints: 0, longTermValue: 705 }, sources: [], confidence: 0.7, missingInputs: [], assumptions: [] })
    const revalued = { ...quote(), tradeId: 'completed-trade' }
    revalued.analysis.assets = [valued('held'), valued('moved')]
    mocks.revalue.mockResolvedValue(revalued)
    const input = (held: { projectedSlot: number; draftSlot?: number }, moved?: { projectedSlot: number; draftSlot?: number }) => ({ ...base, tradeId: 'completed-trade',
        historicalPicks: [pick('held', { projectedSlot: 9 }), pick('moved', { projectedSlot: 8 })],
        participants: [{ memberId: 'member-a', destinationIds: ['member-b'], defaultDestinationId: 'member-b', roster: [], picks: [pick('held', held)],
            unavailablePicks: moved ? [pick('moved', moved)] : [],
            selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {} }] })
    const labels = () => latest.analysis?.assets.map(asset => asset.label)
    await render(input({ projectedSlot: 4 }))
    expect(labels()).toEqual(['2028 Round 1 (proj.\u00a01.04) · A', '2028 Round 1 (proj.\u00a01.08) · A'])
    const first = latest.analysis
    await render(input({ projectedSlot: 4 }))
    expect(latest.analysis).toBe(first)
    await render(input({ projectedSlot: 2 }))
    expect(labels()).toEqual(['2028 Round 1 (proj.\u00a01.02) · A', '2028 Round 1 (proj.\u00a01.08) · A'])
    await render(input({ projectedSlot: 2, draftSlot: 6 }))
    expect(labels()).toEqual(['2028 Round 1 (1.06) · A', '2028 Round 1 (proj.\u00a01.08) · A'])
    await render(input({ projectedSlot: 2, draftSlot: 6 }, { projectedSlot: 3, draftSlot: 1 }))
    expect(labels()).toEqual(['2028 Round 1 (1.06) · A', '2028 Round 1 (1.01) · A'])
    expect(mocks.revalue).toHaveBeenCalledOnce()
    expect(latest.analysis?.teams).toBe(revalued.analysis.teams)
})
