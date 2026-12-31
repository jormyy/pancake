import fs from 'node:fs'
import path from 'node:path'
import { normalizeName } from '../../../supabase/functions/_shared/nameMatch.ts'
import { fantasyPoints, gameDay, SCORING } from '../pick-slots/backtest.mjs'

const columns = Object.keys(SCORING)
const stats = ['points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers', 'three_pointers_made',
    'field_goals_made', 'field_goals_attempted', 'free_throws_made', 'free_throws_attempted']
const weights = Object.fromEntries(stats.map((key, i) => [key, SCORING[columns[i]]]))
export const box = (dir, year) => fs.readFileSync(path.join(dir, `box_${year}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line))

// Match the season view's one decimal for points, rebounds and assists. The
// internal four-week fallback rounds each stat to two places before scoring.
function projected(rows, season) {
    const line = {}
    for (const key of columns) {
        const sum = rows.reduce((total, row) => total + row[key], 0)
        const places = ['pts', 'reb', 'ast'].includes(key) ? 10 : 100
        line[key] = season ? Math.round(sum * places / rows.length) / places : Number((sum / rows.length).toFixed(2))
    }
    return Math.round(fantasyPoints(line) * 100) / 100
}

// Each saved value precedes that day's first tip, including on a player's debut.
export function seasonInputs(dir, world, season, metrics) {
    const year = world.seasons[season]
    const games = new Map(), history = new Map(), byDate = new Map(), internal = new Map()
    const rows = box(dir, season).sort((a, b) => a.d.localeCompare(b.d))
    const daily = Map.groupBy(rows, row => gameDay(row.d))
    for (const [date, lines] of daily) {
        for (const row of lines) {
            if (!games.has(row.g)) games.set(row.g, { id: row.g, game_date: date, game_time: row.d, status: 'Scheduled',
                started_at: null, live_scoreboard_elapsed_seconds: null, live_stats_elapsed_seconds: null, home_team: row.t, away_team: null })
            const game = games.get(row.g)
            if (row.t !== game.home_team) game.away_team = row.t
        }
        if (year.days.includes(date)) {
            const week = year.weeks.findIndex(days => days.includes(date))
            const start = year.weeks[Math.max(0, week - 3)][0]
            const values = new Map(), recentForm = new Map()
            for (const [id, prior] of history) {
                values.set(id, projected(prior, true))
                const recent = prior.filter(row => gameDay(row.d) >= start)
                if (recent.length) recentForm.set(id, projected(recent, false))
            }
            byDate.set(date, values)
            internal.set(date, recentForm)
            for (const line of lines) {
                if (line.dnp || !line.min) continue
                const prior = history.get(line.a) ?? []
                const recent = prior.filter(row => gameDay(row.d) >= start)
                const actual = fantasyPoints(line)
                if (!recent.length) continue
                const average = metrics.time('season arithmetic', () => projected(prior, true))
                const internal = metrics.time('internal arithmetic', () => projected(recent, false))
                const shorter = metrics.time('last five arithmetic', () => projected(recent.slice(-5), false))
                metrics.points('season average', average, actual)
                metrics.points('internal', internal, actual)
                metrics.points('last five', shorter, actual)
                const priorYear = world.seasons[season - 1].players.get(line.a)?.lines ?? []
                const scores = [...priorYear.filter(l => l.played).map(l => l.points), ...prior.map(fantasyPoints)].slice(-30)
                const mean = metrics.time('recent arithmetic', () => scores.reduce((sum, x) => sum + x, 0) / scores.length)
                metrics.points('recent games', mean, actual)
                const shrunk = (internal * recent.length + 5 * average) / (recent.length + 5)
                metrics.points('internal plus five season games', shrunk, actual)
            }
        }
        for (const line of lines) if (!line.dnp && line.min > 0) {
            if (!history.has(line.a)) history.set(line.a, [])
            history.get(line.a).push(line)
        }
    }
    return { byDate, internal, games: Map.groupBy([...games.values()].filter(g => g.away_team), g => g.game_date) }
}

// The archive holds each game's last version, with news a forecast made days earlier
// could not have. Carry the player's newest row up to today forward instead of reading ahead.
// Even today's row can hold a scratch from after the morning; `strict` stops at yesterday.
export function asOf(rows, today, strict = false) {
    const row = rows?.findLast(row => strict ? row.date < today : row.date <= today)
    return row && Date.parse(today) - Date.parse(row.date) <= 7 * 86_400_000 ? row.points : null
}

export const SOURCES = ['season', 'internal', 'sleeper', 'sleeper-prior']

// The dated projection row a worker would read this morning, in the production order:
// Sleeper, then the four-week internal average, then the season average.
export function projectionRow({ byDate, internal, archive }, source, id, today, date) {
    const provider = source.startsWith('sleeper') ? asOf(archive.get(id), today, source === 'sleeper-prior') : null
    const recent = source === 'season' ? undefined : internal.get(today).get(id)
    const [points, label] = provider !== null ? [provider, 'Sleeper (RotoWire)']
        : recent !== undefined ? [recent, 'Internal Projection'] : [byDate.get(today).get(id), 'Season Avg']
    return { player_id: id, requested_date: date, projection_date: date, projection_source_label: label,
        projection_fetched_at: null, projection_is_fresh: true, projection_fantasy_points: points }
}

export const averageRows = ({ byDate }, roster, today) => roster.flatMap(({ player_id }) => {
    const average = byDate.get(today).get(player_id)
    return average === undefined ? [] : [{ player_id, avg_fantasy_points: average }]
})

export function sleeper(dir, metrics, score, parseSleeperProjections, normalizeFantasyProsTeam) {
    const key = (date, team, name) => [date, normalizeFantasyProsTeam(team), normalizeName(name)].join(':')
    const results = Map.groupBy(box(dir, 2027), r => key(gameDay(r.d), r.t, r.n))
    const coverage = { total: 0, unmatched: 0, notPregame: 0, dnp: 0, scored: 0 }
    for (const [i, weekStart] of ['2026-10-19', '2026-10-26'].entries()) {
        const fixture = new URL(`../../../supabase/functions/sync-sleeper-projections/fixtures/week-2026-${i + 1}.json`, import.meta.url)
        const { rows } = parseSleeperProjections(JSON.parse(fs.readFileSync(fixture, 'utf8')), {
            seasonYear: 2027, sleeperWeek: i + 1, weekStart, weekEnd: i === 0 ? '2026-10-25' : '2026-11-01',
        })
        for (const row of rows) {
            coverage.total++
            const matches = results.get(key(row.date, row.team, `${row.player.first_name} ${row.player.last_name}`))
            if (matches?.length !== 1) { coverage.unmatched++; continue }
            const [result] = matches
            if (row.last_modified >= Date.parse(result.d)) { coverage.notPregame++; continue }
            const line = Object.fromEntries(stats.map((name, index) => [name, row.stats[columns[index]]]))
            const forecast = metrics.time('Sleeper scoring', () => score(line, weights))
            if (result.dnp || !result.min) coverage.dnp++
            metrics.points('Sleeper', forecast, result.dnp || !result.min ? 0 : fantasyPoints(result))
            coverage.scored++
        }
    }
    if (!coverage.scored) throw new Error('No pregame Sleeper rows matched the collected box scores')
    return coverage
}
