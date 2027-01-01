// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult, fireEvent } from '@testing-library/react'
import { elements, findByTestId } from '@/tests/helpers/dom-tree'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import OtherMatchupScreen from '@/components/screens/modals/matchup'
import type { Matchup } from '@/lib/scoring'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/Button', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/Button')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, Button: spyComponent('Button', original.Button) }
})
vi.mock('@/components/DaySelector', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/DaySelector')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, DaySelector: spyComponent('DaySelector', original.DaySelector) }
})
vi.mock('@/components/MatchupForecastSummary', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/MatchupForecastSummary')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, MatchupForecastSummary: spyComponent('MatchupForecastSummary', original.MatchupForecastSummary) }
})
vi.mock('@/components/MatchupLineupView', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/MatchupLineupView')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, LineupForDay: spyComponent('LineupForDay', original.LineupForDay), MatchupLineupView: spyComponent('MatchupLineupView', original.MatchupLineupView) }
})
vi.mock('@/components/OtherMatchups', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/OtherMatchups')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, OtherMatchups: spyComponent('OtherMatchups', original.OtherMatchups) }
})
vi.mock('@/components/ScoreCard', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ScoreCard')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, ScoreCard: spyComponent('ScoreCard', original.ScoreCard) }
})

const state = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn(), setDate: vi.fn(), canBack: true, freshness: 'fresh' as 'fresh' | 'refreshing' }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({ matchupId: 'other' }), useRouter: () => ({ back: state.back, replace: state.replace, push: state.push, canGoBack: () => state.canBack }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'actor' }, currentLeague: { id: 'league', timezone: 'America/New_York', ir_slots: 0, taxi_slots: 0, scoring_settings: { points: 1 } }, membershipValidated: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-matchup-data', () => ({ useMatchupData: () => payload() }))
vi.mock('@/components/ScoreBreakdownSheet', () => ({ ScoreBreakdownSheet: () => null }))
vi.mock('@/components/player/MatchupPlayerSheet', () => ({ MatchupPlayerSheet: () => null }))

const player = (id: string) => ({ rosterPlayerId: id, playerId: id, displayName: id, position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'BOS', injuryStatus: null, nbaId: null })
const lineup = (id: string) => ({ starters: [{ slotType: 'PG', player: player(id) }], bench: [player(`${id} Bench`)], benchSlots: 1, ir: [], taxi: [] })
const matchup = { id: 'other', weekNumber: 1, myTeamName: 'Owls', opponentTeamName: 'Foxes', myWins: 2, myLosses: 1, opponentWins: 1, opponentLosses: 2, myPoints: 100, opponentPoints: 90, myMemberId: 'a', opponentMemberId: 'b' } as Matchup
function payload() {
    return { timezone: 'America/New_York', leagueMatchups: [{ id: 'other', homeMemberId: 'a', awayMemberId: 'b', homeTeamName: 'Owls', awayTeamName: 'Foxes', homePoints: 100, awayPoints: 90, isMine: false, isFinalized: false }], matchup, myLineup: lineup('Jayson Tatum'), oppLineup: lineup('Jaylen Brown'), selectedDate: '2026-10-27', setSelectedDate: state.setDate, weekDays: [{ date: '2026-10-27', dayLabel: 'Tue', dateNum: 27, isToday: true, hasGames: true, playingTeams: ['BOS'] }],
        forecastState: { forecast: { teams: [{ memberId: 'a', currentPoints: 100, projectedFinal: 150, winProbability: 0.65 }, { memberId: 'b', currentPoints: 90, projectedFinal: 130, winProbability: 0.35 }], games: [] }, pending: false, error: false, stale: false },
        liveSnapshot: { todaysGames: [], freshness: state.freshness, liveStats: new Map(['Jayson Tatum', 'Jaylen Brown', 'Jayson Tatum Bench', 'Jaylen Brown Bench'].map(id => [id, { points: 12, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0, threeMade: 0, fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, doubleDouble: false, tripleDouble: false }])), teamMatchups: new Map() }, error: null, emptyConfirmed: false, refresh: () => {},
    }
}
let screen: RenderResult | undefined
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined; state.canBack = true; state.freshness = 'fresh'; vi.clearAllMocks() })
it('renders the shared Home components with plain position labels and no lineup actions', async () => {
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    expect(instanceOf('ScoreCard').props.matchup).toEqual(matchup)
    expect(instanceOf('MatchupForecastSummary').props.myMemberId).toBe('a')
    const lineup = instanceOf('MatchupLineupView')
    expect(lineup.props.hideSlotCounts).toBe(true)
    expect(lineup.props.autoSetControl).toBeUndefined()
    const hosts = elements(screen!.baseElement)
    expect(hosts.filter(node => String(node.getAttribute('aria-label') ?? '').startsWith('Select '))).toEqual([])
    const position = hosts.find(node => node.getAttribute('aria-label') === 'PG slot, Jayson Tatum')!
    expect(position.getAttribute('role')).toBeNull()
    // A position is a plain label: pressing it opens nothing.
    await act(async () => { fireEvent.click(position) })
    expect([state.push, state.replace].every(fn => fn.mock.calls.length === 0)).toBe(true)
    await act(async () => instanceOf('DaySelector').props.onSelect('2026-10-28'))
    expect(state.setDate).toHaveBeenCalledWith('2026-10-28')
})
it('removes the back row', async () => {
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    expect(instancesOf('Button')).toHaveLength(0)
})
it('passes league timezone to DaySelector and MatchupLineupView', async () => {
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    expect(instanceOf('DaySelector').props.timezone).toBe('America/New_York')
    expect(instanceOf('MatchupLineupView').props.timezone).toBe('America/New_York')
})
it('passes gamesReady to LineupForDay from game display state', async () => {
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    expect(instanceOf('LineupForDay').props.gamesReady).toBe(true)
    await act(async () => screen?.unmount())
    state.freshness = 'refreshing'
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    expect(instanceOf('LineupForDay').props.gamesReady).toBe(false)
})
it('opens another matchup from the shared strip below the lineup', async () => {
    await act(async () => { screen = render(React.createElement(MemoryRouter, null, React.createElement(OtherMatchupScreen))) })
    const strip = instanceOf('OtherMatchups')
    expect(strip.props.matchups).toEqual(payload().leagueMatchups)
    expect(strip.props.currentMatchupId).toBe('other')
    expect(elements(screen!.baseElement).filter(node => node.getAttribute('aria-current') === 'true')).toHaveLength(1)
    // The strip comes last on the screen, below the lineup.
    const stripNode = findByTestId(screen!.baseElement, 'other-matchups')
    expect(stripNode.parentElement!.lastElementChild).toBe(stripNode)
    await act(async () => strip.props.onOpen('next-matchup'))
    expect(state.replace).toHaveBeenCalledExactlyOnceWith({ pathname: '/(modals)/matchup', params: { matchupId: 'next-matchup', date: '2026-10-27' } })
})
it.skipIf(!process.env.PANCAKE_MATCHUP_STACK)('verifies the restored forecast and header layouts through the private stack', async () => {
    await import('../e2e/matchup-projection-layout.mjs')
}, 360000)
