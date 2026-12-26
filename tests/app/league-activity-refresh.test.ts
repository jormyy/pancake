// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({ tab: 'history' }), useRouter: () => ({ dismissTo: vi.fn() }) }))

const refresh = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/hooks/use-league-screen-state', () => ({ useLeagueScreenState: () => ({ current: { id: 'member' }, tab: 'history', isTabLoaded: true, isTabRefreshing: true, transactions: [], retryCurrentTab: refresh }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), SegmentedControl: mockHost('SegmentedControl'), ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/league/LeaguePlayoffs', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeaguePlayoffs: mockHost('LeaguePlayoffs') }) })
vi.mock('@/components/league/LeagueActivityFeed', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ActivityFeed: mockHost('ActivityFeed') }) })
vi.mock('@/components/league/LeagueHistory', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeagueHistory: mockHost('LeagueHistory') }) })
vi.mock('@/components/league/LeagueStandings', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ StandingsTable: mockHost('StandingsTable') }) })
vi.mock('@/components/league/LeagueSchedule', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeagueSchedule: mockHost('LeagueSchedule') }) })
vi.mock('@/components/league/DraftSetupPanels', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DraftPanel: mockHost('DraftPanel') }) })
vi.mock('@/components/league/MockRoomsPanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MockRoomsPanel: mockHost('MockRoomsPanel') }) })
vi.mock('@/components/league/SettingsPanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SettingsPanel: mockHost('SettingsPanel') }) })
vi.mock('@/components/league/LeaguePicksBank', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PicksBankList: mockHost('PicksBankList') }) })
vi.mock('@/components/league/LeagueMoreCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LeagueMoreCard: mockHost('LeagueMoreCard') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })

it('wires Activity pull refresh to the current panel refresh', async () => {
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(LeagueScreen)) })
        const feed = findMock(screen.baseElement, 'ActivityFeed')
        expect(feed.props.onRefresh).toBe(refresh)
        expect(feed.props.refreshing).toBe(true)
        await act(async () => { await feed.props.onRefresh() })
        expect(refresh).toHaveBeenCalledOnce()
    } finally { await act(async () => screen.unmount()) }
})

vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined }) }))
