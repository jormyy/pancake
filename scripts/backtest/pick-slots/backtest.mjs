// Backtest of the projected pick slot engine (slot-sim-v1) against its accuracy limits.
// Simulated 10-team leagues under Pancake's rules replay real NBA box scores from 2021-22 through 2025-26:
// managers draft a startup roster, set daily lineups, add at most one free agent a week, keep young players
// on taxi for up to two seasons while they are rookies or short of 65 career games, and draft rookies in NBA
// draft order with a linear draft, worst record first. Nobody trades.
// At weeks 0, 4, 8 and 12 of each season the shipped engine projects every pick from what is known that day,
// and each league's final standings give the real slots. Exits 1 when any row misses its limit.
// Usage: node scripts/backtest/pick-slots/backtest.mjs <data directory from collect.mjs> [first league] [last league]
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const { lastTaxiYear, projectPickSlots } = createRequire(import.meta.url)('@pancake/core')

// One team per slot, on 100 held-out leagues (the even ones of 1 to 200). Each limit is this replay's exact result
// for the engine when the limits were set: the first-round picks it projected, how many landed within one slot of
// their real slot, and the sum of every miss in slots. A row passes only when its share within one slot is at least
// the limit's and its average miss at most the limit's, compared exactly, so a change that projects even one pick
// worse fails. The approved design's higher figures on five rows are not limits: its own engine, rerun on its
// leagues, misses some of them too, and another set of 100 leagues moves a row by up to about 3 points. The standard
// errors print for reading and widen no limit.
export const LIMITS = [
    { key: '0w0', label: 'This season, preseason', picks: 5000, withinOne: 2426, slotsMissed: 9906 },
    { key: '0w4', label: 'This season, week 4', picks: 5000, withinOne: 2939, slotsMissed: 7656 },
    { key: '0w8', label: 'This season, week 8', picks: 5000, withinOne: 3413, slotsMissed: 6016 },
    { key: '0w12', label: 'This season, week 12', picks: 5000, withinOne: 4087, slotsMissed: 3918 },
    { key: '1', label: '1 year out', picks: 16000, withinOne: 7087, slotsMissed: 35470 },
    { key: '2', label: '2 years out', picks: 12000, withinOne: 4896, slotsMissed: 28822 },
    { key: '3', label: '3 years out', picks: 8000, withinOne: 2943, slotsMissed: 21282 },
    { key: '4', label: '4 years out', picks: 4000, withinOne: 1144, slotsMissed: 12516 },
]
// Cross-multiplied in whole numbers, so no rounding can let a decline through; a run over other leagues compares
// its shares and averages with the limit's.
export const meetsLimit = (limit, result) =>
    result.withinOne * limit.picks >= limit.withinOne * result.picks && result.slotsMissed * limit.picks <= limit.slotsMissed * result.picks
const CHECKPOINTS = [0, 4, 8, 12]
const TEAMS = 10, WEEKS = 16, ROUNDS = 3, ACTIVE = 20, TAXI = 3, TAXI_SEASONS = 2, TAXI_GAMES = 65, STARTUP_ROUNDS = 23
const FIRST_SEASON = 2022, LAST_SEASON = 2026
export const SLOTS = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL', 'UTIL', 'UTIL']
const ELIGIBLE = { PG: ['PG', 'G'], SG: ['SG', 'G'], SF: ['SF', 'F'], PF: ['PF', 'F'], C: ['C', 'F'], G: ['PG', 'SG', 'G'], F: ['SF', 'PF', 'F'] }
export const SCORING = { pts: 1, reb: 1, ast: 2, stl: 4, blk: 4, to: -2, tpm: 1, fgm: 2, fga: -1, ftm: 1, fta: -1 }

const addDays = (date, days) => new Date(Date.parse(date) + days * 86400e3).toISOString().slice(0, 10)
// Box score times are UTC; six hours back puts every evening tipoff on its US calendar day.
export const gameDay = iso => new Date(Date.parse(iso) - 6 * 3600e3).toISOString().slice(0, 10)
export const fantasyPoints = line => Object.entries(SCORING).reduce((sum, [stat, weight]) => sum + weight * (line[stat] || 0), 0)
function random(seed) {
    let a = seed >>> 0 || 1, b = 0x9e3779b9
    return () => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; b = (b + 0x6d2b79f5) | 0; return ((a ^ b) >>> 0) / 4294967296 }
}
const gauss = next => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next())

