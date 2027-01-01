// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
import { saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { clearSessionCaches, sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { notifyLeagueChange } from '@/lib/league-changes'
import type { PlayoffBracket } from '@/lib/bracket'

const state = vi.hoisted(() => ({
    tab: 'results',
    league: 'league-a',
    member: 'member-a',
    validated: true,
    membershipError: null as Error | null,
    online: true,
    isTabLoaded: true,
    isTabLoading: false,
    isTabRefreshing: false,
    tabErr: undefined as string | undefined,
    read: vi.fn(),
    retryTab: vi.fn(),
    refreshMembership: vi.fn(),
    push: vi.fn(),
}))

vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.read }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: state.push }) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1366, height: 768 }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: state.member, leagues: { id: state.league } },
        currentLeague: { id: state.league },
        membershipValidated: state.validated,
        membershipError: state.membershipError,
        online: state.online,
        refresh: state.refreshMembership,
    }),
}))
vi.mock('@/hooks/use-league-screen-state', () => ({
    useLeagueScreenState: () => ({
        tab: state.tab,
        current: { id: state.member },
        currentLeague: { id: state.league },
        isTabLoaded: state.isTabLoaded,
        isTabLoading: state.isTabLoading,
        isTabRefreshing: state.isTabRefreshing,
        isOnline: state.online,
        tabErr: state.tabErr,
        standings: [],
        retryCurrentTab: state.retryTab,
        handleTabChange: vi.fn(),
    }),
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))
vi.mock('@/components/league/LeagueStandings', () => ({ StandingsTable: () => 'Standings' }))
vi.mock('@/components/league/SettingsPanel', () => ({ SettingsPanel: () => 'Settings' }))
vi.mock('@/components/ui', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return {
        Page: mockHost('Page'),
        PageHeader: mockHost('PageHeader'),
        SegmentedControl: mockHost('Tabs'),
        Button: ({ title, onClick, 'aria-label': ariaLabel }: { title: string; onClick?: () => void; 'aria-label'?: string }) =>
            React.createElement('button', { type: 'button', onClick, 'aria-label': ariaLabel ?? title }, title),
        ErrorBanner: ({ message, onRetry }: { message: string; onRetry: () => void }) =>
            React.createElement('button', { type: 'button', onClick: onRetry, 'aria-label': message }, message),
        LoadingState: () => React.createElement('div', { role: 'progressbar' }, 'Loading'),
        usePageMetrics: () => ({ padX: 16 }),
    }
})
vi.mock('@/components/Motion', () => ({
    PressButton: ({ children, onClick, 'aria-label': ariaLabel, id }: {
        children?: React.ReactNode; onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void; 'aria-label'?: string; id?: string
    }) => React.createElement('button', { type: 'button', id, onClick, 'aria-label': ariaLabel }, children),
}))

function resultsScope(league = state.league, member = state.member, account = sessionOwner()!) {
    return screenScope('league', league, member, { tab: 'results', limit: 20 }, account)
}

function publishStandings(seasonId = 'season-a', league = state.league, member = state.member) {
    const account = sessionOwner()!
    const context = {
        memberId: member,
        member: { user_id: account },
        leagueId: league,
        seasonId,
        season: { id: seasonId, is_current: true },
        stale: false,
    }
    saveScreenView(resultsScope(league, member, account), { context, standings: [] }, '1')
}

function semifinalsBracket(prefix: string): PlayoffBracket {
    return {
        quarterfinals: [],
        semifinals: [
            {
                id: `${prefix}-s1`, round: 'semifinal', weekNumber: 20, endWeekNumber: 21,
                homeId: 'm1', homeName: `${prefix} Team 1`, homePoints: null,
                awayId: 'm4', awayName: `${prefix} Team 4`, awayPoints: null,
                winnerId: null, isFinalized: false,
            },
            {
                id: `${prefix}-s2`, round: 'semifinal', weekNumber: 20, endWeekNumber: 21,
                homeId: 'm2', homeName: `${prefix} Team 2`, homePoints: null,
                awayId: 'm3', awayName: `${prefix} Team 3`, awayPoints: null,
                winnerId: null, isFinalized: false,
            },
        ],
        final: null,
        champion: null,
    }
}

function mountLeague() {
    const commits: string[] = []
    const tree = () => React.createElement(React.Profiler, {
        id: 'league-offline',
        onRender: () => { commits.push(document.body.textContent ?? '') },
    }, React.createElement(LeagueScreen))
    const view = render(tree())
    return {
        commits,
        rerender: () => view.rerender(tree()),
        setOffline: (offline: boolean) => {
            state.online = !offline
            Object.defineProperty(navigator, 'onLine', { value: !offline, configurable: true })
            window.dispatchEvent(new Event(offline ? 'offline' : 'online'))
            view.rerender(tree())
        },
    }
}

