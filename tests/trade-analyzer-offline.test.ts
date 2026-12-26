// @vitest-environment happy-dom
import { analyzeDynastyTrade, TRADE_FORMULA_VERSION } from '@pancake/core'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findByLabel, press, textHosts } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import TradeAnalyzer from '@/components/trades/TradeAnalyzer'
import { trade } from './helpers/fixtures'

const state = vi.hoisted(() => ({ online: false, loading: false, analysis: null as ReturnType<typeof analyzeDynastyTrade> | null, retry: vi.fn() }))
const composer = vi.hoisted(() => ({
    participantIds: ['me', 'them'], participantRosters: {}, participantViews: [], assetsReady: false,
    buildMultiTeamItems: () => items, reset: () => {}, retry: () => {}, rosterError: null,
    prefillFromTrade: vi.fn(), participantName: (id: string) => id === 'me' ? 'My team' : 'E2E Team 2',
}))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 12, usableWidth: 402 }) }))
vi.mock('@/components/trades/TradeAnalysisSummary', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeAnalysisSummary: mockHost('TradeAnalysisSummary') }) })
vi.mock('@/contexts/league-context', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ useLeagueContext: () => ({ current: { id: 'me', team_name: mockHost('My team') }, currentLeague: { id: 'league' } }) }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/hooks/use-multi-team-trade-composer', () => ({ useMultiTeamTradeComposer: () => composer }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({ useDynastyTradeAnalysis: () => ({ analysis: state.analysis, seasonYear: null, loading: state.loading, error: null, retry: state.retry }) }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: vi.fn(async () => []), isTradingClosed: () => false }))
vi.mock('@/lib/dynasty-decisions', () => ({
    dynastyAnalyzerLatestScopeCacheKey: () => 'scope',
    dynastyAnalyzerSnapshotCacheKey: () => 'snapshot', dynastyAnalyzerRouteSignature: () => 'route', dynastyScoringSignature: () => '',
}))
vi.mock('@/lib/persistent-cache', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    readPersistentCache: (key: string) => key === 'scope' ? { seasonYear: 2027 }
        : key === 'snapshot' && modelVersion ? { modelVersion, analysis: saved, leagueId: 'league', memberId: 'me', participantNames: { me: mockHost('My team') } } : null,
    writePersistentCache: vi.fn(),
}) })


const items = [
    { kind: 'player' as const, fromMemberId: 'me', toMemberId: 'them', playerId: 'p2', playerName: 'E2E Player002', position: 'SG', nbaTeam: 'BOS', tradeValue: 500 },
    { kind: 'player' as const, fromMemberId: 'them', toMemberId: 'me', playerId: 'p22', playerName: 'E2E Player022', position: 'PG', nbaTeam: 'GSW', tradeValue: 0 },
]
const history = trade({ proposerMemberId: 'them', recipientMemberId: 'me', routedItems: items })
const saved = analyzeDynastyTrade({ leagueId: 'league', seasonYear: 2027, scoringSettings: {} }, 'overall', items.map(item => ({
    fromMemberId: item.fromMemberId, toMemberId: item.toMemberId,
    asset: { kind: item.kind, id: item.playerId, label: item.playerName, tradeValue: item.tradeValue, age: null, dynastyRank: null, rankMovement: null, healthStatus: null },
})))
let modelVersion: string | null = TRADE_FORMULA_VERSION
const text = (renderer: RenderResult) => textHosts(renderer.baseElement)
    .map(node => node.textContent).join(' ')

it('shows the saved revaluation offline and keeps Revalue off', async () => {
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    expect(composer.prefillFromTrade).toHaveBeenCalledWith(history, 'me')
    const summary = findMock(renderer.baseElement, 'TradeAnalysisSummary')
    expect(summary.props.analysis).toBe(saved)
    expect(summary.props.cached).toBe(true)
    expect(text(renderer)).toContain('Showing the last saved value')
    expect(text(renderer)).toContain('E2E Team 2 wins by 31')
    expect((findByLabel(renderer.baseElement, 'Revalue trade analysis') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => renderer.unmount())
})

it('wires revalue with a visible loading state', async () => {
    state.online = true
    state.loading = true
    state.analysis = saved
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    expect(findMock(renderer.baseElement, 'TradeAnalysisSummary').props.loading).toBe(true)
    expect((findByLabel(renderer.baseElement, 'Revalue trade analysis') as HTMLButtonElement).disabled).toBe(true)
    state.loading = false
    await act(async () => renderer.rerender(React.createElement(TradeAnalyzer, { prefillTrade: history })))
    const revalue = findByLabel(renderer.baseElement, 'Revalue trade analysis')
    expect((revalue as HTMLButtonElement).disabled).toBe(false)
    await act(async () => press(revalue))
    expect(state.retry).toHaveBeenCalledOnce()
    await act(async () => renderer.unmount())
    state.online = false
    state.analysis = null
})

it.each([
    { reason: 'missing', version: null },
    { reason: 'from a previous model', version: 'onenumber-trade-curve-v4' },
])('shows an unavailable value, not a saved or updating one, when the offline analysis is $reason', async ({ version }) => {
    modelVersion = version
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    try {
        expect(findMock(renderer.baseElement, 'TradeAnalysisSummary').props.analysis).toBeNull()
        expect(text(renderer)).toMatch(/unavailable offline/i)
        expect(text(renderer)).not.toMatch(/showing the last saved value|updating values/i)
        expect((findByLabel(renderer.baseElement, 'Revalue trade analysis') as HTMLButtonElement).disabled).toBe(true)
    } finally {
        modelVersion = TRADE_FORMULA_VERSION
        await act(async () => renderer.unmount())
    }
})