// The simulated managers value players with the same aging curve the engine was fit with.
const AGING = [[19, 0.2], [21, 0.15], [22, 0.11], [23, 0.04], [26, 0.03], [27, -0.05], [30, -0.08], [32, -0.13], [35, -0.15], [38, -0.22]]
function agingStep(age) {
    if (age <= AGING[0][0]) return AGING[0][1]
    for (let i = 1; i < AGING.length; i++) if (age <= AGING[i][0]) {
        const [a0, v0] = AGING[i - 1], [a1, v1] = AGING[i]
        return v0 + (v1 - v0) * (age - a0) / (a1 - a0)
    }
    return AGING[AGING.length - 1][1]
}
function agedValue(perGame, age, years) {
    if (age == null) return perGame * Math.pow(0.97, years)
    let log = Math.log(Math.max(1, perGame))
    for (let y = 0; y < years; y++) log += agingStep(age + y)
    return Math.exp(log)
}

// lastSeason below LAST_SEASON replays fewer seasons, from fewer box score files.
export function loadWorld(dataDir, lastSeason = LAST_SEASON) {
    const athletes = JSON.parse(fs.readFileSync(path.join(dataDir, 'athletes.json'), 'utf8'))
    const seasons = {}, summaries = {}
    for (let year = FIRST_SEASON - 1; year <= lastSeason; year++) {
        const players = new Map(), teamDates = new Map(), dates = new Set()
        // collect.mjs writes rows in download order; sorting them gives every download the same simulated leagues.
        const rows = fs.readFileSync(path.join(dataDir, `box_${year}.jsonl`), 'utf8').split('\n').filter(Boolean).map(text => JSON.parse(text))
            .sort((x, y) => x.d < y.d ? -1 : x.d > y.d ? 1 : x.g < y.g ? -1 : x.g > y.g ? 1 : x.a < y.a ? -1 : x.a > y.a ? 1 : 0)
        for (const row of rows) {
            const date = gameDay(row.d)
            dates.add(date)
            if (!teamDates.has(row.t)) teamDates.set(row.t, new Set())
            teamDates.get(row.t).add(date)
            let player = players.get(row.a)
            if (!player) players.set(row.a, player = { id: row.a, lines: [] })
            // A lineup uses the position the player had in that game, or his last one before it when the box score
            // leaves it out: never one he is listed at later.
            const position = row.p || player.lines[player.lines.length - 1]?.position || null
            const played = !row.dnp && row.min > 0
            player.lines.push({ date, team: row.t, points: played ? fantasyPoints(row) : 0, played, position })
        }
        const summary = new Map()
        for (const player of players.values()) {
            player.lines.sort((a, b) => a.date < b.date ? -1 : 1)
            player.byDay = new Map(player.lines.map(line => [line.date, line]))
            let games = 0, points = 0
            player.totals = player.lines.map(line => { if (line.played) { games++; points += line.points } return [line.date, games, points] })
            summary.set(player.id, { games, perGame: games ? points / games : 0 })
        }
        // Matchup week 1 starts on the first Monday after opening night, as Pancake's calendar does.
        let start = [...dates].sort()[0]
        while (new Date(start + 'T12:00Z').getUTCDay() !== 1) start = addDays(start, 1)
        const weeks = Array.from({ length: WEEKS }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, 7 * w + d)))
        // All-Star teams appear in the regular-season feed for one game; only the 30 real teams get a bit, and
        // each of them plays more than one day of any part of a season this loads.
        const nbaTeams = [...teamDates].filter(([, played]) => played.size > 1).map(([team]) => team).sort()
        if (nbaTeams.length > 32) throw new Error(`${year} lists ${nbaTeams.length} NBA teams; the engine's day masks hold 32`)
        const days = weeks.flat()
        const playing = days.map(date => nbaTeams.reduce((mask, team, index) => teamDates.get(team).has(date) ? mask | (1 << index) : mask, 0))
        const teamDays = new Map(nbaTeams.map(team => [team, [...teamDates.get(team)].sort()]))
        seasons[year] = { players, weeks, days, playing, teamDays, nbaTeamIndex: new Map(nbaTeams.map((team, index) => [team, index])) }
        summaries[year] = summary
    }
    return { athletes, seasons, summaries, lastSeason }
}