beforeEach(() => {
    Object.assign(state, {
        tab: 'bracket',
        league: 'league-a',
        member: 'member-a',
        validated: true,
        membershipError: null,
        online: true,
        isTabLoaded: true,
        isTabLoading: false,
        isTabRefreshing: false,
        tabErr: undefined,
    })
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    setSessionOwner('account-a')
    state.read.mockReset().mockResolvedValue(semifinalsBracket('Alpha'))
    state.retryTab.mockReset()
    state.refreshMembership.mockReset()
    state.push.mockReset()
})

afterEach(() => {
    cleanup()
    clearSessionCaches()
    clearPersistentCaches()
    setSessionOwner(null)
    vi.clearAllMocks()
})

// Going offline after loading Playoffs keeps loaded games visible and usable, then refreshes on reconnect.
it('keeps loaded Playoffs games visible offline and refreshes smoothly when reconnecting', async () => {
    publishStandings('season-a')
    const page = mountLeague()
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Alpha Team 2 versus Alpha Team 3' })).toBeTruthy()

    await act(async () => { page.setOffline(true) })
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Alpha Team 2 versus Alpha Team 3' })).toBeTruthy()
    expect(screen.queryByText("Couldn't load the bracket")).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
    expect(screen.getByText('Offline. Showing saved Playoffs data.')).toBeTruthy()

    const refreshed = Promise.withResolvers<PlayoffBracket>()
    state.read.mockReturnValueOnce(refreshed.promise)
    await act(async () => { page.setOffline(false) })
    expect(state.read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
    expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()

    await act(async () => { refreshed.resolve(semifinalsBracket('Updated')) })
    expect(screen.getByRole('button', { name: 'Open Updated Team 1 versus Updated Team 4' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Updated Team 2 versus Updated Team 3' })).toBeTruthy()
})

// Going offline before anything loads shows the offline unavailable state without Try Again or a saved notice.
it('does not claim saved Playoffs data when going offline before the bracket has loaded', async () => {
    state.online = false
    state.isTabLoaded = false
    state.tabErr = 'Offline. Open this screen online first.'
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })

    const page = mountLeague()
    await act(async () => {})
    expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
    expect(screen.getByText("You're offline. Reconnect to load Playoffs.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
    expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()

    // Reconnecting loads Standings and then fetches Playoffs automatically.
    await act(async () => {
        state.isTabLoaded = true
        state.tabErr = undefined
        publishStandings('season-a')
        page.setOffline(false)
    })
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
})

// Loaded Standings alone must not show a saved Playoffs notice when the bracket never finished loading offline.
it('omits the saved Playoffs notice when Standings loaded but the bracket never finished loading offline', async () => {
    publishStandings('season-a')
    const pending = Promise.withResolvers<PlayoffBracket>()
    state.read.mockReturnValueOnce(pending.promise)
    const page = mountLeague()
    expect(state.read).toHaveBeenCalledTimes(1)

    await act(async () => { page.setOffline(true) })
    await act(async () => { pending.resolve(semifinalsBracket('Late')) })
    expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
    expect(screen.getByText("You're offline. Reconnect to load Playoffs.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
    expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()
    expect(screen.queryByRole('button', { name: /Late Team 1/ })).toBeNull()
})

// A failed refresh while online keeps loaded Playoffs games visible with Retry, and hides Retry while offline.
it('keeps loaded Playoffs games visible on a failed online refresh and recovers on Retry', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        const page = mountLeague()
        await act(async () => {})
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

        await act(async () => { page.setOffline(true) })
        state.read.mockRejectedValueOnce(new Error('network down'))
        await act(async () => { page.setOffline(false) })
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Could not refresh the bracket.' })).toBeTruthy()
        expect(screen.queryByText("Couldn't load the bracket")).toBeNull()

        // Going offline clears the server-dependent Retry banner while keeping the games on screen.
        await act(async () => { page.setOffline(true) })
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Could not refresh the bracket.' })).toBeNull()
        expect(screen.getByText('Offline. Showing saved Playoffs data.')).toBeTruthy()

        // Reconnect fails again, then Retry recovers.
        state.read.mockRejectedValueOnce(new Error('still down'))
        await act(async () => { page.setOffline(false) })
        const retry = screen.getByRole('button', { name: 'Could not refresh the bracket.' })
        state.read.mockResolvedValueOnce(semifinalsBracket('Recovered'))
        await act(async () => { fireEvent.click(retry) })
        expect(screen.queryByRole('button', { name: 'Could not refresh the bracket.' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Open Recovered Team 1 versus Recovered Team 4' })).toBeTruthy()
    } finally {
        consoleError.mockRestore()
    }
})

// Switching league or account while offline withholds previous games and omits the saved Playoffs notice.
it.each(['league', 'account'] as const)('withholds previous games and the saved notice when %s changes while offline', async changed => {
    publishStandings('season-a', 'league-a', 'member-a')
    const page = mountLeague()
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

    await act(async () => { page.setOffline(true) })
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
    expect(screen.getByText('Offline. Showing saved Playoffs data.')).toBeTruthy()

    page.commits.length = 0
    await act(async () => {
        if (changed === 'league') {
            state.league = 'league-b'
            state.member = 'member-b'
            // Even if the target league has cached Standings, it has no loaded Playoffs bracket.
            publishStandings('season-b', 'league-b', 'member-b')
        } else {
            clearSessionCaches()
            setSessionOwner('account-b')
            state.validated = false
            state.member = 'member-b'
            state.league = 'league-b'
            state.isTabLoaded = false
        }
        page.rerender()
    })

    expect(page.commits.join('')).not.toContain('Alpha Team 1')
    expect(page.commits.join('')).not.toContain('Offline. Showing saved Playoffs data.')
    expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
    expect(screen.getByText("You're offline. Reconnect to load Playoffs.")).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
})

// Opening Playoffs while offline reuses games already loaded on Standings.
it('opens Playoffs with already loaded games when going offline on Standings first', async () => {
    state.tab = 'results'
    publishStandings('season-a')
    const page = mountLeague()
    await act(async () => {})
    expect(state.read).toHaveBeenCalledTimes(1)

    await act(async () => { page.setOffline(true) })
    await act(async () => { state.tab = 'bracket'; page.rerender() })
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Alpha Team 2 versus Alpha Team 3' })).toBeTruthy()
    expect(screen.getByText('Offline. Showing saved Playoffs data.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
})

// An online initial load failure keeps Try Again usable and recovers without claiming saved data.
it('retries an online initial load failure and recovers when the server answers', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        state.read.mockRejectedValueOnce(new Error('timeout'))
        mountLeague()
        await act(async () => {})
        expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
        expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()
        const retry = screen.getByRole('button', { name: 'Try Again' })
        state.read.mockResolvedValueOnce(semifinalsBracket('Online'))
        await act(async () => { fireEvent.click(retry) })
        expect(screen.getByRole('button', { name: 'Open Online Team 1 versus Online Team 4' })).toBeTruthy()
        expect(state.retryTab).not.toHaveBeenCalled()
    } finally {
        consoleError.mockRestore()
    }
})

// Going offline after a live score invalidation never resurrects withdrawn games or claims saved data.
it('stays unavailable offline after a live score invalidation withdraws stale games', async () => {
    publishStandings('season-a')
    const page = mountLeague()
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

    state.read.mockReturnValueOnce(new Promise(() => {}))
    act(() => notifyLeagueChange('league-a', { topic: 'score', scopes: [{ season_id: 'season-a' }] }))
    expect(screen.queryByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeNull()

    await act(async () => { page.setOffline(true) })
    expect(screen.queryByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeNull()
    expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
    expect(screen.getByText("You're offline. Reconnect to load Playoffs.")).toBeTruthy()
    expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
})

// An online Standings failure on Playoffs wires Try Again to retryStandings without claiming saved data.
it('retries Standings when Standings fails online before Playoffs loads', async () => {
    state.isTabLoaded = false
    state.tabErr = 'Could not load standings.'
    const page = mountLeague()
    await act(async () => {})
    expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
    expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()
    const retry = screen.getByRole('button', { name: 'Try Again' })
    await act(async () => {
        fireEvent.click(retry)
    })
    expect(state.retryTab).toHaveBeenCalledTimes(1)
    await act(async () => {
        state.isTabLoaded = true
        state.tabErr = undefined
        publishStandings('season-a')
        page.rerender()
    })
    expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()
})

// Try Again on Playoffs reloads Standings when Standings failed even if an older cached Standings copy exists.
it('reloads Standings on Try Again when Standings failed despite an existing cached copy', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        state.tabErr = 'Could not refresh standings.'
        state.read.mockRejectedValueOnce(new Error('timeout'))
        const page = mountLeague()
        await act(async () => {})

        expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
        const retry = screen.getByRole('button', { name: 'Try Again' })
        state.read.mockResolvedValueOnce(semifinalsBracket('Fresh'))
        await act(async () => { fireEvent.click(retry) })

        expect(state.retryTab).toHaveBeenCalledTimes(1)
        await act(async () => {
            state.tabErr = undefined
            page.rerender()
        })
        expect(screen.getByRole('button', { name: 'Open Fresh Team 1 versus Fresh Team 4' })).toBeTruthy()
    } finally {
        consoleError.mockRestore()
    }
})

// When the server confirms the season changed, drop the old season's games immediately and reload Standings.
it('drops old season games and reloads Standings when the server reports a season rollover', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        const page = mountLeague()
        await act(async () => {})
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

        await act(async () => { page.setOffline(true) })
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

        state.read.mockRejectedValueOnce(new Error('The current season changed.'))
        await act(async () => { page.setOffline(false) })

        expect(screen.queryByRole('button', { name: /Alpha Team 1/ })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Could not refresh the bracket.' })).toBeNull()
        expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
        expect(state.retryTab).toHaveBeenCalledTimes(1)

        // Going offline before Standings updates must never restore the old season's games or claim saved data.
        await act(async () => { page.setOffline(true) })
        expect(screen.queryByRole('button', { name: /Alpha Team 1/ })).toBeNull()
        expect(screen.queryByText('Offline. Showing saved Playoffs data.')).toBeNull()
        expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull()
        expect(screen.getByText("You're offline. Reconnect to load Playoffs.")).toBeTruthy()

        // Reconnecting while Standings still holds the old season retries and loads the new season once Standings updates.
        state.read.mockRejectedValueOnce(new Error('The current season changed.'))
        await act(async () => { page.setOffline(false) })
        expect(state.retryTab).toHaveBeenCalledTimes(2)

        const retry = screen.getByRole('button', { name: 'Try Again' })
        state.read.mockResolvedValueOnce(semifinalsBracket('SeasonB'))
        await act(async () => {
            fireEvent.click(retry)
            publishStandings('season-b')
            page.rerender()
        })
        expect(state.retryTab).toHaveBeenCalledTimes(3)
        expect(screen.getByRole('button', { name: 'Open SeasonB Team 1 versus SeasonB Team 4' })).toBeTruthy()
    } finally {
        consoleError.mockRestore()
    }
})

// A persistent season-rollover error reloads Standings once per change and stops until a press, reconnect, or fresh Standings answer.
it('stops after one Standings reload when the server keeps reporting a season rollover', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        const page = mountLeague()
        await act(async () => {})
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

        state.read.mockRejectedValue(new Error('The current season changed.'))
        state.retryTab.mockImplementation(() => {
            if (state.retryTab.mock.calls.length <= 10) publishStandings('season-a')
        })

        await act(async () => { page.setOffline(true) })
        await act(async () => { page.setOffline(false) })
        for (let i = 0; i < 4; i += 1) await act(async () => {})

        expect(state.retryTab).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole('button', { name: /Alpha Team 1/ })).toBeNull()
        expect(screen.getByText("Couldn't load the bracket")).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy()

        const readsAtRest = state.read.mock.calls.length
        await act(async () => {})
        expect(state.read).toHaveBeenCalledTimes(readsAtRest)

        // Reconnecting starts one new reload cycle, then stops again if Standings still reports the old season.
        await act(async () => { page.setOffline(true) })
        await act(async () => { page.setOffline(false) })
        for (let i = 0; i < 4; i += 1) await act(async () => {})
        expect(state.retryTab).toHaveBeenCalledTimes(2)

        // A fresh Standings answer for the new season loads the new bracket without another Try Again press.
        state.read.mockResolvedValueOnce(semifinalsBracket('SeasonB'))
        await act(async () => { publishStandings('season-b') })
        expect(screen.getByRole('button', { name: 'Open SeasonB Team 1 versus SeasonB Team 4' })).toBeTruthy()
    } finally {
        consoleError.mockRestore()
    }
})

// One press of Try Again after a season rollover reloads Standings once, not twice.
it('reloads Standings only once per Try Again press after a season rollover', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
        publishStandings('season-a')
        const page = mountLeague()
        await act(async () => {})
        expect(screen.getByRole('button', { name: 'Open Alpha Team 1 versus Alpha Team 4' })).toBeTruthy()

        state.read.mockRejectedValue(new Error('The current season changed.'))
        await act(async () => { page.setOffline(true) })
        await act(async () => { page.setOffline(false) })
        expect(state.retryTab).toHaveBeenCalledTimes(1)

        state.retryTab.mockClear()
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try Again' })) })
        await act(async () => {})
        expect(state.retryTab).toHaveBeenCalledTimes(1)

        // Even if Standings answers with the same old season on retry, one press still reloads Standings once.
        state.retryTab.mockImplementation(() => {
            if (state.retryTab.mock.calls.length <= 10) publishStandings('season-a')
        })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try Again' })) })
        for (let i = 0; i < 4; i += 1) await act(async () => {})

        expect(state.retryTab).toHaveBeenCalledTimes(2)
        expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy()
    } finally {
        consoleError.mockRestore()
    }
})
