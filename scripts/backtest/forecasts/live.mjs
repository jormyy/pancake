import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { loadWorld, runLeague } from '../pick-slots/backtest.mjs'
import { liveInputs } from './live-plays.mjs'
import { lineup, priorScores } from './matchups.mjs'
import { Measurements } from './metrics.mjs'
import { averageRows, projectionRow, seasonInputs, SOURCES } from './players.mjs'
import { sleeperArchive } from './sleeper-archive.mjs'

const [dir, split, referenceFile, source = 'season'] = process.argv.slice(2)
const fit = split === 'fit'
if (!dir || !['fit', 'holdout', 'confirm'].includes(split) || !SOURCES.includes(source)) {
    throw new Error('Usage: node scripts/backtest/forecasts/live.mjs DATA_DIR fit|holdout|confirm [REFERENCE_COMPUTE_TS [season|internal|sleeper|sleeper-prior]]')
}
const reference = referenceFile ? (await import(pathToFileURL(referenceFile).href)).computeForecast : null
const seasons = fit ? [2022, 2023, 2024] : [split === 'holdout' ? 2025 : 2026]
const leagues = fit ? 32 : 100
const world = loadWorld(dir, seasons.at(-1))
const metrics = new Measurements(), byWeek = new Map()
const coverage = { noAnchorStart: 0, disputedLiveStart: 0, scored: 0 }
const years = new Map(seasons.map(season => {
    const inputs = seasonInputs(dir, world, season, new Measurements())
    const live = liveInputs(dir, season, inputs)
    return [season, { ...inputs, ...live, archive: source.startsWith('sleeper') ? sleeperArchive(dir, season) : null }]
}))

function probability(result) {
    return result.tieProbability === 1 ? 0.5 : result.teams[0].winProbability
}

// Each worker freezes started games from its own morning forecast.
function score(context, morning, frame, outcome, week) {
    const labels = [`minute ${frame.minute}`, context.today === context.weekEnd ? 'closing day' : 'earlier days']
    if (!byWeek.has(week)) byWeek.set(week, new Measurements())
    for (const [name, worker] of [['matchup', computeForecast], ...reference ? [['reference', reference]] : []]) {
        const result = metrics.time(name, () => worker({ ...context, previous: morning[name] }))
        assert.ok(result.games.some(g => g.gameId === frame.anchor && g.remainingFraction > 0 && g.remainingFraction < 1))
        const p = probability(result)
        const record = (sink, label) => sink.probability(label, [p, 1 - p], [outcome, 1 - outcome])
        record(metrics, name)
        for (const label of labels) record(metrics, `${name} ${label}`)
        record(byWeek.get(week), name)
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
            const lineups = pair.flatMap(t => teams[t].lineups.filter(row => row.game_date >= today))
            const history = roster.map(({ player_id }) => ({ player_id, scores: priorScores(world, season, player_id, today) }))
            const future = dates.slice(day + 1).flatMap(date => inputs.games.get(date) ?? [])
            const opening = {
                matchupId: `${season}:${week}:${pair.join(':')}`, today, weekEnd: dates.at(-1), observedAt: `${today}T10:00:00Z`,
                teams: pair.map(t => ({ memberId: String(t), currentPoints: teams[t].before(today) })),
                games: [...inputs.games.get(today), ...future], roster, lineups, history,
                isFinalized: false, automaticMembers: [], templates: [], previous: null,
                seasonAverages: averageRows(inputs, roster, today),
                projections: lineups.map(row => projectionRow(inputs, source, row.player_id, today, row.game_date)),
            }
            const morning = { matchup: computeForecast(opening), reference: reference?.(opening) }
            for (const frame of usable) {
                const current = opening.teams.map((team, i) => ({ ...team, currentPoints: team.currentPoints +
                    teams[pair[i]].starts.reduce((sum, start) => sum + (frame.scores.get(start.key) ?? 0), 0) }))
                score({ ...opening, teams: current, observedAt: frame.observedAt, games: [...frame.schedule, ...future] },
                    morning, frame, outcome, week)
            }
        }
    }
}

for (let i = 1; i <= leagues; i++) {
    const league = fit ? i * 2 - 1 : (split === 'holdout' ? 500 : 700) + i * 2
    runLeague(world, league, () => {}, { week: replay })
}
const { scores, timings } = metrics.report()
for (const minute of [12, 24, 36, 42]) assert.ok(scores[`matchup minute ${minute}`]?.n, `Missing minute ${minute}`)
const weeks = [...byWeek].map(([week, group]) => ({ week: week + 1, ...group.report().scores }))
console.log(JSON.stringify({ split, source, leagues, seasons: Object.fromEntries([...years].map(([s, y]) => [s, y.coverage])),
    coverage, scores, timings, weeks }, null, 2))
