// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DynastyHub } from '@/components/dynasty/DynastyHub'
import TradeAnalyzer from '@/components/trades/TradeAnalyzer'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import type { MultiTeamTradeItemPayload } from '@/lib/trades'
import {
    dynastyAnalyzerLatestScopeCacheKey,
    dynastyAnalyzerSnapshotCacheKey,
} from '@/lib/dynasty-decisions'
import { trade } from '../helpers/fixtures'
import { TRADE_FORMULA_VERSION } from '@/core/src/dynasty/tradeScoring'
import { a11yState, findAllByLabel, elements } from '../helpers/dom-tree'

const mocks = vi.hoisted(() => ({
    getLeagueMembers: vi.fn(),
    readPersistentCache: vi.fn(),
    writePersistentCache: vi.fn(),
    useDynastyTradeAnalysis: vi.fn(),
    useOnlineStatus: vi.fn(),
    useDynastyRankings: vi.fn(),
    composer: {
        participantName: () => 'Team', reset: vi.fn(), participantIds: [] as string[], setParticipantIds: vi.fn(),
        prefillFromTrade: vi.fn(), buildMultiTeamItems: vi.fn<() => MultiTeamTradeItemPayload[]>(() => []), assetsReady: true, participantViews: [] as TradeParticipantView[],
        toggleParticipant: vi.fn(), selectedParticipantIds: new Set(), rosterError: null, rosterLoading: false,
        participantRosters: {}, avgMap: new Map(), avgStatsMap: new Map(), retry: vi.fn(), toggleParticipantPlayer: vi.fn(),
        toggleParticipantPick: vi.fn(), setParticipantDestination: vi.fn(), setParticipantPlayerDestination: vi.fn(),
        setParticipantPickDestination: vi.fn(), setParticipantFaab: vi.fn(),
    },
}))

vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@/components/ui', async () => {
    const RuntimeReact = await import('react')
    return {
        Card: 'div', ErrorBanner: () => null, Input: 'input',
        SegmentedControl: ({ options, value }: { options: { label: string; value: string }[]; value: string }) =>
            RuntimeReact.createElement('div', {}, options.map((option) => RuntimeReact.createElement('button', {
                key: option.value,
                role: 'tab',
                'aria-label': option.label,
                'aria-selected': option.value === value,
            }))),
    }
})
vi.mock('@/components/Avatar', () => ({ Avatar: () => null }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ItemSeparator', () => ({ ItemSeparator: () => null }))
vi.mock('@/components/PosTag', () => ({ PosTag: () => null }))
vi.mock('@/components/trades/MultiTeamTradeBuilder', () => ({ MultiTeamTradeBuilder: () => null }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1_024, height: 768 }) }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: 'member', team_name: 'My Team' },
        currentLeague: {
            id: 'league', scoring_settings: { points: 1 }, waiver_mode: 'faab', faab_starting_budget: 100,
        },
    }),
}))
vi.mock('@/hooks/use-focus-async-data', () => ({
    useFocusAsyncData: () => ({ data: [], loading: false, error: null, refresh: vi.fn() }),
}))
vi.mock('@/hooks/use-dynasty-rankings', () => ({ useDynastyRankings: mocks.useDynastyRankings }))
vi.mock('@/lib/dynasty', () => ({ getDynastyNews: vi.fn(), getMyDynastyNews: vi.fn() }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: mocks.getLeagueMembers, isTradingClosed: () => false }))
vi.mock('@/lib/shared/season', () => ({ currentSeasonYear: () => 2026 }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/persistent-cache', () => ({
    readPersistentCache: mocks.readPersistentCache, writePersistentCache: mocks.writePersistentCache,
}))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: mocks.useOnlineStatus }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({
    useDynastyTradeAnalysis: mocks.useDynastyTradeAnalysis,
}))
vi.mock('@/hooks/use-multi-team-trade-composer', () => ({
    useMultiTeamTradeComposer: () => mocks.composer,
}))


