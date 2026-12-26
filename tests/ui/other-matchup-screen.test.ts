import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import OtherMatchupScreen from '@/components/screens/modals/matchup'
import { Button } from '@/components/ui/Button'
import { ScoreCard } from '@/components/ScoreCard'
import { MatchupLineupView } from '@/components/MatchupLineupView'
import { MatchupForecastSummary } from '@/components/MatchupForecastSummary'
import { DaySelector } from '@/components/DaySelector'
import { OtherMatchups } from '@/components/OtherMatchups'
import type { Matchup } from '@/lib/scoring'

const state = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn(), setDate: vi.fn(), canBack: true }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({ matchupId: 'other' }), useRouter: () => ({ back: state.back, replace: state.replace, push: state.push, canGoBack: () => state.canBack }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'actor' }, currentLeague: { id: 'league', ir_slots: 0, taxi_slots: 0, scoring_settings: { points: 1 } }, membershipValidated: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-matchup-data', () => ({ useMatchupData: () => payload() }))
vi.mock('@/components/ScoreBreakdownSheet', () => ({ ScoreBreakdownSheet: () => null }))
vi.mock('@/components/player/MatchupPlayerSheet', () => ({ MatchupPlayerSheet: () => null }))

const player = (id: string) => ({ rosterPlayerId: id, playerId: id, displayName: id, position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'BOS', injuryStatus: null, nbaId: null })
const lineup = (id: string) => ({ starters: [{ slotType: 'PG', player: player(id) }], bench: [player(`${id} Bench`)], benchSlots: 1, ir: [], taxi: [] })
const matchup = { id: 'other', weekNumber: 1, myTeamName: 'Owls', opponentTeamName: 'Foxes', myWins: 2, myLosses: 1, opponentWins: 1, opponentLosses: 2, myPoints: 100, opponentPoints: 90, myMemberId: 'a', opponentMemberId: 'b' } as Matchup
function payload() {
    return { leagueMatchups: [{ id: 'other', homeMemberId: 'a', awayMemberId: 'b', homeTeamName: 'Owls', awayTeamName: 'Foxes', homePoints: 100, awayPoints: 90, isMine: false, isFinalized: false }], matchup, myLineup: lineup('Jayson Tatum'), oppLineup: lineup('Jaylen Brown'), selectedDate: '2026-10-27', setSelectedDate: state.setDate, weekDays: [{ date: '2026-10-27', dayLabel: 'Tue', dateNum: 27, isToday: true, hasGames: true, playingTeams: ['BOS'] }],
        forecastState: { forecast: { teams: [{ memberId: 'a', currentPoints: 100, projectedFinal: 150, winProbability: 0.65 }, { memberId: 'b', currentPoints: 90, projectedFinal: 130, winProbability: 0.35 }], games: [] }, pending: false, error: false, stale: false },
        liveSnapshot: { todaysGames: [], freshness: 'fresh', liveStats: new Map(['Jayson Tatum', 'Jaylen Brown', 'Jayson Tatum Bench', 'Jaylen Brown Bench'].map(id => [id, { points: 12, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0, threeMade: 0, fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, doubleDouble: false, tripleDouble: false }])), teamMatchups: new Map() }, error: null, emptyConfirmed: false, refresh: () => {},
    }
}
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer | undefined
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined; state.canBack = true; vi.clearAllMocks() })
it('renders the shared Home components with plain position labels and no lineup actions', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchupScreen)) })
    expect(screen!.root.findByType(ScoreCard).props.matchup).toEqual(matchup)
    expect(screen!.root.findByType(MatchupForecastSummary).props.myMemberId).toBe('a')
    const lineup = screen!.root.findByType(MatchupLineupView)
    expect(lineup.props.hideSlotCounts).toBe(true)
    expect(lineup.props.autoSetControl).toBeUndefined()
    const hosts = screen!.root.findAll(node => typeof node.type === 'string')
    expect(hosts.filter(node => String(node.props['aria-label'] ?? '').startsWith('Select '))).toEqual([])
    const position = hosts.find(node => node.props['aria-label'] === 'PG slot, Jayson Tatum')!
    expect(position.props.role).toBeUndefined()
    expect(position.props.onClick).toBeUndefined()
    await act(async () => screen!.root.findByType(DaySelector).props.onSelect('2026-10-28'))
    expect(state.setDate).toHaveBeenCalledWith('2026-10-28')
})
it('removes the back row', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchupScreen)) })
    expect(screen!.root.findAllByType(Button)).toHaveLength(0)
})
it('opens another matchup from the shared strip below the lineup', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchupScreen)) })
    const strip = screen!.root.findByType(OtherMatchups)
    expect(strip.props.matchups).toEqual(payload().leagueMatchups)
    expect(strip.props.currentMatchupId).toBe('other')
    expect(screen!.root.findAll(node => typeof node.type === 'string' && node.props['aria-current'] === 'true')).toHaveLength(1)
    const content = strip.parent!
    expect(content.children.at(-1)).toBe(strip)
    await act(async () => strip.props.onOpen('next-matchup'))
    expect(state.replace).toHaveBeenCalledExactlyOnceWith({ pathname: '/(modals)/matchup', params: { matchupId: 'next-matchup', date: '2026-10-27' } })
})
it.skipIf(!process.env.PANCAKE_MATCHUP_STACK)('verifies the restored forecast and header layouts through the private stack', async () => {
    await import('../e2e/matchup-projection-layout.mjs')
}, 360000)
