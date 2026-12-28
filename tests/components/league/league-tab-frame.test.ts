// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { beforeEach, expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'

const mocks = vi.hoisted(() => ({
    prefetch: vi.fn(),
    state: {
        current: { id: 'member' }, currentLeague: { id: 'league' }, tab: 'history',
        transactions: [], isTabLoaded: false, isTabLoading: true,
        isTabRefreshing: false, isOnline: true, tabErr: null as string | null,
        retryCurrentTab: vi.fn(), handleTabChange: vi.fn(),
    },
}))

vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), SegmentedControl: mockHost('SegmentedControl'), ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/ui/Card', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Card: mockHost('Card') }) })
vi.mock('@/components/ui/SectionBand', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SectionBand: mockHost('SectionBand') }) })
vi.mock('@/components/ui/ScreenStatusOverlay', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenStatusOverlay: mockHost('ScreenStatusOverlay'), ScreenStatusProvider: ({ children }: { children: React.ReactNode }) => children }) })
vi.mock('@/hooks/use-league-screen-state', () => ({ useLeagueScreenState: () => mocks.state }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined }) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: mocks.prefetch }))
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
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))


beforeEach(() => {
    mocks.prefetch.mockClear()
    Object.assign(mocks.state, { tab: 'history', isTabLoaded: false, isTabLoading: true, isTabRefreshing: false, isOnline: true, tabErr: null })
})

it('paints the More panel frame before its data arrives', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueScreen)) })
    try {
        expect(mocks.prefetch).toHaveBeenCalledExactlyOnceWith('league', 'member')
        expect(screen.baseElement.querySelector<HTMLElement>('[role="tabpanel"]')!.getAttribute('aria-label')).toBe('Activity league section')
        expect(findAllMocks(screen.baseElement, 'SectionBand')).toHaveLength(1)
        expect(findAllMocks(screen.baseElement, 'ActivityFeed')).toHaveLength(0)
        mocks.state.isTabLoaded = true
        mocks.state.isTabLoading = false
        await act(async () => { screen.rerender(React.createElement(LeagueScreen)) })
        expect(findMock(screen.baseElement, 'ActivityFeed')).toBeTruthy()
    } finally {
        await act(async () => screen.unmount())
    }
})
