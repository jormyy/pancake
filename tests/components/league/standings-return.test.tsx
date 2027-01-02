// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import LeagueScreen from '@/components/screens/tabs/league'
import { TabEntryContext } from '@/contexts/kept-tab'
import type { StandingRow } from '@/lib/scoring'
import { setSessionOwner } from '@/lib/session-cache-registry'

const team = (memberId: string, teamName: string, wins: number, losses: number, pointsFor: number, pointsAgainst: number, maxPointsFor: number): StandingRow =>
    ({ memberId, teamName, wins, losses, ties: 0, pointsFor, pointsAgainst, maxPointsFor })
const app = vi.hoisted(() => ({ width: 0, openTeamRoster: vi.fn() }))

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: app.width, height: 768 }) }))
vi.mock('@/hooks/use-league-screen-state', () => ({
    useLeagueScreenState: () => ({
        tab: 'results', current: { id: 'mine' }, currentLeague: { id: 'league', status: 'active', playoff_entrants: 2 },
        isTabLoaded: true, isTabLoading: false, isOnline: true, handleTabChange: vi.fn(), openTeamRoster: app.openTeamRoster,
        standings: [
            team('mine', 'Comets', 9, 2, 1204.5, 1101.25, 1388),
            team('rival', 'Brooklyn', 7, 4, 1262.75, 1180.5, 1401.5),
            team('third', 'Night Owls', 5, 6, 1149, 1207.75, 1333.25),
        ],
    }),
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))
vi.mock('@/components/league/LeaguePlayoffs', () => ({ LeaguePlayoffs: () => null }))

const league = (entry: string) => <TabEntryContext value={entry}><LeagueScreen /></TabEntryContext>
const list = () => screen.getByRole('list', { name: /^Regular season standings/ })
const order = () => screen.getAllByRole('button', { name: /^Rank / }).map(row => /^Rank \d+, ([^,]+)/.exec(row.getAttribute('aria-label')!)![1])
function sortByPointsAgainst() {
    fireEvent.click(screen.getByRole('button', { name: /^Sort standings by points against/ }))
    expect(order()).toEqual(['Comets', 'Brooklyn', 'Night Owls'])
    fireEvent.click(screen.getByRole('button', { name: /^Sort standings by points against/ }))
    expect(order()).toEqual(['Night Owls', 'Brooklyn', 'Comets'])
}

beforeEach(() => { setSessionOwner('account') })
afterEach(() => { cleanup(); vi.clearAllMocks() })

// From the request that every screen come back as it was left: a roster replaces League, and Back must show the
// chosen order again at every width. A new visit starts from the record.
it.each([390, 1366, 1920])('keeps the chosen Standings order after a roster and Back at %ipx', width => {
    app.width = width
    const first = render(league('standings'))
    sortByPointsAgainst()
    fireEvent.click(screen.getByRole('button', { name: /Brooklyn/ }))
    expect(app.openTeamRoster).toHaveBeenCalledExactlyOnceWith('rival', 'Brooklyn')
    first.unmount()

    const back = render(league('standings'))
    expect(order()).toEqual(['Night Owls', 'Brooklyn', 'Comets'])
    expect(list().getAttribute('aria-label')).toBe('Regular season standings, 3 teams, sorted by points against descending')
    back.unmount()

    render(league('another visit'))
    expect(order()).toEqual(['Comets', 'Brooklyn', 'Night Owls'])
    expect(list().getAttribute('aria-label')).toBe('Regular season standings, 3 teams, sorted by wins descending')
})

// The same request asks that nothing from an earlier sign-in stays on screen. The league and team are the same after
// one person signs out and in again, so only the session can tell League to start over.
it('starts Standings over when the same person signs out and back in', () => {
    app.width = 1366
    render(league('standings'))
    sortByPointsAgainst()
    act(() => { setSessionOwner(null); setSessionOwner('account') })
    expect(order()).toEqual(['Comets', 'Brooklyn', 'Night Owls'])
    expect(list().getAttribute('aria-label')).toBe('Regular season standings, 3 teams, sorted by wins descending')
})
