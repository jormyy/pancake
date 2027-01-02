// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Trade, TradePickItem } from '@/lib/trades'
import { trade } from '../../helpers/fixtures'
import { analyzeDynastyTrade } from '@/core/src/dynasty/tradeScoring'
import TradeAnalyzer from '@/components/trades/TradeAnalyzer'
import { storedDraftYear } from '@/lib/picks'
import { getLeagueMembers } from '@/lib/league'

const saved = vi.hoisted(() => new Map<string, unknown>())
const request = vi.hoisted(() => vi.fn())
const state = vi.hoisted(() => ({ online: true }))
const composer = vi.hoisted(() => ({
    participantIds: ['me', 'them'], participantRosters: {}, participantViews: [] as { memberId: string; picks: TradePickItem[] }[], assetsReady: true, selectedAssetsAvailable: false,
    selectedParticipantIds: new Set(), buildMultiTeamItems: () => [{ kind: 'pick', pickId: 'r2-2030', fromMemberId: 'me', toMemberId: 'them' }], reset: () => {},
    setParticipantIds: () => {}, prefillFromTrade: () => {}, participantName: () => 'My team', retry: () => {}, rosterError: null,
}))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 12, usableWidth: 402 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/player/PlayerRowContent', () => ({ PlayerRowContent: ({ name }: { name: string }) => React.createElement('span', {}, name) }))
vi.mock('@/contexts/league-context', async () => { return ({ useLeagueContext: () => ({ current: { id: 'me', team_name: 'My team' }, currentLeague: { id: 'league' } }) }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/hooks/use-multi-team-trade-composer', () => ({ useMultiTeamTradeComposer: () => composer }))
vi.mock('@/lib/shared/api', () => ({ apiReadPost: request }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/contexts/panel-activity', () => ({ usePanelActivity: () => true }))
vi.mock('@/lib/league-changes', () => ({ deferLeagueRefresh: () => ({ trigger: vi.fn(), cancel: vi.fn() }), listenForLeagueChanges: () => () => {} }))
vi.mock('@/lib/league', async () => { return ({ getLeagueMembers: vi.fn(async () => [{ id: 'them', team_name: 'Their team' }]), isTradingClosed: () => false }) })
vi.mock('@/lib/dynasty-decisions', () => ({
    dynastyAnalyzerLatestScopeCacheKey: () => 'scope',
    dynastyAnalyzerSnapshotCacheKey: () => 'snapshot', dynastyAnalyzerRouteSignature: (items: unknown[]) => items.length ? 'selected-route' : '', dynastyScoringSignature: () => '',
}))
vi.mock('@/lib/persistent-cache', () => ({
    readPersistentCache: (key: string) => saved.get(key) ?? null,
    writePersistentCache: (key: string, value: unknown) => saved.set(key, JSON.parse(JSON.stringify(value))),
}))
vi.mock('@/lib/trade-analyzer-session', () => ({ saveTradeAnalyzerDraft: vi.fn() }))



let renderer: RenderResult | undefined
beforeEach(() => { saved.clear(); state.online = true; composer.assetsReady = true; vi.useFakeTimers(); request.mockReset() })
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers() })

// History can return null for a completed trade with neither a published value nor a recorded quote.
it.each(['missing', 'rejected'])('offers a retry instead of live values after a %s revaluation', async outcome => {
    const pick = {
        kind: 'pick', pickId: 'r2-2030', round: 2, seasonYear: storedDraftYear(2030),
        originalTeamName: 'My team', fromMemberId: 'me', toMemberId: 'them',
    } as const
    const prefillTrade = trade({ id: 'history', routedItems: [pick] })
    const analysis = analyzeDynastyTrade({ leagueId: 'league', seasonYear: 2027, scoringSettings: {} }, 'overall', [{
        fromMemberId: pick.fromMemberId, toMemberId: pick.toMemberId,
        asset: {
            kind: 'pick', id: pick.pickId, label: '2030 Round 2 · My team', round: pick.round, seasonYear: 2030,
            teams: 10, slot: null, valueBands: { early: 500, mid: 400, late: 300 },
        },
    }])
    if (outcome === 'missing') request.mockResolvedValueOnce({ revaluation: null })
    else request.mockRejectedValueOnce(new Error('Trade inputs changed. Retry.'))
    request.mockResolvedValueOnce({ revaluation: {
        tradeId: prefillTrade.id, analysis, seasonYear: 2027, expiresAt: new Date(Date.now() + 600000).toISOString(),
    } })

    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade })) })
    const text = () => renderer!.baseElement.textContent ?? ''
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(text()).toContain(outcome === 'missing' ? 'Trade estimate unavailable' : 'Trade inputs changed')
    expect(text()).not.toMatch(/Valued with current inputs|Updating values/)
    expect(text()).toContain('Retry')
    const retry = renderer!.baseElement.querySelector<HTMLElement>('button')!
    await act(async () => fireEvent.click(retry))
    expect(text()).toContain('Updating values')
    expect(text()).not.toContain('Valued with current inputs')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(text()).toContain('Valued with current inputs')
    expect(text()).toContain('2030 Round 2 · My team')
    expect(text()).not.toMatch(/retry|unavailable|Updating values/i)
})

it('does not report values as updating when the league teams could not load', async () => {
    composer.assetsReady = false
    vi.mocked(getLeagueMembers).mockRejectedValueOnce(new Error('Failed to fetch'))
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: trade({ id: 'history' }) })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(renderer!.getByRole('alert').textContent).toContain('Could not load league teams.')
    expect(renderer!.baseElement.textContent).not.toContain('Updating values…')
})

