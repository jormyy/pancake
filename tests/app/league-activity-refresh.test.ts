import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({ tab: 'history' }), useRouter: () => ({ dismissTo: vi.fn() }) }))

const refresh = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('react-native', () => ({ View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView', Platform: { OS: 'web' }, StyleSheet: { create: (value: unknown) => value }, useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/hooks/use-league-screen-state', () => ({ useLeagueScreenState: () => ({ current: { id: 'member' }, tab: 'history', isTabLoaded: true, isTabRefreshing: true, transactions: [], retryCurrentTab: refresh }) }))
vi.mock('@/components/ui', () => ({ Page: 'Page', PageHeader: 'PageHeader', SegmentedControl: 'SegmentedControl', ErrorBanner: 'ErrorBanner', LoadingState: 'LoadingState', usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/components/league/LeaguePlayoffs', () => ({ LeaguePlayoffs: 'LeaguePlayoffs' }))
vi.mock('@/components/league/LeagueActivityFeed', () => ({ ActivityFeed: (props: Record<string, unknown>) => React.createElement('ActivityFeed', props) }))
vi.mock('@/components/league/LeagueHistory', () => ({ LeagueHistory: 'LeagueHistory' }))
vi.mock('@/components/league/LeagueStandings', () => ({ StandingsTable: 'StandingsTable' }))
vi.mock('@/components/league/LeagueSchedule', () => ({ LeagueSchedule: 'LeagueSchedule' }))
vi.mock('@/components/league/DraftSetupPanels', () => ({ DraftPanel: 'DraftPanel' }))
vi.mock('@/components/league/MockRoomsPanel', () => ({ MockRoomsPanel: 'MockRoomsPanel' }))
vi.mock('@/components/league/SettingsPanel', () => ({ SettingsPanel: 'SettingsPanel' }))
vi.mock('@/components/league/LeaguePicksBank', () => ({ PicksBankList: 'PicksBankList' }))
vi.mock('@/components/league/LeagueMoreCard', () => ({ LeagueMoreCard: 'LeagueMoreCard' }))
vi.mock('@/components/NoLeagueState', () => ({ NoLeagueState: 'NoLeagueState' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('wires Activity pull refresh to the current panel refresh', async () => {
    let screen!: ReactTestRenderer
    try {
        await act(async () => { screen = create(React.createElement(LeagueScreen)) })
        const feed = screen.root.findByType('ActivityFeed' as React.ElementType)
        expect(feed.props.onRefresh).toBe(refresh)
        expect(feed.props.refreshing).toBe(true)
        await act(async () => { await feed.props.onRefresh() })
        expect(refresh).toHaveBeenCalledOnce()
    } finally { await act(async () => screen.unmount()) }
})

vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined }) }))
