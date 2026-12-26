// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { mockHost } from '@/tests/helpers/mock-host'
import { elements, labelOf, textHosts, linesOf } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeagueHistory } from '@/components/league/LeagueHistory'
import { LeagueTradeHistory } from '@/components/league/LeagueTradeHistory'
import LeagueScreen from '@/components/screens/tabs/league'
import type { CompletedTradeHistory, ManagerTradeCount, SeasonHistory, TradeSeason } from '@/lib/league-history'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/league/LeagueHistory', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/league/LeagueHistory')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, LeagueHistory: spyComponent('LeagueHistory', original.LeagueHistory) }
})

const mocks = vi.hoisted(() => ({
    refresh: vi.fn(),
    change: vi.fn(),
    prefetch: vi.fn(),
    state: {
        current: { id: 'member' }, currentLeague: { id: 'league' }, tab: 'seasons',
        seasons: [] as SeasonHistory[], isTabLoaded: true, isTabLoading: false,
        trades: [] as CompletedTradeHistory[], tradeCounts: [] as ManagerTradeCount[], tradeSeasons: [] as TradeSeason[],
        isTabRefreshing: false, isOnline: true, tabErr: null as string | null,
    },
}))

vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), SegmentedControl: mockHost('SegmentedControl'), ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('LoadingState'),
    usePageMetrics: () => ({ padX: 16 }),
}) })
vi.mock('@/components/ui/Card', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Card: mockHost('Card') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/ListHeader', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ListHeader: mockHost('ListHeader') }) })
vi.mock('@/components/ui/SegmentedControl', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SegmentedControl: mockHost('SegmentedControl') }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/ui/ScreenStatusOverlay', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    ScreenStatusScrollView: 'div', ScreenStatusOverlay: mockHost('ScreenStatusOverlay'), ScreenStatusProvider: mockHost('ScreenStatusProvider'),
}) })
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ ready, children }: { ready: boolean; children: React.ReactNode }) => ready ? children : null }))
vi.mock('@/hooks/use-league-screen-state', () => ({ useLeagueScreenState: () => ({ ...mocks.state, retryCurrentTab: mocks.refresh, handleTabChange: mocks.change }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined }) }))
vi.mock('@/components/league/LeaguePlayoffs', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeaguePlayoffs: mockHost('LeaguePlayoffs') }) })
vi.mock('@/components/league/LeagueActivityFeed', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ActivityFeed: mockHost('ActivityFeed') }) })
vi.mock('@/components/league/LeagueStandings', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ StandingsTable: mockHost('StandingsTable') }) })
vi.mock('@/components/league/LeagueSchedule', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeagueSchedule: mockHost('LeagueSchedule') }) })
vi.mock('@/components/league/DraftSetupPanels', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DraftPanel: mockHost('DraftPanel') }) })
vi.mock('@/components/league/MockRoomsPanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MockRoomsPanel: mockHost('MockRoomsPanel') }) })
vi.mock('@/components/league/SettingsPanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SettingsPanel: mockHost('SettingsPanel') }) })
vi.mock('@/components/league/LeaguePicksBank', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PicksBankList: mockHost('PicksBankList') }) })
vi.mock('@/components/league/LeagueMoreCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeagueMoreCard: mockHost('LeagueMoreCard') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: mocks.prefetch }))


const seasons: SeasonHistory[] = [2025, 2026].map(year => ({
    id: String(year), year, champion: { memberId: 'champion', teamName: `Champion ${year}` },
    stats: { teams: 2, games: 20, pointsFor: 4567.8 },
    standings: [
        { memberId: 'champion', teamName: `Champion ${year}`, finalRank: 1, regularSeasonRank: 2, wins: 8, losses: 1, ties: 1, pointsFor: 2345.6, pointsAgainst: 2222.2, playoffResult: 'Champion' },
        { memberId: 'runner-up', teamName: 'Runner-up team', finalRank: 2, regularSeasonRank: 1, wins: 9, losses: 1, ties: 0, pointsFor: 2222.2, pointsAgainst: 2345.6, playoffResult: 'Runner-up' },
    ],
}))

const tradeSeasons: TradeSeason[] = [
    { id: '2026', year: 2026, isCurrent: true, count: 1, withoutManagers: 0 },
    { id: '2025', year: 2025, isCurrent: false, count: 1, withoutManagers: 0 },
]

const tradeCounts: ManagerTradeCount[] = [
    { memberId: 'champion', teamName: 'Champion team', count: 2, seasonCounts: { '2026': 1, '2025': 1 } },
    { memberId: 'runner-up', teamName: 'Runner-up team', count: 2, seasonCounts: { '2026': 1, '2025': 1 } },
    { memberId: 'third', teamName: 'Third team', count: 1, seasonCounts: { '2026': 0, '2025': 1 } },
    { memberId: 'zero', teamName: 'Zero trades', count: 0, seasonCounts: { '2026': 0, '2025': 0 } },
]

const trades: CompletedTradeHistory[] = [
    {
        id: 'newer', seasonId: '2026', completedAt: '2026-01-02T12:00:00Z',
        participants: [
            { memberId: 'champion', teamName: 'Champion team', received: [{ kind: 'player', label: 'Player One' }] },
            { memberId: 'runner-up', teamName: 'Runner-up team', received: [{ kind: 'pick', label: '2027 Round 1 (orig. Runner-up team)' }, { kind: 'player', label: 'Player Two' }] },
        ],
    },
    {
        id: 'older', seasonId: '2025', completedAt: '2025-12-01T12:00:00Z',
        participants: [
            { memberId: 'champion', teamName: 'Champion team', received: [{ kind: 'player', label: 'Player Three' }] },
            { memberId: 'runner-up', teamName: 'Runner-up team', received: [] },
            { memberId: 'third', teamName: 'Third team', received: [{ kind: 'player', label: 'Player Four' }] },
        ],
    },
]

let screen: RenderResult | undefined
const host = (type: string) => type as React.ElementType
const text = () => textHosts(screen!.baseElement).map(node => (node.textContent ?? '')).join('\n')
const managerRows = () => elements(screen!.baseElement).filter(node => node.getAttribute('role') === 'listitem' && String(labelOf(node) ?? '').includes('all seasons'))
const managerCells = () => managerRows().map(row => textHosts(row).map(node => (node.textContent ?? '')))

beforeEach(() => {
    mocks.refresh.mockClear()
    mocks.prefetch.mockClear()
    Object.assign(mocks.state, { tab: 'seasons', seasons: [], trades: [], tradeCounts: [], tradeSeasons: [], isTabLoaded: true, isTabLoading: false, isTabRefreshing: false, isOnline: true, tabErr: null })
})

afterEach(async () => {
    if (screen) await act(async () => screen!.unmount())
    screen = undefined
})

describe('League History', () => {
    it('shows an empty state when no season is complete', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons: [], trades: [], tradeCounts: [], tradeSeasons: []})) })
        expect(screen!.baseElement.findByType(host('EmptyState')).props.message).toBe('No completed seasons yet.')
        expect(screen!.baseElement.findAllByType(host('Card'))).toHaveLength(0)
    })

    it('lists newest seasons first, opens final standings, and returns to all seasons', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades: [], tradeCounts: [], tradeSeasons: []})) })
        const cards = screen!.baseElement.findAllByType(host('Card'))
        expect(cards.map(card => card.getAttribute('aria-label'))).toEqual([
            'Open 2025–26 season, champion Champion 2026',
            'Open 2024–25 season, champion Champion 2025',
        ])
        await act(async () => fireEvent.click(cards[0]))
        expect(text()).toContain('Final standings')
        expect(text()).toContain('8-1-1')
        expect(text()).toContain('9-1')
        expect(text()).toContain('2346')
        expect(text()).toContain('2222')
        expect(text()).toContain('Runner-up')
        expect(text()).toContain('4568')
        expect(text()).toContain('Regular-season points')
        expect(text()).not.toContain('Champion 2025')
        const rows = elements(screen!.baseElement).filter(node => node.getAttribute('role') === 'listitem')
        expect(rows.map(labelOf)).toEqual([
            'Place 1, Champion 2026, Champion, record 8-1-1, 2346 points for, 2222 points against',
            'Place 2, Runner-up team, Runner-up, record 9-1-0, 2222 points for, 2346 points against',
        ])
        await act(async () => fireEvent.click(screen!.baseElement.findByType(host('Button'))))
        expect(screen!.baseElement.findAllByType(host('Card'))).toHaveLength(2)
    })

    it('keeps the selected season on refreshed data', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades: [], tradeCounts: [], tradeSeasons: []})) })
        await act(async () => fireEvent.click(screen!.baseElement.findAllByType(host('Card'))[0]))
        await act(async () => { screen!.rerender(React.createElement(LeagueHistory, { seasons: [...seasons], trades: [], tradeCounts: [], tradeSeasons: []})) })
        expect(text()).toContain('Final standings')
    })

    it('defaults to Winners and keeps the existing season list', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades, tradeCounts, tradeSeasons })) })
        const view = screen!.baseElement.findByType(host('SegmentedControl'))
        expect(view.props.options).toEqual([{ label: 'Winners', value: 'winners' }, { label: 'Trade History', value: 'trades' }])
        expect((view as HTMLInputElement).value).toBe('winners')
        expect(screen!.baseElement.querySelector<HTMLElement>('[id="history-view-panel"]')!.getAttribute('aria-label')).toBe('Winners')
        expect(text()).toContain('Completed Pancake seasons')
        expect(screen!.baseElement.findAllByType(host('Card')).map(card => card.getAttribute('aria-label'))).toEqual([
            'Open 2025–26 season, champion Champion 2026',
            'Open 2024–25 season, champion Champion 2025',
        ])
        expect(text()).not.toContain('Trades by manager')
    })

    it('shows current-season and all-season columns on first render without a tap', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades, tradeCounts, tradeSeasons })) })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        expect(screen!.baseElement.querySelector<HTMLElement>('[id="history-view-panel"]')!.getAttribute('aria-label')).toBe('Trade History')
        expect(text()).toContain('Trades by manager')
        expect(text()).toContain('2025–26')
        expect(text()).toContain('In progress')
        expect(text()).toContain('All seasons')
        expect(text()).toContain('All seasons means every season played in Pancake.')
        const headerText = (value: string) => textHosts(screen!.baseElement).find(node => node.textContent === value)
        expect(linesOf(headerText('2025–26')!)).toBeUndefined()
        expect(linesOf(headerText('All seasons')!)).toBeUndefined()
        const season = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Trade season"]')!
        expect((season as HTMLInputElement).value).toBe('2026')
        expect(season.props.options).toEqual([
            { value: '2026', label: '2025–26', 'aria-label': '2025–26, in progress' },
            { value: '2025', label: '2024–25', 'aria-label': '2024–25' },
        ])
        expect(managerCells()).toEqual([
            ['Champion team', '1', '2'],
            ['Runner-up team', '1', '2'],
            ['Third team', '0', '1'],
            ['Zero trades', '0', '0'],
        ])
        expect(text()).toContain('Player One')
        expect(text()).toContain('2027 Round 1 (orig. Runner-up team)')
        expect(text()).not.toContain('Player Three')
        expect(text()).not.toContain('Player Four')
        const completed = elements(screen!.baseElement).filter(node => node.getAttribute('role') === 'listitem' && String(labelOf(node) ?? '').startsWith('Trade completed'))
        expect(completed.map(labelOf)).toEqual([
            'Trade completed Jan 2, 2026: Champion team, Runner-up team',
        ])
    })

    it('changes the season column and trade list with one tap on an earlier season', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades, tradeCounts, tradeSeasons })) })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        await act(async () => fireEvent.change(screen!.baseElement.querySelector<HTMLElement>('[aria-label="Trade season"]')!, { target: { value: '2025' } }))
        expect(text()).toContain('2024–25')
        expect(text()).not.toContain('In progress')
        expect(managerCells()).toEqual([
            ['Champion team', '1', '2'],
            ['Runner-up team', '1', '2'],
            ['Third team', '1', '1'],
            ['Zero trades', '0', '0'],
        ])
        expect(text()).toContain('Player Three')
        expect(text()).toContain('Player Four')
        expect(text()).toContain('Received no assets')
        expect(text()).not.toContain('Player One')
        const completed = elements(screen!.baseElement).filter(node => node.getAttribute('role') === 'listitem' && String(labelOf(node) ?? '').startsWith('Trade completed'))
        expect(completed.map(labelOf)).toEqual([
            'Trade completed Dec 1, 2025: Champion team, Runner-up team, Third team',
        ])
    })

    it('shows saved trades and all-season counts when season metadata is missing', async () => {
        const savedTrades: CompletedTradeHistory[] = [
            {
                id: 'saved-older', completedAt: '2025-12-01T12:00:00Z',
                participants: [
                    { memberId: 'champion', teamName: 'Champion team', received: [{ kind: 'player', label: 'Player Three' }] },
                    { memberId: 'runner-up', teamName: 'Runner-up team', received: [{ kind: 'player', label: 'Player Four' }] },
                ],
            },
            {
                id: 'saved-newer', completedAt: '2026-01-02T12:00:00Z',
                participants: [
                    { memberId: 'champion', teamName: 'Champion team', received: [{ kind: 'player', label: 'Player One' }] },
                    { memberId: 'runner-up', teamName: 'Runner-up team', received: [{ kind: 'pick', label: '2027 Round 1 (orig. Runner-up team)' }] },
                ],
            },
        ]
        const savedCounts: ManagerTradeCount[] = [
            { memberId: 'zero', teamName: 'Zero trades', count: 0 },
            { memberId: 'champion', teamName: 'Champion team', count: 3 },
            { memberId: 'runner-up', teamName: 'Runner-up team', count: 2 },
            { memberId: 'third', teamName: 'Third team', count: 1 },
        ]
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons, trades: savedTrades, tradeCounts: savedCounts })) })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        expect(elements(screen!.baseElement).filter(node => node.getAttribute('aria-label') === 'Trade season')).toHaveLength(0)
        expect(elements(screen!.baseElement.findByType(host('ListHeader'))).filter(node => node.type === host('span')).map(node => (node.textContent ?? ''))).toEqual(['Manager', 'All seasons'])
        expect(managerCells()).toEqual([
            ['Champion team', '3'],
            ['Runner-up team', '2'],
            ['Third team', '1'],
            ['Zero trades', '0'],
        ])
        expect(text()).toContain('Season detail appears after History refreshes.')
        expect(text()).not.toContain('2025–26')
        expect(text()).not.toContain('In progress')
        expect(text()).not.toContain('Trades in ')
        expect(text()).not.toContain('Trade history is unavailable.')
        const completed = elements(screen!.baseElement).filter(node => node.getAttribute('role') === 'listitem' && String(labelOf(node) ?? '').startsWith('Trade completed'))
        expect(completed.map(labelOf)).toEqual([
            'Trade completed Jan 2, 2026: Champion team, Runner-up team',
            'Trade completed Dec 1, 2025: Champion team, Runner-up team',
        ])
        for (const asset of ['Player One', '2027 Round 1 (orig. Runner-up team)', 'Player Three', 'Player Four']) expect(text()).toContain(asset)
    })

    it('scrolls the season row when the league has many seasons', async () => {
        const manyTradeSeasons: TradeSeason[] = Array.from({ length: 8 }, (_, index) => ({
            id: `season-${index}`, year: 2026 - index, isCurrent: index === 0, count: 0, withoutManagers: 0,
        }))
        await act(async () => {
            screen = render(React.createElement(LeagueTradeHistory, {
                trades: [], tradeCounts: [{ memberId: 'zero', teamName: 'Zero trades', count: 0 }], tradeSeasons: manyTradeSeasons,
            }))
        })
        const season = screen!.baseElement.querySelector<HTMLElement>('[aria-label="Trade season"]')!
        expect(season.props.scrollable).toBe(true)
        expect(season.props.options).toHaveLength(8)
        expect((season as HTMLInputElement).value).toBe('season-0')
    })

    it('says trade history is unavailable when the server lacks trade data', async () => {
        await act(async () => { screen = render(React.createElement(LeagueHistory, { seasons})) })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        expect(screen!.baseElement.findByType(host('EmptyState')).props.message).toBe('Trade history is unavailable.')
        expect(screen!.baseElement.findByType(host('EmptyState')).props.description).toBe('This server does not return trade history yet.')
        expect(text()).not.toContain('No completed trades yet.')
        expect(text()).not.toContain('Trades by manager')
    })

    it('reads clearly when a season has no trades and the league has no managers', async () => {
        await act(async () => {
            screen = render(React.createElement(LeagueHistory, {
                seasons: [], trades: [], tradeCounts: [],
                tradeSeasons: [{ id: '2026', year: 2026, isCurrent: true, count: 0, withoutManagers: 0 }],
            }))
        })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        expect(screen!.baseElement.findAllByType(host('EmptyState')).map(node => node.props.message)).toEqual([
            'No managers yet.',
            'No completed trades in 2025–26.',
        ])
        expect(text()).not.toContain('Trade history is unavailable.')
    })

    it('reads clearly when the league has no seasons', async () => {
        await act(async () => {
            screen = render(React.createElement(LeagueHistory, {
                seasons: [], trades: [], tradeCounts: [], tradeSeasons: [],
            }))
        })
        await act(async () => fireEvent.change(screen!.baseElement.findByType(host('SegmentedControl')), { target: { value: 'trades' } }))
        expect(screen!.baseElement.findByType(host('EmptyState')).props.message).toBe('No seasons yet.')
        expect(screen!.baseElement.findByType(host('EmptyState')).props.description).toBe("Trade history starts with your league's first Pancake season.")
        expect(text()).not.toContain('Trades by manager')
    })

    it('reports completed trades that have no manager record', async () => {
        await act(async () => {
            screen = render(React.createElement(LeagueTradeHistory, {
                trades: [],
                tradeCounts: [{ memberId: 'zero', teamName: 'Zero trades', count: 0, seasonCounts: { '2026': 0 } }],
                tradeSeasons: [{ id: '2026', year: 2026, isCurrent: true, count: 1, withoutManagers: 1 }],
            }))
        })
        expect(text()).toContain('1 completed trade has no manager record and is not counted above.')
    })

    it('orders tied managers by team name with numeric collation', async () => {
        await act(async () => {
            screen = render(React.createElement(LeagueTradeHistory, {
                trades: [],
                tradeCounts: [
                    { memberId: 'ten', teamName: 'E2E Team 10', count: 1, seasonCounts: { past: 1 } },
                    { memberId: 'four', teamName: 'E2E Team 4', count: 1, seasonCounts: { past: 1 } },
                ],
                tradeSeasons: [{ id: 'past', year: 2025, isCurrent: false, count: 1, withoutManagers: 0 }],
            }))
        })
        expect(managerCells()).toEqual([
            ['E2E Team 4', '1', '1'],
            ['E2E Team 10', '1', '1'],
        ])
    })

    it('shows History from the League tab after loading', async () => {
        mocks.state.seasons = seasons
        mocks.state.trades = trades
        mocks.state.tradeCounts = tradeCounts
        mocks.state.tradeSeasons = tradeSeasons
        mocks.state.isTabLoaded = false
        mocks.state.isTabLoading = true
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        expect(instancesOf('LeagueHistory')).toHaveLength(0)
        expect(screen!.baseElement.querySelector<HTMLElement>('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('History league section')
        expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith('league', 'member')
        mocks.state.isTabLoaded = true
        mocks.state.isTabLoading = false
        await act(async () => { screen!.rerender(React.createElement(LeagueScreen)) })
        expect(instanceOf('LeagueHistory').props.seasons).toBe(seasons)
        expect(instanceOf('LeagueHistory').props.trades).toBe(trades)
        expect(instanceOf('LeagueHistory').props.tradeCounts).toBe(tradeCounts)
        expect(instanceOf('LeagueHistory').props.tradeSeasons).toBe(tradeSeasons)
        const header = screen!.baseElement.findByType(host('PageHeader')).props
        expect(header.tabs).toBeUndefined()
        expect(header.title).toBe('History')
        expect(header.onBack).toBeTypeOf('function')
        expect(screen!.baseElement.querySelector<HTMLElement>('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('History league section')
    })

    it('leads with Standings, Schedule and Playoffs and lists the other views in a More card', async () => {
        mocks.state.tab = 'results'
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        const header = screen!.baseElement.findByType(host('PageHeader')).props
        expect(header.tabs.props.options).toEqual([
            { value: 'results', label: 'Standings' },
            { value: 'schedule', label: 'Schedule' },
            { value: 'bracket', label: 'Playoffs' },
        ])
        expect(header.tabs.props.scrollable).toBeUndefined()
        expect(header.onBack).toBeUndefined()
        const footer = screen!.baseElement.findByType(host('StandingsTable')).props.footer
        expect(footer.type).toBe('LeagueMoreCard')
        expect(footer.props.activeTab).toBe('results')
        expect(footer.props.onSelect).toBe(mocks.change)
        expect(screen!.baseElement.querySelector<HTMLElement>('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('Standings league section')
    })

    it('renders Playoffs under the same League header and tab panel', async () => {
        mocks.state.tab = 'bracket'
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        const page = screen!.baseElement.findByType(host('Page'))
        expect(page.getAttribute('title')).toBe('League')
        const tabs = page.findByType(host('PageHeader')).props.tabs
        expect((tabs as HTMLInputElement).value).toBe('bracket')
        expect(tabs.props.options).toContainEqual({ value: 'bracket', label: 'Playoffs' })
        const panel = page.querySelector<HTMLElement>('[role="tabpanel"]')!
        expect(panel.getAttribute('aria-label')).toBe('Playoffs league section')
        expect(panel.findByType(host('LeaguePlayoffs')).props.playoffEntrants).toBeUndefined()
    })

    it('shows a retry after a failed load and preserves saved history after a failed refresh', async () => {
        mocks.state.isTabLoaded = false
        mocks.state.tabErr = 'Unavailable'
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        let banner = screen!.baseElement.findByType(host('ErrorBanner'))
        expect(banner.props.message).toBe('History could not load. Select to retry.')
        await act(async () => banner.props.onRetry())
        expect(mocks.refresh).toHaveBeenCalledOnce()
        mocks.state.isTabLoaded = true
        mocks.state.seasons = seasons
        await act(async () => { screen!.rerender(React.createElement(LeagueScreen)) })
        banner = screen!.baseElement.findByType(host('ErrorBanner'))
        expect(banner.props.message).toBe('History refresh failed. Showing saved data. Select to retry.')
        expect(instanceOf('LeagueHistory').props.seasons).toBe(seasons)
    })

    it('keeps saved seasons visible while offline', async () => {
        mocks.state.isOnline = false
        mocks.state.seasons = seasons
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        expect(text()).toContain('Offline. Showing saved History data.')
        expect(instanceOf('LeagueHistory').props.seasons).toBe(seasons)
    })
})
