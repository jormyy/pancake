// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'

const state = vi.hoisted(() => ({
    width: 1366,
    height: 768,
    online: true,
    isTabLoaded: true,
    isTabLoading: false,
    isTabRefreshing: false,
    tabErr: undefined as string | undefined,
    schedule: [
        {
            weekNumber: 11,
            matchupId: 'matchup-11',
            opponentTeamName: 'E2E Team 2',
            isCurrent: true,
            status: 'live',
            myPoints: 123,
            opponentPoints: 117,
        },
    ] as LeagueScheduleRow[],
    retryTab: vi.fn(),
    openMatchup: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/window-dimensions', () => ({
    useWindowDimensions: () => ({ width: state.width, height: state.height }),
}))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/hooks/use-league-screen-state', () => ({
    useLeagueScreenState: () => ({
        tab: 'schedule',
        current: { id: 'member-a' },
        currentLeague: { id: 'league-a' },
        isTabLoaded: state.isTabLoaded,
        isTabLoading: state.isTabLoading,
        isTabRefreshing: state.isTabRefreshing,
        isOnline: state.online,
        tabErr: state.tabErr,
        schedule: state.schedule,
        standings: [],
        retryCurrentTab: state.retryTab,
        openMatchup: state.openMatchup,
        handleTabChange: vi.fn(),
    }),
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))
vi.mock('@/components/league/LeaguePlayoffs', () => ({ LeaguePlayoffs: () => null }))
vi.mock('@/components/league/LeagueStandings', () => ({ StandingsTable: () => null }))
vi.mock('@/components/league/SettingsPanel', () => ({ SettingsPanel: () => null }))
vi.mock('@/components/ui', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return {
        Page: mockHost('Page'),
        PageHeader: ({ actions, tabs }: { actions?: React.ReactNode; tabs?: React.ReactNode }) =>
            React.createElement('div', { 'data-testid': 'league-header' }, tabs, React.createElement('div', { 'data-testid': 'league-header-actions' }, actions)),
        SegmentedControl: mockHost('Tabs'),
        ErrorBanner: ({ message, onRetry }: { message: string; onRetry: () => void }) =>
            React.createElement('button', { type: 'button', onClick: onRetry, 'aria-label': message }, message),
        LoadingState: mockHost('Loading'),
        usePageMetrics: () => ({ padX: 16 }),
    }
})
vi.mock('@/components/Motion', () => ({
    PressButton: ({ children, onClick, 'aria-label': ariaLabel }: {
        children?: React.ReactNode; onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void; 'aria-label'?: string
    }) => React.createElement('button', { type: 'button', onClick, 'aria-label': ariaLabel }, children),
}))

beforeEach(() => {
    Object.assign(state, {
        width: 1366,
        height: 768,
        online: true,
        isTabLoaded: true,
        isTabLoading: false,
        isTabRefreshing: false,
        tabErr: undefined,
    })
})

afterEach(() => {
    cleanup()
    vi.clearAllMocks()
})

// Going offline on Schedule at laptop/desktop width places the offline notice in the header so it does not cover the current week row.
it('places the offline Schedule notice in the header instead of the floating overlay on wide viewports', async () => {
    const view = render(React.createElement(LeagueScreen))
    expect(screen.getByRole('button', { name: 'Open Week 11, current week, E2E Team 2, Live 123–117' })).toBeTruthy()
    expect(screen.queryByText('Offline. Showing saved Schedule data.')).toBeNull()

    await act(async () => {
        state.online = false
        view.rerender(React.createElement(LeagueScreen))
    })

    expect(screen.getByRole('button', { name: 'Open Week 11, current week, E2E Team 2, Live 123–117' })).toBeTruthy()
    expect(screen.getByTestId('league-header-actions').textContent).toBe('Offline. Showing saved Schedule data.')
    expect(screen.getByTestId('screen-status-notice').textContent).toBe('')

    await act(async () => {
        state.online = true
        view.rerender(React.createElement(LeagueScreen))
    })

    expect(screen.getByTestId('league-header-actions').textContent).toBe('')
    expect(screen.getByTestId('screen-status-notice').textContent).toBe('')
})

// On phone width, the header holds only the three primary tabs, so the offline Schedule notice stays out of header actions.
it('keeps the offline Schedule notice out of header actions on phone width', async () => {
    state.width = 390
    state.height = 844
    state.online = false
    render(React.createElement(LeagueScreen))

    expect(screen.getByRole('button', { name: 'Open Week 11, current week, E2E Team 2, Live 123–117' })).toBeTruthy()
    expect(screen.getByTestId('league-header-actions').textContent).toBe('')
    expect(screen.getByTestId('screen-status-notice').textContent).toBe('Offline. Showing saved Schedule data.')
})

// Going offline before Schedule loads must not claim saved Schedule data is shown.
it('does not show the saved Schedule notice when offline before Schedule has loaded', () => {
    state.online = false
    state.isTabLoaded = false
    state.tabErr = 'Offline. Open this screen online first.'
    render(React.createElement(LeagueScreen))

    expect(screen.getByTestId('league-header-actions').textContent).toBe('')
    expect(screen.queryByText('Offline. Showing saved Schedule data.')).toBeNull()
})
