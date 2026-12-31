import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { replayWeek } from './matchups.mjs'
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

test('season odds beat projected points share on held-out 2025 rookie matchups', t => {
    const fixture = name => JSON.parse(readFileSync(new URL(`../../../tests/fixtures/identity/${name}-2025.json`, import.meta.url), 'utf8'))
    const games = fixture('games').games.map(g => ({ id: g.gameId, game_date: g.date, game_time: g.time,
        home_team: g.home, away_team: g.away, status: 'Scheduled' }))
    const gamesByDate = Map.groupBy(games, g => g.game_date)
    const teamDays = new Map()
    for (const game of games) {
        for (const team of [game.home_team, game.away_team]) {
            if (!teamDays.has(team)) teamDays.set(team, [])
            teamDays.get(team).push(game.game_date)
        }
    }
    for (const dates of teamDays.values()) dates.sort()
    // Linear draft with Yahoo scoring. All three picks fit the utility slots regardless of position.
    const teams = Array.from({ length: 10 }, () => [])
    const pairs = teams.flatMap((_, i) => teams.slice(i + 1).map((_, j) => [i, i + j + 1]))
    const players = new Map()
    for (const { pick, personId, games } of fixture('rookies').picks.slice(0, 30)) {
        teams[(pick - 1) % teams.length].push(personId)
        const lines = games.map(({ team, date, played, stats: s }) => ({ team, date, played: played === '1', position: 'G',
            points: s.points + 1.2 * s.reboundsTotal + 1.5 * s.assists + 3 * (s.steals + s.blocks) - s.turnovers }))
        players.set(personId, { lines, byDay: new Map(lines.map(line => [line.date, line])) })
    }
    // Only Monday mornings, before any results from that matchup are known.
    const weeks = Array.from({ length: 24 }, (_, w) => Array.from({ length: 7 }, (_, d) =>
        new Date(Date.UTC(2025, 9, 27 + 7 * w + d)).toISOString().slice(0, 10)))
    const world = { seasons: { 2025: { players: new Map() }, 2026: { weeks, teamDays, players } } }
    const metrics = new Measurements()
    for (const [week, [today]] of weeks.entries()) {
        const averages = new Map()
        for (const [id, { lines }] of players) {
            const prior = lines.filter(line => line.played && line.date < today)
            if (prior.length) averages.set(id, prior.reduce((sum, line) => sum + line.points, 0) / prior.length)
        }
        const inputs = { byDate: new Map([[today, averages]]), games: gamesByDate }
        replayWeek(world, 2026, week, teams, pairs, inputs, metrics, { automatic: false, reference: null, source: 'season' })
    }
    const { matchup, 'points share': share } = metrics.report().scores
    assert.equal(matchup.n, weeks.length * pairs.length)
    // Log loss penalizes confident misses even when the favorite still wins most of the time.
    t.diagnostic(`${matchup.n} Monday forecasts: log loss ${matchup.logLoss}, points share ${share.logLoss}`)
    assert.ok(matchup.logLoss < share.logLoss)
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
