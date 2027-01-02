// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { findByTestId, testIdOf } from '@/tests/helpers/dom-tree'
import { afterEach, expect, it, vi } from 'vitest'
import { MatchupForecastSummary } from '@/components/MatchupForecastSummary'
import { ScoreCard } from '@/components/ScoreCard'
import type { MatchupForecast, MatchupForecastDisplay } from '@/types/matchup-forecast'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

let screen: RenderResult
const text = () => [...screen.baseElement.querySelectorAll<HTMLElement>('span')].map(node => node.textContent).flat().join(' ')
afterEach(async () => { await act(async () => screen?.unmount()) })
const forecast = (): MatchupForecast => ({
    matchupId: 'matchup', modelVersion: 'independent-games-v1', status: 'available', stale: false,
    calculatedAt: '2026-10-25T19:30:00Z', inputRevision: 1, lineupBasis: 'Saved lineups and enabled automatic lineups',
    teams: [
        { memberId: 'mine', currentPoints: 5, projectedFinal: 42.5, winProbability: 0.73, remainingGames: 2, coveredGames: 2, variance: 10 },
        { memberId: 'other', currentPoints: 10, projectedFinal: 35.2, winProbability: 0.27, remainingGames: 1, coveredGames: 1, variance: 10 },
    ], tieProbability: 0, missingInputs: [], games: [],
})
const render = async (value: MatchupForecast | null, stale = false, pending = false) => act(async () => {
    screen = mount(React.createElement(MatchupForecastSummary, { forecast: value, stale, pending, error: false, myMemberId: 'mine', opponentMemberId: 'other' }))
})
it('shows shared final points and odds next to each team', async () => {
    await render(forecast())
    expect(text()).toContain('43 proj')
    expect(text()).toContain('73% win')
    expect(text()).toContain('35 proj')
    expect(text()).toContain('27% win')
    expect(text()).not.toContain('Updated')
    expect(text()).not.toContain('Saved lineups')
})
it('uses current scores when projected finals are unavailable', async () => {
    const value = forecast()
    value.status = 'limited'
    value.teams = value.teams.map(team => ({ ...team, projectedFinal: null, winProbability: null, coveredGames: 0 }))
    value.missingInputs = ['Projection unavailable: secret-player-id']
    await render(value)
    expect(text()).toContain('n/a proj')
    expect(text()).toContain('33% win')
    expect(text()).toContain('67% win')
    expect(text()).not.toContain('Limited forecast')
    expect(text()).not.toContain('50%')
    expect(text()).not.toContain('0.0 FP')
    expect(text()).not.toContain('secret-player-id')
})
it('keeps retained estimates compact during refresh', async () => {
    await render(forecast(), true, true)
    expect(text()).toContain('43 proj')
    expect(text()).not.toContain('Forecast out of date')
})
it('shows a missing cache without fabricated values', async () => {
    await render(null)
    expect(text()).toContain('pending')
    expect(text()).not.toContain('% win')
})

it.each(['mine', 'other'])('withholds invalidated odds after a 26–25 correction with %s on the left', async left => {
    const { estimateMatchup } = await import('@pancake/core')
    const final = (points: number, stale: boolean) => ({
        ...estimateMatchup([{ memberId: 'mine', currentPoints: points }, { memberId: 'other', currentPoints: 25 }], []),
        stale, games: [],
    })
    const won = left === 'mine'
    const matchup = {
        id: 'matchup', seasonId: 'season', seasonYear: 2026, weekNumber: 4, isFinalized: true, iWon: won,
        myMemberId: left, opponentMemberId: won ? 'other' : 'mine', myPoints: won ? 26 : 25, opponentPoints: won ? 25 : 26,
        myTeamName: won ? 'Kites' : 'Suns', opponentTeamName: won ? 'Suns' : 'Kites', myUsername: 'A', opponentUsername: 'B',
        myWins: 3, myLosses: 1, opponentWins: 1, opponentLosses: 3,
    }
    const card = (value: MatchupForecastDisplay, stale: boolean, pending = false) =>
        React.createElement(ScoreCard, { matchup }, React.createElement(MatchupForecastSummary, {
            forecast: value, stale, pending, error: false, myMemberId: matchup.myMemberId, opponentMemberId: matchup.opponentMemberId,
        }))
    const odds = () => {
        const bar = screen.getByRole('img')
        return {
            left: screen.getByTestId('matchup-odds-left').textContent,
            right: screen.getByTestId('matchup-odds-right').textContent,
            label: bar.getAttribute('aria-label'),
            leading: [...bar.children].map(child => child.classList.contains('leading')),
        }
    }

    const invalidated = final(24, true)
    screen = mount(card(invalidated, true))
    expect(screen.getByText(won ? 'Win' : 'Loss')).toBeTruthy()
    expect(screen.getByText('26')).toBeTruthy()
    expect(screen.getByText('25')).toBeTruthy()
    const waiting = { left: 'pending', right: 'pending', label: 'Win probability pending', leading: [] }
    expect.soft(odds()).toEqual(waiting)
    screen.rerender(card(invalidated, true, true))
    expect.soft(odds()).toEqual(waiting)

    const published = final(26, false)
    screen.rerender(card(published, false))
    const [leftOdds, rightOdds] = won ? ['100% win', '0% win'] : ['0% win', '100% win']
    const current = {
        left: leftOdds, right: rightOdds, label: `Win probability: ${leftOdds} to ${rightOdds}`,
        leading: [won, !won],
    }
    expect(odds()).toEqual(current)
    screen.rerender(card(published, true))
    expect(odds()).toEqual(current)
    screen.rerender(card(published, true, true))
    expect(odds()).toEqual(current)
})

