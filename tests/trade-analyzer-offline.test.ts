import { analyzeDynastyTrade, TRADE_FORMULA_VERSION } from '@pancake/core'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import TradeAnalyzer from '@/components/trades/TradeAnalyzer'
import { trade } from './helpers/fixtures'

const state = vi.hoisted(() => ({ online: false, loading: false, analysis: null as ReturnType<typeof analyzeDynastyTrade> | null, retry: vi.fn() }))
const composer = vi.hoisted(() => ({
    participantIds: ['me', 'them'], participantRosters: {}, participantViews: [], assetsReady: false,
    buildMultiTeamItems: () => items, reset: () => {}, retry: () => {}, rosterError: null,
    prefillFromTrade: vi.fn(), participantName: (id: string) => id === 'me' ? 'My team' : 'E2E Team 2',
}))
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (value: unknown) => value },
    Pressable: 'Pressable', Text: 'Text', View: 'View', ScrollView: 'ScrollView' }))
vi.mock('@expo/vector-icons/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'ScrollView' }))
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 12, usableWidth: 402 }) }))
vi.mock('@/components/trades/TradeAnalysisSummary', () => ({ TradeAnalysisSummary: 'TradeAnalysisSummary' }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'me', team_name: 'My team' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/hooks/use-multi-team-trade-composer', () => ({ useMultiTeamTradeComposer: () => composer }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({ useDynastyTradeAnalysis: () => ({ analysis: state.analysis, seasonYear: null, loading: state.loading, error: null, retry: state.retry }) }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: vi.fn(async () => []), isTradingClosed: () => false }))
vi.mock('@/lib/dynasty-decisions', () => ({
    dynastyAnalyzerLatestScopeCacheKey: () => 'scope',
    dynastyAnalyzerSnapshotCacheKey: () => 'snapshot', dynastyAnalyzerRouteSignature: () => 'route', dynastyScoringSignature: () => '',
}))
vi.mock('@/lib/persistent-cache', () => ({
    readPersistentCache: (key: string) => key === 'scope' ? { seasonYear: 2027 }
        : key === 'snapshot' && modelVersion ? { modelVersion, analysis: saved, leagueId: 'league', memberId: 'me', participantNames: { me: 'My team' } } : null,
    writePersistentCache: vi.fn(),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
const text = (renderer: ReturnType<typeof create>) => renderer.root.findAllByType('Text' as React.ElementType)
    .map(node => node.props.children).join(' ')

it('shows the saved revaluation offline and keeps Revalue off', async () => {
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    expect(composer.prefillFromTrade).toHaveBeenCalledWith(history, 'me')
    const summary = renderer.root.findByType('TradeAnalysisSummary' as React.ElementType)
    expect(summary.props.analysis).toBe(saved)
    expect(summary.props.cached).toBe(true)
    expect(text(renderer)).toContain('Showing the last saved value')
    expect(text(renderer)).toContain('E2E Team 2 wins by 31')
    expect(renderer.root.findByProps({ accessibilityLabel: 'Revalue trade analysis' }).props.disabled).toBe(true)
    await act(async () => renderer.unmount())
})

it('wires revalue with a visible loading state', async () => {
    state.online = true
    state.loading = true
    state.analysis = saved
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    expect(renderer.root.findByType('TradeAnalysisSummary' as React.ElementType).props.loading).toBe(true)
    expect(renderer.root.findByProps({ accessibilityLabel: 'Revalue trade analysis' }).props.disabled).toBe(true)
    state.loading = false
    await act(async () => renderer.update(React.createElement(TradeAnalyzer, { prefillTrade: history })))
    const revalue = renderer.root.findByProps({ accessibilityLabel: 'Revalue trade analysis' })
    expect(revalue.props.disabled).toBe(false)
    await act(async () => revalue.props.onPress())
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
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(TradeAnalyzer, { prefillTrade: history })) })
    try {
        expect(renderer.root.findByType('TradeAnalysisSummary' as React.ElementType).props.analysis).toBeNull()
        expect(text(renderer)).toMatch(/unavailable offline/i)
        expect(text(renderer)).not.toMatch(/showing the last saved value|updating values/i)
        expect(renderer.root.findByProps({ accessibilityLabel: 'Revalue trade analysis' }).props.disabled).toBe(true)
    } finally {
        modelVersion = TRADE_FORMULA_VERSION
        await act(async () => renderer.unmount())
    }
})