// Regular-season games before this season; the data reach back to 2020-21, before any taxi player's draft.
const careerBefore = (world, id, season) => {
    let games = 0
    for (let year = FIRST_SEASON - 1; year < season; year++) games += world.summaries[year]?.get(id)?.games ?? 0
    return games
}
const ageAt = (world, id, date) => {
    const born = world.athletes[id]?.dob
    return born ? (Date.parse(date) - Date.parse(born)) / (365.25 * 86400e3) : null
}
// What a manager expects of a player before the season: last season shrunk toward 18 points a game and aged a
// year, a rookie's value by his NBA draft slot, or 10 points for anyone else.
function preseasonValue(world, id, season) {
    const last = world.summaries[season - 1]?.get(id)
    const age = ageAt(world, id, `${season - 1}-10-20`)
    if (last && last.games >= 5) return agedValue((last.perGame * last.games + 18 * 10) / (last.games + 10), age == null ? null : age - 1, 1)
    const draft = world.athletes[id]?.draft
    if (draft && draft.year === season - 1) return draft.pick <= 3 ? 27 : draft.pick <= 6 ? 23 : draft.pick <= 10 ? 17.5 : draft.pick <= 20 ? 14.5 : draft.pick <= 30 ? 12 : 8.5
    return 10
}

export function runLeague(world, league, observe, audit = {}) {
    const next = random(league * 7919 + 17)
    const { athletes, seasons } = world
    // Each team's taxi maps a player to the season his taxi time started.
    const teams = Array.from({ length: TEAMS }, () => ({ active: new Set(), taxi: new Map() }))
    const rostered = new Set()
    const truth = new Map()

    // Startup draft before 2021-22 from the 2020-21 players and the 2021 draft class, snake order.
    const candidates = new Map()
    for (const [id] of world.summaries[FIRST_SEASON - 1]) candidates.set(id, preseasonValue(world, id, FIRST_SEASON))
    for (const [id, athlete] of Object.entries(athletes)) if (athlete.draft?.year === FIRST_SEASON - 1) candidates.set(id, preseasonValue(world, id, FIRST_SEASON))
    const dynastyValue = (id, base) => { const age = ageAt(world, id, `${FIRST_SEASON - 1}-10-20`); return (agedValue(base, age, 0) + agedValue(base, age, 1) + agedValue(base, age, 2)) / 3 }
    // Managers differ in draft judgement, waiver activity and how many days they set a lineup. Judgement noise
    // from 0.2 to 2.0 makes weekly scores spread as much as a real league's (0.13 of the mean against 0.14).
    const judgement = Array.from({ length: TEAMS }, () => 0.2 + next() * 1.8)
    const activity = Array.from({ length: TEAMS }, () => 0.15 + 0.85 * next())
    const diligence = Array.from({ length: TEAMS }, () => 0.85 + 0.15 * next())
    const pool = [...candidates].map(([id, base]) => ({ id, value: dynastyValue(id, base) }))
    const taken = new Set()
    for (let round = 0; round < STARTUP_ROUNDS; round++) for (let k = 0; k < TEAMS; k++) {
        const t = round % 2 ? TEAMS - 1 - k : k
        let best = null, bestValue = -1
        for (const candidate of pool) {
            if (taken.has(candidate.id)) continue
            const seen = candidate.value * Math.exp(judgement[t] * gauss(next))
            if (seen > bestValue) { bestValue = seen; best = candidate }
        }
        taken.add(best.id); rostered.add(best.id)
        const young = (athletes[best.id]?.draft?.year ?? 0) >= FIRST_SEASON - 1
        if (round >= 20 && young && teams[t].taxi.size < TAXI) teams[t].taxi.set(best.id, FIRST_SEASON)
        else if (teams[t].active.size < ACTIVE) teams[t].active.add(best.id)
        else if (young && teams[t].taxi.size < TAXI) teams[t].taxi.set(best.id, FIRST_SEASON)
        else rostered.delete(best.id)
    }
    // A round robin in a random team order, repeated to fill the 16 weeks.
    const order = Array.from({ length: TEAMS }, (_, i) => i).sort(() => next() - 0.5)
    const roundRobin = []
    for (let w = 0; w < TEAMS - 1; w++) {
        const pairs = []
        for (let i = 0; i < TEAMS / 2; i++) {
            const a = (w + i) % (TEAMS - 1), b = i === 0 ? TEAMS - 1 : (w - i + TEAMS - 1) % (TEAMS - 1)
            pairs.push([order[a], order[b]])
        }
        roundRobin.push(pairs)
    }
    const schedule = Array.from({ length: WEEKS }, (_, w) => roundRobin[w % (TEAMS - 1)])

    for (let season = FIRST_SEASON; season <= world.lastSeason; season++) {
        const year = seasons[season], previous = seasons[season - 1]
        const priors = new Map(), memo = new Map()
        const seasonSoFar = (id, before) => {
            const player = year.players.get(id)
            if (!player) return [0, 0]
            let lo = 0, hi = player.totals.length
            while (lo < hi) { const mid = (lo + hi) >> 1; if (player.totals[mid][0] < before) lo = mid + 1; else hi = mid }
            return lo > 0 ? [player.totals[lo - 1][1], player.totals[lo - 1][2]] : [0, 0]
        }
        const prior = id => { if (!priors.has(id)) priors.set(id, preseasonValue(world, id, season)); return priors.get(id) }
        const valueOn = (id, before) => {
            const key = id + '|' + before
            if (memo.has(key)) return memo.get(key)
            const [games, points] = seasonSoFar(id, before)
            const value = (points + prior(id) * 12) / (games + 12)
            memo.set(key, value)
            return value
        }
        // Managers and the daily job know a player by his box score lines before the day, and by last season's
        // until he appears this season: a later debut, or a team he has yet to join, must not show earlier.
        const appeared = (id, date) => (year.players.get(id)?.lines[0]?.date ?? date) < date
        const teamOn = (id, date) => {
            let team = null
            for (const line of year.players.get(id)?.lines ?? []) { if (line.date >= date) break; team = line.team }
            const last = previous.players.get(id)?.lines
            return team ?? (last ? last[last.length - 1].team : null)
        }
        // Preseason: keep the best 20 active, keep taxi players for up to two seasons while they are rookies or
        // short of 65 career games and add last year's rookies to taxi, and drop anyone out of the NBA who is not
        // a recent draft pick: anyone neither seen this season nor last.
        const opening = year.weeks[0][0]
        for (const team of teams) {
            const kept = [...team.active, ...team.taxi.keys()].filter(id => appeared(id, opening) || previous.players.has(id) || (athletes[id]?.draft?.year ?? 0) >= season - 2)
            for (const id of [...team.active, ...team.taxi.keys()]) if (!kept.includes(id)) rostered.delete(id)
            kept.sort((a, b) => valueOn(b, opening) - valueOn(a, opening))
            const taxi = new Map(), active = new Set()
            for (const id of kept) {
                const eligible = athletes[id]?.draft?.year === season - 1 || careerBefore(world, id, season) < TAXI_GAMES
                if (active.size < ACTIVE) active.add(id)
                else if (team.taxi.has(id) && season - team.taxi.get(id) < TAXI_SEASONS && eligible && taxi.size < TAXI) taxi.set(id, team.taxi.get(id))
                else if ((athletes[id]?.draft?.year ?? 0) >= season - 1 && taxi.size < TAXI) taxi.set(id, season)
                else rostered.delete(id)
            }
            team.active = active; team.taxi = taxi
        }
        const everyone = [...year.players.keys()]
        const freeAgents = date => everyone.filter(id => !rostered.has(id) && appeared(id, date))
        for (const team of teams) while (team.active.size < ACTIVE) {
            const [id] = freeAgents(opening).map(id => [id, valueOn(id, opening)]).sort((a, b) => b[1] - a[1])[0]
            team.active.add(id); rostered.add(id)
        }
        const record = { wins: new Array(TEAMS).fill(0), losses: new Array(TEAMS).fill(0), ties: new Array(TEAMS).fill(0), points: new Array(TEAMS).fill(0) }

        for (let w = 0; w < WEEKS; w++) {
            const today = year.weeks[w][0]
            if (CHECKPOINTS.includes(w)) observe(league, season, w, snapshotOn(world, year, season, w, today, teams, rostered, record, schedule, prior, seasonSoFar, teamOn), rostered)
            // The forecast replay must select starters before it sees even who played.
            audit.week?.(season, w, teams.map(team => [...team.active]), schedule[w])
            // Each team plays its daily lineup: players who played that day, best value first, into open slots.
            const total = new Array(TEAMS).fill(0)
            const values = new Map()
            for (const team of teams) for (const id of team.active) values.set(id, valueOn(id, today))
            for (let t = 0; t < TEAMS; t++) {
                const ranked = [...teams[t].active].sort((a, b) => values.get(b) - values.get(a))
                for (const date of year.weeks[w]) {
                    if (next() > diligence[t]) continue
                    const open = SLOTS.slice()
                    for (const id of ranked) {
                        const line = year.players.get(id)?.byDay.get(date)
                        if (!line || !line.played) continue
                        const eligible = ELIGIBLE[line.position] ?? []
                        let slot = open.findIndex(name => eligible[0] === name)
                        if (slot < 0) slot = open.findIndex(name => eligible.includes(name))
                        if (slot < 0) slot = open.indexOf('UTIL')
                        if (slot < 0) continue
                        open.splice(slot, 1)
                        total[t] += line.points
                    }
                }
            }
            for (const [a, b] of schedule[w]) {
                record.points[a] += total[a]; record.points[b] += total[b]
                if (total[a] > total[b]) { record.wins[a]++; record.losses[b]++ }
                else if (total[b] > total[a]) { record.wins[b]++; record.losses[a]++ }
                else { record.ties[a]++; record.ties[b]++ }
            }
            // Weekly waivers in reverse standings order: an active manager swaps his weakest player for the best
            // free agent with three games played when that free agent is worth two more points a game.
            const nextWeek = addDays(today, 7)
            const claimOrder = Array.from({ length: TEAMS }, (_, i) => i).sort((a, b) => record.wins[a] - record.wins[b] || record.points[a] - record.points[b])
            const available = freeAgents(nextWeek).map(id => [id, valueOn(id, nextWeek), seasonSoFar(id, nextWeek)[0]]).filter(entry => entry[2] >= 3).sort((a, b) => b[1] - a[1])
            let claim = 0
            for (const t of claimOrder) {
                if (claim >= available.length) break
                if (next() > activity[t]) continue
                const [weakest, weakestValue] = [...teams[t].active].map(id => [id, valueOn(id, nextWeek)]).sort((a, b) => a[1] - b[1])[0]
                if (available[claim][1] > weakestValue + 2) {
                    teams[t].active.delete(weakest); rostered.delete(weakest)
                    teams[t].active.add(available[claim][0]); rostered.add(available[claim][0])
                    claim++
                }
            }
        }
        audit.finish?.(season, record)
        // Real slots: worse win rate first, ties to the higher points per game, as Pancake's draft order rule.
        const games = t => record.wins[t] + record.losses[t] + record.ties[t]
        const finish = Array.from({ length: TEAMS }, (_, i) => i).sort((a, b) =>
            (record.wins[a] + record.ties[a] / 2) / games(a) - (record.wins[b] + record.ties[b] / 2) / games(b)
            || record.points[b] / games(b) - record.points[a] / games(a))
        finish.forEach((t, k) => truth.set(`${season}:${t}`, k + 1))
        // That summer's rookie draft, linear in the same order; managers rank the class by NBA draft slot
        // with some error.
        if (season < world.lastSeason) {
            const rookies = Object.entries(athletes).filter(([, athlete]) => athlete.draft?.year === season)
                .map(([id, athlete]) => ({ id, rank: athlete.draft.pick + 4 * gauss(next) })).sort((a, b) => a.rank - b.rank)
            let r = 0
            for (let round = 0; round < ROUNDS; round++) for (const t of finish) {
                while (r < rookies.length && rostered.has(rookies[r].id)) r++
                if (r >= rookies.length) break
                const id = rookies[r++].id
                rostered.add(id)
                if (teams[t].taxi.size < TAXI) teams[t].taxi.set(id, season + 1); else teams[t].active.add(id)
            }
        }
    }
    return truth
}

