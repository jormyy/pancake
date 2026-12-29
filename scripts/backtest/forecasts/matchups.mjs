import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { computeForecast } from '../../../supabase/functions/matchup-forecast/compute.ts'
import { SLOTS } from '../pick-slots/backtest.mjs'

const { chooseBestAssignments, estimateMatchup, sampleScoringVariation } = createRequire(import.meta.url)('@pancake/core')

const templates = [...new Set(SLOTS)].map(slot_type => ({ slot_type, slot_count: SLOTS.filter(slot => slot === slot_type).length }))

// The roster and injury proxy freeze on Monday. Manual managers also lock starts
// then; automatic managers fill them each morning from production so far.
export function lineup(year, ids, memberId, dates, inputs, automatic) {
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
        const projections = automatic ? inputs.byDate.get(date) : values
        const available = roster.filter(p => games.some(g => g.home_team === p.nba_team || g.away_team === p.nba_team))
        const assignments = chooseBestAssignments(SLOTS, available.map(p => ({ playerId: p.player_id, eligiblePositions: p.eligible_positions,
            projected: projections.get(p.player_id), avoidInLineup: false })), () => true, 'projection')
        for (const { playerId, slotType } of assignments) {
            lineups.push({ member_id: memberId, player_id: playerId, game_date: date, slot_type: slotType, is_auto_set: false })
        }
    }
    return { roster, lineups }
}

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

export function replayWeek(world, season, week, active, pairs, inputs, metrics, { fit, reference, automatic, prepared }) {
    const year = world.seasons[season], dates = year.weeks[week]
    if (!inputs.byDate.has(dates[0])) return
    const teams = active.map((ids, t) => lineup(year, ids, String(t), dates, inputs, automatic))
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
            const values = inputs.byDate.get(today)
            if (!values || (!automatic && !lineups.some(row => row.game_date >= today))) continue
            const context = {
                matchupId: `${season}:${week}:${pair.join(':')}`, today, weekEnd: dates.at(-1), observedAt: `${today}T10:00:00Z`, isFinalized: false,
                teams: pair.map(t => ({ memberId: String(t), currentPoints: score(t, today) })),
                // Never show a later automatic decision to an earlier forecast.
                roster, lineups: automatic ? [] : lineups.filter(row => row.game_date >= today),
                templates: automatic ? templates : [], automaticMembers: automatic ? pair.map(String) : [],
                games: dates.slice(day).flatMap(date => inputs.games.get(date) ?? []), previous: null, projections: [],
                seasonAverages: roster.map(({ player_id }) => ({ player_id, avg_fantasy_points: values.get(player_id) })),
                history: roster.map(({ player_id }) => ({ player_id, scores: priorScores(world, season, player_id, today) })),
            }
            if (prepared) context.projections = context.lineups.map(row => ({
                player_id: row.player_id, requested_date: row.game_date, projection_date: row.game_date,
                projection_source_label: 'Season Avg', projection_fetched_at: null, projection_is_fresh: true,
                projection_fantasy_points: values.get(row.player_id),
            }))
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
                assert.deepEqual(forecast.teams.map(t => t.projectedFinal), baseline.teams.map(t => t.projectedFinal))
                const old = baseline.tieProbability === 1 ? 0.5 : baseline.teams[0].winProbability
                record('reference', old)
                record(`reference season ${season}`, old)
                record(`reference day ${day + 1}`, old)
                if (!fit) continue
            }
            // Re-score the same margin with the production CDF. Only the development
            // split can choose a variance scale; no change to starters or labels.
            const totals = forecast.teams.map(t => ({ memberId: t.memberId, currentPoints: t.projectedFinal }))
            const raw = new Map(context.history.map(row => [row.player_id, sampleScoringVariation(row.scores)?.variance ?? 0]))
            const games = forecast.games.map(game => ({ ...game, eligible: true, completed: false, expectedPoints: 0, variance: raw.get(game.playerId) }))
            for (const factor of fit ? [1, 1.25, 1.5, 2, 2.5, 3, 4] : [1]) {
                const rescaled = estimateMatchup(totals, games.map(game => ({ ...game, variance: game.variance * factor })))
                const probability = rescaled.tieProbability === 1 ? 0.5 : rescaled.teams[0].winProbability
                record(`variance ×${factor}`, probability)
                record(`day ${day + 1} ×${factor}`, probability)
            }
        }
    }
}
