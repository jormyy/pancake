import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { Measurements } from './metrics.mjs'
import { asOf, projectionRow } from './players.mjs'
import { sleeperPoints } from './sleeper-archive.mjs'

const captured = JSON.parse(readFileSync(new URL('../../../tests/fixtures/matchup-forecast-justin.json', import.meta.url), 'utf8'))

// The calibration audit compares the same saved starts with no provider coverage.
// The second roster includes one zero estimate, not a season average.
const input = { ...captured, automaticMembers: [], previous: null, projections: [],
    games: captured.games.filter(game => Date.parse(game.game_time) > Date.parse(captured.observedAt)) }

test('the audited worker keeps the saved points and spreads both sides by the league scoring level', () => {
    const { teams, status } = computeForecast(input)
    assert.equal(status, 'limited')
    assert.deepEqual(teams.map(team => team.projectedFinal), [1163.25, 1274.27])
    // Independent normal CDF: margin -111.02 over 59 starts of (28.275641 / 2)² × 1.8,
    // from the 39 averages off taxi and four days left = 21,227.04029 square fantasy points.
    assert.ok(Math.abs(teams[0].winProbability - 0.223029201) < 1e-6, String(teams[0].winProbability))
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

test('a replayed forecast never reads provider news from after its morning', () => {
    const url = new URL('../../../supabase/functions/sync-sleeper-projections/fixtures/week-2026-1.json', import.meta.url)
    const rows = JSON.parse(readFileSync(url, 'utf8'))
    const saved = name => rows.filter(row => `${row.player.first_name} ${row.player.last_name}` === name && row.date <= '2026-10-23')
        .map(row => ({ date: row.date, points: sleeperPoints(row.stats) })).sort((a, b) => a.date.localeCompare(b.date))
    // James is projected for 32.63 on October 20 and 36.28 on October 22. Conley is
    // projected for 3.53 on October 20 and ruled out on October 23.
    const james = saved('LeBron James'), conley = saved('Mike Conley')
    assert.deepEqual(['2026-10-19', '2026-10-21', '2026-10-22'].map(today => asOf(james, today)), [null, 32.63, 36.28])
    assert.deepEqual(['2026-10-22', '2026-10-23'].map(today => asOf(conley, today)), [3.53, 0])
    assert.deepEqual(['2026-10-22', '2026-10-23'].map(today => asOf(conley, today, true)), [3.53, 3.53])

    const forms = days => new Map(days.map(day => [day, new Map([['james', 30]])]))
    const days = ['2026-10-29', '2026-10-30'], world = { archive: new Map([['james', james]]), internal: forms(days), byDate: forms(days) }
    const read = today => projectionRow(world, 'sleeper', 'james', today, '2026-11-01')
    assert.deepEqual([read('2026-10-29').projection_fantasy_points, read('2026-10-29').projection_source_label], [36.28, 'Sleeper (RotoWire)'])
    assert.deepEqual([read('2026-10-30').projection_fantasy_points, read('2026-10-30').projection_source_label], [30, 'Internal Projection'])
})