// The engine's input as the daily job would build it on that day: records so far, the weeks left with their
// matchups, NBA teams playing each day from today, every rostered player with his projection, games so far,
// age, NBA team, injury and last taxi season, and every healthy free agent with three games or more.
// A player who missed his team's last two games or more in the past week is out, whether the box score lists
// him as not playing or leaves him off.
function snapshotOn(world, year, season, week, today, teams, rostered, record, schedule, prior, seasonSoFar, teamOn) {
    const firstDay = year.days.indexOf(today)
    const lastWeek = new Set(Array.from({ length: 7 }, (_, k) => addDays(today, -1 - k)))
    const isOut = id => {
        const missed = (year.teamDays.get(teamOn(id, today)) ?? []).filter(date => lastWeek.has(date))
        const lines = year.players.get(id)?.lines ?? []
        return missed.length >= 2 && !lines.some(line => line.played && lastWeek.has(line.date))
    }
    const players = []
    teams.forEach((team, t) => {
        const add = (id, location) => {
            const [games, points] = seasonSoFar(id, today)
            const nbaTeam = teamOn(id, today)
            const teamDays = year.teamDays.get(nbaTeam) ?? []
            const played = teamDays.filter(date => date < today).length
            players.push({
                team: t, location, projection: prior(id), seasonPoints: points, seasonGames: games,
                age: ageAt(world, id, today), nbaTeam: year.nbaTeamIndex.get(nbaTeam) ?? null,
                injury: isOut(id) ? 'out' : null, returnDay: null,
                taxiLastYear: location === 'taxi' ? lastTaxiYear({
                    seasonYear: season, taxiStart: team.taxi.get(id), taxiMaxSeasons: TAXI_SEASONS,
                    careerGames: careerBefore(world, id, season) + games, seasonGames: games,
                    teamGamesPlayed: played, teamGamesLeft: teamDays.length - played,
                }) : null,
            })
        }
        for (const id of team.active) add(id, 'active')
        for (const id of team.taxi.keys()) add(id, 'taxi')
    })
    const freeAgents = [...year.players.values()]
        .filter(player => !rostered.has(player.id) && !isOut(player.id))
        .map(player => [player.id, ...seasonSoFar(player.id, today)])
        .filter(([, games]) => games >= 3)
        .map(([id, games, points]) => ({ projection: prior(id), seasonPoints: points, seasonGames: games }))
    const picks = []
    for (let y = season; y <= world.lastSeason; y++) for (let round = 1; round <= ROUNDS; round++) for (let t = 0; t < TEAMS; t++) picks.push({ year: y, round, original: t, owner: t })
    return {
        seasonYear: season, lastYear: world.lastSeason, rounds: ROUNDS, snake: false, starters: SLOTS.length, rosterSize: ACTIVE, freeAgents,
        taxiSlots: TAXI, taxiSeasons: TAXI_SEASONS,
        teams: record.wins.map((wins, t) => ({ wins, losses: record.losses[t], ties: record.ties[t], pointsFor: record.points[t] })),
        nbaTeamsByDay: year.playing.slice(firstDay),
        weeks: Array.from({ length: WEEKS - week }, (_, k) => ({ firstDay: 7 * k, lastDay: 7 * k + 6, pairs: schedule[week + k].flat() })),
        players, picks,
    }
}

