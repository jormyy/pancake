import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fantasyPoints, SCORING } from '../pick-slots/backtest.mjs'
import { box } from './players.mjs'

const eastern = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short' })
const stats = Object.keys(SCORING)

// ESPN lists the shooter first even when the description starts with the blocker.
// A team rebound or turnover has no player to charge.
function increments(play) {
    const [first, second] = (play.participants ?? []).map(p => p.athlete?.id)
    if (!first) return []
    if (play.shootingPlay) {
        const points = play.scoreValue
        // ESPN's 2025–26 missed heaves count as team attempts, not player misses.
        if (!points && play.type.text === 'Heave Jump Shot') return []
        // In 2021–22 pointsAttempted was zero even on free throws.
        if (play.pointsAttempted === 1 || play.type.text.includes('Free Throw')) {
            return [[first, { pts: points, fta: 1, ftm: points }]]
        }
        const shot = [first, { pts: points, fga: 1, fgm: Number(points > 0), tpm: Number(points === 3) }]
        return second ? [shot, [second, points ? { ast: 1 } : { blk: 1 }]] : [shot]
    }
    if (play.shortDescription === 'Rebound') return [[first, { reb: 1 }]]
    if (play.shortDescription === 'Turnover') return second ? [[first, { to: 1 }], [second, { stl: 1 }]] : [[first, { to: 1 }]]
    return []
}

export function timeline(plays, rows) {
    if (!plays.length || plays.at(-1).type.text !== 'End Game') return null
    const totals = new Map(), events = []
    let at = 0
    for (const play of plays) {
        // Corrections can put an earlier wall clock after a later one. Never read
        // past an event that has not arrived, even if the next one looks earlier.
        at = Math.max(at, Date.parse(play.wallclock))
        const period = play.period.number
        const [seconds, minutes = 0] = play.clock.displayValue.split(':').reverse().map(Number)
        const left = 60 * minutes + seconds
        const elapsed = Math.floor(720 * Math.min(4, period) + 300 * Math.max(0, period - 4) - left)
        if (!Number.isFinite(at) || !Number.isFinite(elapsed) || left < 0 || left > (period > 4 ? 300 : 720)) return null
        const changes = []
        for (const [id, delta] of increments(play)) {
            const line = totals.get(id) ?? {}
            for (const key of Object.keys(delta)) line[key] = (line[key] ?? 0) + delta[key]
            totals.set(id, line)
            changes.push([id, fantasyPoints(line)])
        }
        events.push({ at, elapsed, changes, endPeriod: play.type.text === 'End Period' })
    }
    // Use the final box as an independent completeness check, never to fill
    // earlier gaps. Equal fantasy points could hide offsetting stat errors.
    const disputed = new Set()
    for (const row of rows) {
        const line = totals.get(row.a) ?? {}
        if (stats.some(key => (line[key] ?? 0) !== (row[key] ?? 0))) disputed.add(row.a)
        totals.delete(row.a)
    }
    return totals.size ? null : { events, disputed, rows }
}

export function atTime(events, time) {
    const scores = new Map()
    let elapsed = null
    for (const event of events) {
        if (event.at > time) break
        elapsed = event.elapsed
        for (const [id, points] of event.changes) scores.set(id, points)
    }
    return { scores, elapsed, final: events.at(-1).at <= time }
}

export function snapshot(games, logs, time) {
    const scores = new Map(), live = new Set(), disputed = new Set(), schedule = []
    for (const game of games) {
        const log = logs.get(game.id)
        const state = atTime(log.events, time)
        if (state.elapsed === null || (!state.final && state.elapsed >= 2880)) return null
        if (state.final) {
            for (const row of log.rows) scores.set(`${game.id}:${row.a}`, fantasyPoints(row))
        } else {
            live.add(game.id)
            for (const id of log.disputed) disputed.add(`${game.id}:${id}`)
            for (const [id, points] of state.scores) scores.set(`${game.id}:${id}`, points)
        }
        schedule.push({ ...game, status: state.final ? 'Final' : 'InProgress', live_stats_elapsed_seconds: state.elapsed })
    }
    return { observedAt: new Date(time).toISOString(), scores, live, disputed, schedule }
}

export function liveInputs(dir, season, inputs) {
    const boxes = Map.groupBy(box(dir, season), row => row.g)
    const coverage = { games: 0, timed: 0, matched: 0, dates: 0, timedDates: 0, afterMidnight: 0, snapshots: 0 }
    const frames = new Map(), finals = new Map()
    for (const date of inputs.byDate.keys()) {
        const games = inputs.games.get(date) ?? []
        if (!games.length) continue
        coverage.dates++
        const logs = new Map()
        for (const game of games) {
            const rows = boxes.get(game.id)
            for (const row of rows) finals.set(`${game.id}:${row.a}`, fantasyPoints(row))
            const file = path.join(dir, 'plays', `${game.id}.json.gz`)
            const log = timeline(JSON.parse(gunzipSync(readFileSync(file)).toString()), rows)
            coverage.games++
            if (log) {
                coverage.timed++
                if (!log.disputed.size) coverage.matched++
                logs.set(game.id, log)
            }
        }
        if (logs.size !== games.length) continue
        coverage.timedDates++
        // Anchor to the last scheduled tip, not the game that ended last. Earlier
        // games advance to this same wall clock, not to the same quarter.
        const anchor = games.toSorted((a, b) => Date.parse(a.game_time) - Date.parse(b.game_time) || a.id.localeCompare(b.id)).at(-1)
        const { events } = logs.get(anchor.id)
        const day = []
        for (const minute of [12, 24, 36, 42]) {
            const mark = events.find(e => minute === 42 ? e.elapsed >= 2520 : e.endPeriod && e.elapsed === minute * 60)
            if (!mark) continue
            if (eastern.format(mark.at) !== date) { coverage.afterMidnight++; continue }
            const frame = snapshot(games, logs, mark.at)
            if (!frame?.live.has(anchor.id)) continue
            day.push({ ...frame, minute, anchor: anchor.id })
            coverage.snapshots++
        }
        if (day.length) frames.set(date, day)
    }
    return { coverage, frames, finals }
}
