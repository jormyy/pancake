import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { loadWorld, runLeague } from '../pick-slots/backtest.mjs'
import { liveInputs } from './live-plays.mjs'
import { lineup, priorScores } from './matchups.mjs'
import { Measurements } from './metrics.mjs'
import { seasonInputs } from './players.mjs'

const { estimateMatchup, sampleScoringVariation } = createRequire(import.meta.url)('@pancake/core')
const [dir, split, multiplier] = process.argv.slice(2)
const grid = [0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4]
const fit = split === 'fit'
if (!dir || !['fit', 'holdout', 'confirm'].includes(split) || (fit ? multiplier !== undefined : !grid.includes(Number(multiplier)))) {
    throw new Error('Usage: node scripts/backtest/forecasts/live.mjs DATA_DIR fit | DATA_DIR holdout|confirm FROZEN_MULTIPLIER')
}
const seasons = fit ? [2022, 2023, 2024] : [split === 'holdout' ? 2025 : 2026]
const leagues = fit ? 32 : 100
const factors = fit ? grid : [Number(multiplier)]
const world = loadWorld(dir, seasons.at(-1))
const metrics = new Measurements(), byWeek = new Map()
const coverage = { noAnchorStart: 0, disputedLiveStart: 0, scored: 0 }
const years = new Map(seasons.map(season => {
    const inputs = seasonInputs(dir, world, season, new Measurements())
    const live = liveInputs(dir, season, inputs)
    return [season, { ...inputs, ...live }]
}))

function probability(result) {
    return result.tieProbability === 1 ? 0.5 : result.teams[0].winProbability
}

// Only the in-progress component changes. Future starts retain the worker's
// calibrated spread. Reuse its CDF and check reconstruction against each call.
function rescore(result, frame, variations, factors) {
    let live = 0
    for (const game of result.games) if (frame.live.has(game.gameId)) {
        live += variations.get(game.playerId) * game.remainingFraction
    }
    const totals = result.teams.map(t => ({ memberId: t.memberId, currentPoints: t.projectedFinal }))
    const variance = result.teams[0].variance + result.teams[1].variance
    const price = factor => probability(estimateMatchup(totals, [{ memberId: totals[0].memberId,
        gameId: frame.anchor, playerId: 'combined', expectedPoints: 0, variance: variance + (factor - 1) * live,
        eligible: true, completed: false }]))
    assert.equal(price(1), probability(result))
    return factors.map(price)
}

function score(context, frame, variations, outcome, week) {
    const result = metrics.time('computeForecast', () => computeForecast(context))
    assert.ok(result.games.some(g => g.gameId === frame.anchor && g.remainingFraction > 0 && g.remainingFraction < 1))
    const p = probability(result)
    const labels = [`minute ${frame.minute}`, context.today === context.weekEnd ? 'closing day' : 'earlier days']
    const record = (sink, name, value) => sink.probability(name, [value, 1 - value], [outcome, 1 - outcome])
    record(metrics, 'matchup', p)
    for (const label of labels) record(metrics, label, p)
    const candidates = rescore(result, frame, variations, factors)
    if (fit) {
        candidates.forEach((value, i) => record(metrics, `live ×${factors[i]}`, value))
    } else {
        const [candidate] = candidates
        record(metrics, 'candidate', candidate)
        for (const label of labels) record(metrics, `candidate ${label}`, candidate)
        if (!byWeek.has(week)) byWeek.set(week, new Measurements())
        record(byWeek.get(week), 'current', p)
        record(byWeek.get(week), 'rescaled', candidate)
    }
    coverage.scored++
}

function replay(season, week, active, pairs) {
    const inputs = years.get(season)
    if (!inputs) return
    const year = world.seasons[season], dates = year.weeks[week]
    if (!inputs.byDate.has(dates[0])) return
    const teams = active.map((ids, t) => {
        const saved = lineup(year, ids, String(t), dates, inputs, false)
        // Lock each start to the scheduled team at lineup selection. A DNP or
        // departure scores zero, not the player's points for a different team.
        const starts = saved.lineups.map(row => {
            const team = saved.roster.find(p => p.player_id === row.player_id).nba_team
            const game = inputs.games.get(row.game_date).find(g => g.home_team === team || g.away_team === team)
            return { date: row.game_date, id: game.id, key: `${game.id}:${row.player_id}` }
        })
        const before = date => starts.reduce((sum, start) => sum + (start.date < date ? inputs.finals.get(start.key) ?? 0 : 0), 0)
        return { ...saved, starts, before }
    })
    for (const pair of pairs) {
        const [a, b] = pair.map(t => teams[t].before('9999-12-31'))
        const outcome = a === b ? 0.5 : Number(a > b)
        const roster = pair.flatMap(t => teams[t].roster)
        for (const [day, today] of dates.entries()) {
            const frames = inputs.frames.get(today)
            if (!frames) continue
            const starts = pair.flatMap(t => teams[t].starts.filter(start => start.date === today))
            if (!starts.some(start => start.id === frames[0].anchor)) { coverage.noAnchorStart += frames.length; continue }
            const usable = frames.filter(frame => !starts.some(start => frame.disputed.has(start.key)))
            coverage.disputedLiveStart += frames.length - usable.length
            if (!usable.length) continue
            const averages = inputs.byDate.get(today)
            const lineups = pair.flatMap(t => teams[t].lineups.filter(row => row.game_date >= today))
            const history = roster.map(({ player_id }) => ({ player_id, scores: priorScores(world, season, player_id, today) }))
            const variations = new Map(history.map(row => [row.player_id, sampleScoringVariation(row.scores)?.variance ?? 0]))
            const future = dates.slice(day + 1).flatMap(date => inputs.games.get(date) ?? [])
            const morning = {
                matchupId: `${season}:${week}:${pair.join(':')}`, today, weekEnd: dates.at(-1), observedAt: `${today}T10:00:00Z`,
                teams: pair.map(t => ({ memberId: String(t), currentPoints: teams[t].before(today) })),
                games: [...inputs.games.get(today), ...future], roster, lineups, history,
                isFinalized: false, automaticMembers: [], templates: [], previous: null,
                projections: lineups.map(row => ({ player_id: row.player_id, requested_date: row.game_date,
                    projection_date: row.game_date, projection_source_label: 'Season Avg', projection_fetched_at: null,
                    projection_is_fresh: true, projection_fantasy_points: averages.get(row.player_id) })),
            }
            const previous = computeForecast(morning)
            for (const frame of usable) {
                const current = morning.teams.map((team, i) => ({ ...team, currentPoints: team.currentPoints +
                    teams[pair[i]].starts.reduce((sum, start) => sum + (frame.scores.get(start.key) ?? 0), 0) }))
                score({ ...morning, previous, teams: current, observedAt: frame.observedAt, games: [...frame.schedule, ...future] },
                    frame, variations, outcome, week)
            }
        }
    }
}

for (let i = 1; i <= leagues; i++) {
    const league = fit ? i * 2 - 1 : (split === 'holdout' ? 500 : 700) + i * 2
    runLeague(world, league, () => {}, { week: replay })
}
const { scores, timings } = metrics.report()
for (const minute of [12, 24, 36, 42]) assert.ok(scores[`minute ${minute}`]?.n, `Missing minute ${minute}`)
const weeks = [...byWeek].map(([week, group]) => ({ week: week + 1, ...group.report().scores }))
console.log(JSON.stringify({ split, leagues, factors, seasons: Object.fromEntries([...years].map(([s, y]) => [s, y.coverage])),
    coverage, scores, timings, weeks }, null, 2))