it('orders metadata-free server assets from historical picks and saves the result', async () => {
    const picks = [
        { kind: 'pick', id: 'r2-2030', label: '2030 Round 2 · My team', round: 2, seasonYear: 2030, teams: 10 },
        { kind: 'pick', id: 'r1-2031', label: '2031 Round 1 · My team', round: 1, seasonYear: 2031, teams: 10 },
        { kind: 'pick', id: 'r1-2029', label: '2029 Round 1 · My team', round: 1, seasonYear: 2029, teams: 10 },
    ] as const
    const analysis = analyzeDynastyTrade({ leagueId: 'league', seasonYear: 2027, scoringSettings: {} }, 'overall', picks.map(asset => ({
        fromMemberId: 'me', toMemberId: 'them', asset: { ...asset, slot: null, valueBands: { early: 500, mid: 400, late: 300 } },
    })))
    expect(analysis.assets.every(asset => !('round' in asset) && !('seasonYear' in asset))).toBe(true)
    const metadata: TradePickItem[] = picks.map(pick => ({ kind: 'pick', pickId: pick.id, round: pick.round, seasonYear: storedDraftYear(pick.seasonYear), originalTeamName: 'My team' }))
    composer.participantViews = [{ memberId: 'me', picks: [] }, { memberId: 'them', picks: [] }]
    const prefillTrade: Trade = trade({ id: 'history', routedItems: metadata.map(pick => ({ ...pick, fromMemberId: 'me', toMemberId: 'them' })) })
    const value = { id: 'quote', analysis, seasonYear: 2027, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString() }
    request.mockResolvedValue({ revaluation: { ...value, tradeId: 'history' } })
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    const shown = (node: HTMLElement): string => node.textContent ?? ''
    const labels = () => textHosts(renderer!.baseElement).flatMap(node => /Round/.test(shown(node)) ? [shown(node)] : [])
    expect(labels()).toEqual(['2029 Round 1 · My team', '2030 Round 2 · My team', '2031 Round 1 · My team'])
    const snapshot = saved.get('snapshot') as { analysis: typeof analysis }
    expect(snapshot.analysis.assets).toEqual(analysis.assets.map((asset, index) => ({ ...asset, round: picks[index].round, seasonYear: picks[index].seasonYear, originalTeamName: 'My team' })))
    expect(snapshot.analysis.teams).toEqual(analysis.teams)
    expect(analysis.assets.every(asset => !('round' in asset) && !('seasonYear' in asset))).toBe(true)
    expect(request.mock.calls[0][0]).toBe('/trades/history/revalue')
    await act(async () => renderer!.unmount())
    state.online = false
    composer.participantViews = []
    composer.assetsReady = false
    request.mockClear()
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade })) })
    expect(labels()).toEqual(['2029 Round 1 · My team', '2030 Round 2 · My team', '2031 Round 1 · My team'])
    expect(saved.get('snapshot')).toEqual(snapshot)
    expect(request).not.toHaveBeenCalled()
})

it('orders an old saved result offline without fetching or rewriting its values', async () => {
    const routes = [
        { kind: 'pick', id: 'second', label: '2030 Round 2 · My team', round: 2, seasonYear: 2030, teams: 10, slot: null, valueBands: { early: 500, mid: 400, late: 300 } },
        { kind: 'player', id: 'missing', label: 'A missing' },
        { kind: 'player', id: 'low', label: 'Low', tradeValue: 100 },
        { kind: 'player', id: 'tie-b', label: 'Tie', tradeValue: 800 },
        { kind: 'player', id: 'high', label: 'High', tradeValue: 900 },
        { kind: 'player', id: 'tie-a', label: 'Tie', tradeValue: 800 },
        { kind: 'player', id: 'zero', label: 'Zero', tradeValue: 0 },
        { kind: 'pick', id: 'first', label: '2031 Round 1 · My team', round: 1, seasonYear: 2031, teams: 10, slot: null, valueBands: { early: 500, mid: 400, late: 300 } },
    ] as const
    const analysis = analyzeDynastyTrade({ leagueId: 'league', seasonYear: 2027, scoringSettings: {} }, 'overall',
        routes.map(asset => ({ fromMemberId: 'me', toMemberId: 'them', asset: asset.kind === 'player'
            ? { age: null, dynastyRank: null, rankMovement: null, healthStatus: null, ...asset } : asset })))
    const snapshot = { modelVersion: 'onenumber-trade-curve-v6', analysis, leagueId: 'league', memberId: 'me', participantNames: { me: 'My team', them: 'Their team' }, savedAt: '2026-01-01' }
    saved.set('scope', {})
    saved.set('snapshot', structuredClone(snapshot))
    state.online = false
    composer.assetsReady = false
    composer.participantViews = []
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: trade({ id: 'history' }) })) })
    const labels = textHosts(renderer!.baseElement).flatMap(node =>
        typeof node.textContent === 'string' && routes.some(asset => asset.label === node.textContent) ? [node.textContent] : [])
    expect(labels).toEqual(['High', 'Tie', 'Tie', 'Low', 'Zero', 'A missing', '2030 Round 2 · My team', '2031 Round 1 · My team'])
    expect(saved.get('snapshot')).toEqual(snapshot)
    expect(request).not.toHaveBeenCalled()
})
