// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
import { invalidateScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { clearPersistentCaches, writePersistentCache } from '@/lib/persistent-cache'
import { notifyLeagueChange } from '@/lib/league-changes'
import type { PlayoffBracket } from '@/lib/bracket'

const state = vi.hoisted(() => ({
    tab: 'results', league: 'league', member: 'member', validated: true,
    read: vi.fn(), markReady: vi.fn(), push: vi.fn(),
}))
vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.read }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: state.push }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: state.member, leagues: { id: state.league } }, currentLeague: { id: state.league }, membershipValidated: state.validated,
}) }))
vi.mock('@/components/league/draft-room/useDraftActivity', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/league/draft-room/useDraftActivity')>()
    return { useDraftActivity: (key: string | null) => ({ ...original.useDraftActivity(key), markReady: state.markReady }) }
})
vi.mock('@/hooks/use-league-screen-state', () => ({ useLeagueScreenState: () => ({
    tab: state.tab, current: { id: state.member }, currentLeague: { id: state.league },
    isTabLoaded: true, isOnline: true, standings: [],
}) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))
vi.mock('@/components/league/LeagueStandings', () => ({ StandingsTable: () => 'Standings' }))
vi.mock('@/components/league/SettingsPanel', () => ({ SettingsPanel: () => 'Settings' }))
vi.mock('@/components/ui', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return { Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), SegmentedControl: mockHost('Tabs'),
        Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('Loading'), usePageMetrics: () => ({ padX: 16 }) }
})
vi.mock('@/components/Motion', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return { PressButton: mockHost('PressButton') }
})

const results = () => screenScope('league', state.league, state.member, { tab: 'results', limit: 20 })
function publish(seasonId: string, current = true) {
    const context = { memberId: state.member, member: { user_id: sessionOwner() }, leagueId: state.league,
        seasonId, season: { id: seasonId, is_current: current }, stale: false }
    saveScreenView(results(), { context, standings: [] }, '1')
}
function answer(team: string): PlayoffBracket {
    return { quarterfinals: [], semifinals: [], champion: team, final: {
        id: team, round: 'final', weekNumber: 20, homeId: 'home', homeName: team, homePoints: 7,
        awayId: 'away', awayName: 'Visitors', awayPoints: 1, winnerId: 'home', isFinalized: true,
    } }
}
function mount() {
    const commits: string[] = []
    const page = () => React.createElement(React.Profiler, { id: 'league', onRender: () => {
        commits.push(document.getElementById('league-panel-bracket')?.textContent ?? '')
    } }, React.createElement(LeagueScreen))
    const view = render(page())
    return { commits, select: (tab: string) => { state.tab = tab; view.rerender(page()) } }
}

beforeEach(() => {
    Object.assign(state, { tab: 'results', league: 'league', member: 'member', validated: true })
    setSessionOwner('viewer')
    state.read.mockReset().mockResolvedValue(answer('Current'))
    publish('season')
})
afterEach(() => {
    cleanup()
    clearPersistentCaches()
    setSessionOwner(null)
    vi.clearAllMocks()
})

it('opens from either parent on the first commit, sharing one read without arming draft actions', async () => {
    const page = mount()
    await act(async () => {})
    expect(state.read).toHaveBeenCalledExactlyOnceWith('league', 'season')
    expect(screen.queryByRole('button', { name: /versus/ })).toBeNull()
    for (const parent of ['results', 'settings']) {
        page.select(parent)
        page.commits.length = 0
        page.select('bracket')
        expect(page.commits[0]).toContain('Current')
        expect(screen.getByRole('button', { name: 'Open Current versus Visitors' })).toBeTruthy()
    }
    expect(state.read).toHaveBeenCalledTimes(1)
    expect(state.markReady).not.toHaveBeenCalled()
    expect(state.push).not.toHaveBeenCalled()
})

it('joins a pending read and discards it when standings invalidate, even within the same season', async () => {
    const first = Promise.withResolvers<PlayoffBracket>()
    state.read.mockReturnValueOnce(first.promise)
    const page = mount()
    expect(state.read).toHaveBeenCalledTimes(1)
    page.select('bracket')
    expect(state.read).toHaveBeenCalledTimes(1)
    act(() => invalidateScreenView(results()))
    await act(async () => first.resolve(answer('Retired')))
    await act(async () => publish('season'))
    expect(state.read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: /Current versus/ })).toBeTruthy()
    expect(page.commits.join('')).not.toContain('Retired')
})

it('rejects old disk and previous season results on every commit, including the replacement read', async () => {
    writePersistentCache('pancake:bracket:v1:member:league', { bracket: answer('Legacy') })
    const page = mount()
    await act(async () => {})
    page.select('bracket')
    await act(async () => {})
    expect(page.commits.join('')).not.toContain('Legacy')
    expect(screen.getByRole('button', { name: /Current versus/ })).toBeTruthy()
    page.commits.length = 0
    const replacement = Promise.withResolvers<PlayoffBracket>()
    state.read.mockReturnValueOnce(replacement.promise)
    act(() => publish('next'))
    expect(state.read).toHaveBeenLastCalledWith('league', 'next')
    await act(async () => replacement.resolve(answer('Next')))
    expect(page.commits.join('')).not.toContain('Current')
    expect(screen.getByRole('button', { name: /Next versus/ })).toBeTruthy()
})

it('withdraws an invalidated final while waiting for a live score or season change', async () => {
    state.tab = 'bracket'
    const page = mount()
    await act(async () => {})
    expect(screen.getByRole('button', { name: /Current versus/ })).toBeTruthy()
    act(() => notifyLeagueChange('league', { topic: 'score', scopes: [{ season_id: 'other' }] }))
    expect(state.read).toHaveBeenCalledTimes(1)
    const next = Promise.withResolvers<PlayoffBracket>()
    state.read.mockReturnValueOnce(next.promise)
    page.commits.length = 0
    act(() => notifyLeagueChange('league', { topic: 'score', scopes: [{ season_id: 'season' }] }))
    expect(screen.queryByRole('button', { name: /Current versus/ })).toBeNull()
    await act(async () => next.resolve(answer('Corrected')))
    expect(page.commits.join('')).not.toContain('Current')
    expect(screen.getByRole('button', { name: /Corrected versus/ })).toBeTruthy()
    state.read.mockReturnValueOnce(new Promise(() => {}))
    act(() => notifyLeagueChange('league', { topic: 'inventory', scopes: null, details: [{ resource: 'season', season_id: 'next' }] }))
    expect(screen.queryByRole('button', { name: /Corrected versus/ })).toBeNull()
})

it.each(['account', 'member', 'league'] as const)('withholds results when the %s changes until the new selection is validated', async changed => {
    state.tab = 'bracket'
    const page = mount()
    await act(async () => {})
    expect(screen.getByRole('button', { name: /Current versus/ })).toBeTruthy()
    page.commits.length = 0
    state.validated = false
    act(() => {
        if (changed === 'account') setSessionOwner('replacement')
        else state[changed] = 'replacement'
        page.select('bracket')
    })
    act(() => publish('season', false))
    state.validated = true
    page.select('bracket')
    expect(state.read).toHaveBeenCalledTimes(1)
    state.read.mockResolvedValue(answer('Replacement'))
    await act(async () => publish('season'))
    expect(page.commits.join('')).not.toContain('Current')
    expect(screen.getByRole('button', { name: /Replacement versus/ })).toBeTruthy()
})