it('shows saved odds even when a final projection is missing', async () => {
    const value = forecast()
    value.teams[1].projectedFinal = null
    value.teams[0].winProbability = 0.62
    await render(value)
    expect(text()).toContain('62% win')
    expect(text()).toContain('27% win')
})
it('uses current scores plus remaining projections for both teams', async () => {
    const { estimateMatchup } = await import('@pancake/core')
    const value = forecast()
    const scores = [{ memberId: 'mine', currentPoints: 322 }, { memberId: 'other', currentPoints: 309 }]
    const games = [{ gameId: 'a', playerId: 'a', memberId: 'mine', expectedPoints: 1394, variance: 10000, completed: false, eligible: true },
        { gameId: 'b', playerId: 'b', memberId: 'other', expectedPoints: 1460, variance: 10000, completed: false, eligible: true }]
    const estimate = estimateMatchup(scores, games)
    await render({ ...value, ...estimate })
    expect(text()).toContain('1716 proj')
    expect(text()).toContain('1769 proj')
    expect(text()).toContain(`${Math.round(estimate.teams[0].winProbability! * 100)}% win`)
    expect(estimate.teams[0].winProbability).toBeLessThan(0.5)
})

it.each([[620, 380, '62% win', '38% win'], [0, 0, '50% win', '50% win'], [100, 100, '50% win', '50% win']])('uses projected final shares without scoring history: %s vs %s', async (mine, other, mineLabel, otherLabel) => {
    const value = forecast()
    value.teams[0] = { ...value.teams[0], currentPoints: 200, projectedFinal: mine, winProbability: null }
    value.teams[1] = { ...value.teams[1], currentPoints: 50, projectedFinal: other, winProbability: null }
    value.missingInputs = ['Scoring history unavailable']
    await render(value)
    expect(text()).toContain(mineLabel)
    expect(text()).toContain(otherLabel)
    expect(text()).not.toContain('— win')
})
it('shows neutral odds for an existing forecast with no team inputs', async () => {
    await render({ ...forecast(), teams: [] })
    expect(text().match(/50% win/g)).toHaveLength(2)
})

it.each([0.68, 0.5, 0.95, 0.05])('places projections outside the odds and splits the bar at %s', async probability => {
    const value = forecast()
    value.teams[0].winProbability = probability
    value.teams[1].winProbability = 1 - probability
    await render(value)
    const summary = findByTestId(screen.baseElement, 'matchup-forecast')
    expect([...summary.children].map(child => testIdOf(child))).toEqual([
        'matchup-projection-left', 'matchup-odds-left', 'matchup-probability-bar', 'matchup-odds-right', 'matchup-projection-right',
    ])
    // The bar class fills the row; each portion grows by its share in the success (leading) or danger (trailing) color.
    const bar = findByTestId(screen.baseElement, 'matchup-probability-bar')
    expect(String(bar.className).split(' ')).toContain('bar')
    expect([...bar.children].map(child => [Math.round(Number((child as HTMLElement).style.flexGrow) * 1e6) / 1e6, String(child.className).split(' ')[0]])).toEqual([
        [Math.round(probability * 1e6) / 1e6, probability >= 0.5 ? 'leading' : 'trailing'],
        [Math.round((1 - probability) * 1e6) / 1e6, probability < 0.5 ? 'leading' : 'trailing'],
    ])
})

it('shows equal portions for a completed tie with zero outright win odds', async () => {
    const value = forecast()
    value.teams.forEach(team => { team.winProbability = 0 })
    value.tieProbability = 1
    await render(value)
    expect(text().match(/50% win/g)).toHaveLength(2)
})

it('marks only the team with substituted player-games as estimated', async () => {
    const value = forecast()
    value.status = 'limited'
    value.games = [{ gameId: 'live', playerId: 'player', memberId: 'mine', date: '2026-10-28',
        projection: 30, source: 'Season average estimate', sourceAt: null, remainingFraction: 0.53 }]
    value.missingInputs = ['Projection substituted: player:live']
    await render(value)
    expect(text()).toContain('~43 proj')
    expect(text()).toContain('35 proj')
    expect(text()).not.toContain('~35 proj')
})
