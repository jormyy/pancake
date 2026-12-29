import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { Measurements } from './metrics.mjs'

const captured = JSON.parse(readFileSync(new URL('../../../tests/fixtures/matchup-forecast-justin.json', import.meta.url), 'utf8'))

// The calibration audit compares the same saved starts with no provider coverage.
// The second roster includes one zero estimate, not a season average.
const input = { ...captured, automaticMembers: [], previous: null, projections: [],
    games: captured.games.filter(game => Date.parse(game.game_time) > Date.parse(captured.observedAt)) }

test('season-average uncertainty softens both sides of the saved matchup without changing the points', () => {
    const { teams, status } = computeForecast(input)
    assert.equal(status, 'limited')
    assert.deepEqual(teams.map(team => team.projectedFinal), [1163.25, 1274.27])
    // Independent normal CDF: margin -111.02, sum of the 58 scaled sample variances
    // plus the one unscaled variance = 33,522.83665 square fantasy points.
    assert.ok(Math.abs(teams[0].winProbability - 0.272137724) < 1e-6, String(teams[0].winProbability))
    assert.equal(teams[0].winProbability + teams[1].winProbability, 1)
})

test('the backtest scores one binary outcome per matchup and counts a tie as half a win', () => {
    const metrics = new Measurements()
    const odds = computeForecast(input).teams.map(t => t.winProbability)
    metrics.probability('home', odds, [0.5, 0.5])
    const { home } = metrics.report().scores
    assert.equal(home.n, 1)
    assert.ok(Math.abs(home.brier - (odds[0] - 0.5) ** 2) < 1e-6)
    assert.ok(Math.abs(home.logLoss + Math.log(odds[0] * odds[1]) / 2) < 1e-6)
    assert.ok(Math.abs(home.ece - Math.abs(odds[0] - 0.5)) < 1e-6)
})

test('the draft audit scores all three prices when a pick lands across a tier boundary', () => {
    // League 2, 2024-25 after eight weeks: team 8's pick had 2,000 simulated
    // placements, then landed fourth of ten (one third early, two thirds mid).
    const metrics = new Measurements()
    metrics.probability('tier', [1207 / 3000, 1552 / 3000, 241 / 3000], [1 / 3, 2 / 3, 0])
    assert.deepEqual(metrics.report().scores.tier, { n: 1, brier: 0.033515, logLoss: 0.74287, ece: 0.099556 })
})
