import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { SLOTS } from '../pick-slots/backtest.mjs'
import { averageRows, projectionRow } from './players.mjs'

const { chooseBestAssignments } = createRequire(import.meta.url)('@pancake/core')

const templates = [...new Set(SLOTS)].map(slot_type => ({ slot_type, slot_count: SLOTS.filter(slot => slot === slot_type).length }))

// The roster and injury proxy freeze on Monday. Manual managers also lock starts
// then; automatic managers fill them each morning from that morning's projections.
export function lineup(year, ids, memberId, dates, inputs, automatic, source = 'season') {
    const start = dates[0], values = inputs.byDate.get(start)
    const roster = [], lineups = []
    for (const id of ids) {
        const player = year.players.get(id)
        const last = player?.lines.findLast(line => line.date < start && line.played)
        if (!last || !values.has(id)) continue
        const lastGames = year.teamDays.get(last.team)?.filter(date => date < start).slice(-2)
        if (!lastGames?.includes(last.date)) continue
        roster.push({ member_id: memberId, player_id: id, nba_team: last.team, eligible_positions: [last.position],
            is_on_ir: false, is_on_taxi: false, injury_status: null })
    }
    for (const date of dates) {
        const games = inputs.games.get(date) ?? []
        if (!games.length) continue
        const projected = id => automatic ? projectionRow(inputs, source, id, date, date).projection_fantasy_points : values.get(id)
        const available = roster.filter(p => games.some(g => g.home_team === p.nba_team || g.away_team === p.nba_team))
        const assignments = chooseBestAssignments(SLOTS, available.map(p => ({ playerId: p.player_id, eligiblePositions: p.eligible_positions,
            projected: projected(p.player_id), avoidInLineup: false })), () => true, 'projection')
        for (const { playerId, slotType } of assignments) {
            lineups.push({ member_id: memberId, player_id: playerId, game_date: date, slot_type: slotType, is_auto_set: false })
        }
    }
    return { roster, lineups }
}

// The reference worker may still read each player's scoring history.
export function priorScores(world, season, id, date) {
    const scores = []
    for (const year of [season - 1, season]) {
        for (const line of world.seasons[year].players.get(id)?.lines ?? []) {
            if (line.date >= date) break
            if (line.played) scores.push(line.points)
        }
    }
    return scores.slice(-30)
}

export function replayWeek(world, season, week, active, pairs, inputs, metrics, { reference, automatic, source }) {
    const year = world.seasons[season], dates = year.weeks[week]
    if (!inputs.byDate.has(dates[0])) return
    const teams = active.map((ids, t) => lineup(year, ids, String(t), dates, inputs, automatic, source))
    for (const pair of pairs) {
        const lineups = pair.flatMap(t => teams[t].lineups)
        const roster = pair.flatMap(t => teams[t].roster)
        const score = (t, before) => teams[t].lineups.reduce((sum, row) => {
            if (row.game_date >= before) return sum
            return sum + (year.players.get(row.player_id).byDay.get(row.game_date)?.points ?? 0)
        }, 0)
        const final = pair.map(t => score(t, '9999-12-31'))
        const outcome = final[0] === final[1] ? 0.5 : Number(final[0] > final[1])
        for (const [day, today] of dates.entries()) {
            if (!inputs.byDate.has(today) || (!automatic && !lineups.some(row => row.game_date >= today))) continue
            // Never show a later automatic decision to an earlier forecast.
            const open = automatic ? [] : lineups.filter(row => row.game_date >= today)
            const wanted = automatic ? roster.flatMap(({ player_id }) => dates.slice(day).map(game_date => ({ player_id, game_date }))) : open
            const context = {
                matchupId: `${season}:${week}:${pair.join(':')}`, today, weekEnd: dates.at(-1), observedAt: `${today}T10:00:00Z`, isFinalized: false,
                teams: pair.map(t => ({ memberId: String(t), currentPoints: score(t, today) })),
                roster, lineups: open,
                templates: automatic ? templates : [], automaticMembers: automatic ? pair.map(String) : [],
                games: dates.slice(day).flatMap(date => inputs.games.get(date) ?? []), previous: null,
                projections: wanted.map(row => projectionRow(inputs, source, row.player_id, today, row.game_date)),
                seasonAverages: averageRows(inputs, roster, today),
                history: roster.map(({ player_id }) => ({ player_id, scores: priorScores(world, season, player_id, today) })),
            }
            const measure = () => metrics.time('reference', () => reference(context))
            // Alternate the call order so that one version doesn't always get warm inputs.
            const first = reference && (week + day) % 2 ? measure() : null
            const forecast = metrics.time('computeForecast', () => computeForecast(context))
            const baseline = reference ? first ?? measure() : null
            if (automatic) {
                const starts = forecast.games.filter(g => g.date === today).map(g => g.playerId)
                assert.deepEqual(starts.sort(), lineups.filter(row => row.game_date === today).map(row => row.player_id).sort())
                if (!forecast.games.length) continue
            }
            const p = forecast.tieProbability === 1 ? 0.5 : forecast.teams[0].winProbability
            const record = (name, probability) => metrics.probability(name, [probability, 1 - probability], [outcome, 1 - outcome])
            record('matchup', p)
            // Counterfactual for the display fallback when a row lacks numeric odds.
            const share = metrics.time('points share', () => {
                const [a, b] = forecast.teams.map(t => Math.max(0, t.projectedFinal ?? t.currentPoints))
                return a + b > 0 ? a / (a + b) : 0.5
            })
            record('points share', share)
            record(`day ${day + 1}`, p)
            record(`season ${season}`, p)
            forecast.teams.forEach((team, i) => metrics.points('team points', team.projectedFinal, final[i]))
            if (baseline) {
                const old = baseline.tieProbability === 1 ? 0.5 : baseline.teams[0].winProbability
                record('reference', old)
                record(`reference season ${season}`, old)
                record(`reference day ${day + 1}`, old)
                baseline.teams.forEach((team, i) => metrics.points('reference team points', team.projectedFinal, final[i]))
            }
        }
    }
}