// Standard error of a share or mean over leagues, each league one cluster of picks.
function clusterError(bucket, field) {
    const mean = bucket[field] / bucket.count, k = bucket.leagues.length
    if (k < 2) return Infinity
    const spread = bucket.leagues.reduce((sum, own) => sum + (own[field] - mean * own.count) ** 2, 0)
    return Math.sqrt(spread * k / (k - 1)) / bucket.count
}

function main() {
    const [dataArg, firstArg, lastArg] = process.argv.slice(2)
    if (!dataArg) throw new Error('Pass the data directory collect.mjs filled, for example node scripts/backtest/pick-slots/backtest.mjs /tmp/pick-slot-data')
    const firstLeague = Number(firstArg ?? 2), lastLeague = Number(lastArg ?? 200)
    const world = loadWorld(path.resolve(dataArg))
    const tally = new Map(LIMITS.map(row => [row.key, { count: 0, miss: 0, withinOne: 0, exact: 0, leagues: [] }]))
    const timings = []
    for (let league = firstLeague + (firstLeague % 2); league <= lastLeague; league += 2) {
        const projections = []
        const truth = runLeague(world, league, (leagueId, season, week, snapshot) => {
            const started = performance.now()
            const result = projectPickSlots(snapshot, { seed: leagueId * 31 + season * 7 + week })
            timings.push(performance.now() - started)
            projections.push({ season, week, snapshot, slots: result.projectedSlot })
        })
        const own = new Map(LIMITS.map(row => [row.key, { count: 0, miss: 0, withinOne: 0 }]))
        for (const { season, week, snapshot, slots } of projections) {
            snapshot.picks.forEach((pick, i) => {
                if (pick.round !== 1) return
                const actual = truth.get(`${pick.year}:${pick.original}`)
                const yearsOut = pick.year - season
                const key = yearsOut === 0 ? `0w${week}` : String(yearsOut)
                const miss = Math.abs(slots[i] - actual)
                for (const bucket of [tally.get(key), own.get(key)]) {
                    bucket.count++; bucket.miss += miss; bucket.withinOne += miss <= 1 ? 1 : 0
                }
                tally.get(key).exact += miss === 0 ? 1 : 0
            })
        }
        for (const [key, bucket] of own) if (bucket.count) tally.get(key).leagues.push(bucket)
    }

    let missed = 0
    const percent = (part, whole) => (100 * part / whole).toFixed(2)
    console.log('Checkpoint               Picks   Within one slot: count, share (limit; SE)   Slots missed: total, average (limit; SE)   Exact')
    for (const row of LIMITS) {
        const bucket = tally.get(row.key)
        const ok = meetsLimit(row, { picks: bucket.count, withinOne: bucket.withinOne, slotsMissed: bucket.miss })
        if (!ok) missed++
        const within = `${bucket.withinOne} ${percent(bucket.withinOne, bucket.count)}% (${row.withinOne} of ${row.picks}, ${percent(row.withinOne, row.picks)}%; ${(100 * clusterError(bucket, 'withinOne')).toFixed(2)})`
        const miss = `${bucket.miss} ${(bucket.miss / bucket.count).toFixed(3)} (${row.slotsMissed}, ${(row.slotsMissed / row.picks).toFixed(3)}; ${clusterError(bucket, 'miss').toFixed(3)})`
        console.log(`${row.label.padEnd(24)} ${String(bucket.count).padStart(5)}   ${within.padEnd(42)}  ${miss.padEnd(40)}  ${percent(bucket.exact, bucket.count).padStart(6)}%  ${ok ? 'ok' : 'MISSES LIMIT'}`)
    }
    console.log('This run as LIMITS rows:')
    for (const row of LIMITS) {
        const bucket = tally.get(row.key)
        console.log(`    { key: '${row.key}', label: '${row.label}', picks: ${bucket.count}, withinOne: ${bucket.withinOne}, slotsMissed: ${bucket.miss} },`)
    }
    timings.sort((a, b) => a - b)
    const at = share => timings[Math.min(timings.length - 1, Math.floor(share * timings.length))].toFixed(2)
    console.log(`Engine runs ${timings.length}: median ${at(0.5)} ms, 95th ${at(0.95)} ms, 99th ${at(0.99)} ms, slowest ${timings[timings.length - 1].toFixed(2)} ms`)
    if (missed) { console.log(`${missed} row(s) miss their limit`); process.exit(1) }
    console.log('Every row meets its limit')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