beforeEach(() => {
    vi.clearAllMocks()
    mocks.composer.participantIds = []
    mocks.composer.participantViews = []
    mocks.composer.buildMultiTeamItems.mockReturnValue([])
    mocks.getLeagueMembers.mockResolvedValue([])
    mocks.readPersistentCache.mockReturnValue(null)
    mocks.useOnlineStatus.mockReturnValue(true)
    mocks.useDynastyTradeAnalysis.mockReturnValue({
        analysis: null, seasonYear: null, loading: false, error: null,
    })
    mocks.useDynastyRankings.mockReturnValue({
        query: '', setQuery: vi.fn(), view: 'five-year', setView: vi.fn(), players: [], loading: false,
        refreshing: false, loadingMore: false, hasMore: false, error: null, loadMoreError: null,
        loadMore: vi.fn(), retryLoadMore: vi.fn(), refresh: vi.fn(),
    })
})

describe('dynasty tools UI', () => {
    it('renders only the three requested ranking tabs with 5-year selected', async () => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(DynastyHub, { section: 'rankings' })) })
        const tabs = elements(renderer.baseElement).filter((node) => node.getAttribute('role') === 'tab')
        const rankingTabs = tabs.filter((node) => ['5-Year Points', '3-Year Points', 'Rookies & Picks']
            .includes(node.getAttribute('aria-label') ?? ''))

        expect(rankingTabs.map((node) => node.getAttribute('aria-label'))).toEqual([
            '5-Year Points', '3-Year Points', 'Rookies & Picks',
        ])
        expect(rankingTabs.map((node) => a11yState(node)?.selected)).toEqual([true, false, false])
        expect(tabs.some((node) => ['Overall', 'Contend', 'Rebuild'].includes(node.getAttribute('aria-label') ?? ''))).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('finds the last complete 12-team revaluation on a cold offline start', async () => {
        const scope = {
            userId: 'user', memberId: 'member', leagueId: 'league', seasonYear: 2042,
            scoringSignature: '[["points",1]]', teams: 12, faabBudget: 100,
        }
        const route = 'member>other:player:player-1'
        const scopeKey = dynastyAnalyzerLatestScopeCacheKey(scope)
        const snapshotKey = dynastyAnalyzerSnapshotCacheKey(scope, `revaluation:history:${route}`)
        mocks.composer.buildMultiTeamItems.mockReturnValue([{ kind: 'player', playerId: 'player-1', fromMemberId: 'member', toMemberId: 'other' }])
        mocks.useOnlineStatus.mockReturnValue(false)
        mocks.readPersistentCache.mockImplementation((key: string) => {
            if (key === scopeKey) return scope
            if (key === snapshotKey) return {
                modelVersion: TRADE_FORMULA_VERSION,
                analysis: { strategy: 'overall', assets: [], teams: [] },
                participantNames: {}, savedAt: '2026-08-17T00:00:00Z',
                leagueId: 'league', memberId: 'member',
            }
            return null
        })

        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TradeAnalyzer, { prefillTrade: trade({ id: 'history' }) })) })

        expect(mocks.readPersistentCache).toHaveBeenCalledWith(snapshotKey)
        expect(findAllByLabel(renderer.baseElement, 'Dynasty trade analysis')).toHaveLength(1)
        expect(mocks.readPersistentCache.mock.calls.some(([key]) => String(key).includes(':4:100'))).toBe(false)
        await act(async () => { renderer.unmount() })
    })
})

// Refreshing a valuation should keep the previous breakdown, never under a different offer.
it('labels the previous estimate during Revalue and releases it when the trade changes', async () => {
    const current = trade({ id: 'incoming' })
    const show = (prefillTrade = current) => React.createElement(TradeAnalyzer, { prefillTrade })
    const team = { memberId: 'member', valuesSent: 10, valuesReceived: 25, rosterSlotEffect: 0 }
    const analysis = { assets: [], teams: [team, { ...team, memberId: 'other', valuesSent: 25, valuesReceived: 10 }] }
    mocks.useDynastyTradeAnalysis.mockReturnValue({ analysis, seasonYear: 2026, loading: false })
    let tree!: RenderResult
    await act(async () => { tree = render(show()) })
    const row = tree.getByText('Received 25 · Sent 10 · Cuts 0')
    mocks.useDynastyTradeAnalysis.mockReturnValue({ analysis: null, seasonYear: null, loading: true })
    tree.rerender(show())
    expect(row.isConnected).toBe(true)
    expect(tree.getByText('Previous estimate')).toBeTruthy()
    expect(tree.queryByText('Valued with current inputs')).toBeNull()
    tree.rerender(show(trade({ id: 'outgoing' })))
    expect(row.isConnected).toBe(false)
    expect(tree.queryByText('Previous estimate')).toBeNull()
    tree.unmount()
})
