import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { runnerImport } from 'vite'
import { predictPickFinishes } from '../../../supabase/functions/_shared/pickPredictions.ts'
import { loadWorld, runLeague } from '../pick-slots/backtest.mjs'
import { replayWeek } from './matchups.mjs'
import { Measurements } from './metrics.mjs'
import { seasonInputs, sleeper, SOURCES } from './players.mjs'
import { sleeperArchive } from './sleeper-archive.mjs'

const { projectPickSlots, slotOddsToThirds } = createRequire(import.meta.url)('@pancake/core')
const [directory, split, referenceFile, source = 'season'] = process.argv.slice(2)
if (!directory || !['fit', 'holdout', 'confirm', 'automatic'].includes(split) || !SOURCES.includes(source)) throw new Error('Usage: node scripts/backtest/forecasts/audit.mjs DATA_DIR fit|holdout|confirm|automatic [REFERENCE_COMPUTE_TS [season|internal|sleeper|sleeper-prior]]')
const fit = split === 'fit', automatic = split === 'automatic'
const reference = referenceFile ? (await import(pathToFileURL(referenceFile).href)).computeForecast : null
/** @type {import('vite').InlineConfig} */
const config = { configFile: false, envDir: false, resolve: { alias: { '@': process.cwd() } } }
const { module: { projectPlayoffs } } = await runnerImport('lib/playoff-projection.ts', config)
const { module: { sleeperProjectionPoints } } = await runnerImport('lib/projections.ts', config)
const { module: { parseSleeperProjections } } = await runnerImport('supabase/functions/sync-sleeper-projections/parser.ts', config)
const { module: { normalizeFantasyProsTeam } } = await runnerImport('supabase/functions/sync-projections/match.ts', config)
const dir = path.resolve(directory), world = loadWorld(dir)
const metrics = new Measurements()
const seasons = fit ? [2022, 2023, 2024] : [2025, 2026]
const inputs = new Map(seasons.map(season => [season, { ...seasonInputs(dir, world, season, metrics), archive: source.startsWith('sleeper') ? sleeperArchive(dir, season) : null }]))
const coverage = fit ? null : sleeper(dir, metrics, sleeperProjectionPoints, parseSleeperProjections, normalizeFantasyProsTeam)

function standings(teams) {
    return teams.map(({ wins, losses, ties, pointsFor }, t) => ({ memberId: String(t), teamName: String(t), wins, losses, ties, pointsFor,
        maxPointsFor: 0, pointsAgainst: 0 }))
}

// The retired logistic model took player values, not stat lines. No historical
// trade prices accompany the boxes, so use the same preseason priors as a proxy.
function legacyTiers(snapshot) {
    const teams = snapshot.teams.map(({ wins, ties }, team) => ({ id: String(team), wins, ties,
        players: snapshot.players.filter(p => p.team === team).map(p => ({ value: p.projection, age: p.age })) }))
    const games = snapshot.weeks.flatMap(({ pairs }) => Array.from({ length: pairs.length / 2 }, (_, i) =>
        ({ home: String(pairs[2 * i]), away: String(pairs[2 * i + 1]) })))
    const seasonGames = snapshot.weeks.length + snapshot.teams[0].wins + snapshot.teams[0].losses + snapshot.teams[0].ties
    return metrics.time('legacy tiers', () => Array.from({ length: snapshot.lastYear - snapshot.seasonYear + 1 },
        (_, years) => predictPickFinishes(teams, games, years, seasonGames)))
}

function evaluateLeague(league) {
    const predictions = [], brackets = [], finals = new Map()
    const truth = runLeague(world, league, (_, season, week, snapshot) => {
        const seed = league * 31 + season * 7 + week
        const legacy = legacyTiers(snapshot)
        for (const sims of [2000, 1000]) {
            const result = metrics.time(`pick ${sims}`, () => projectPickSlots(snapshot, { seed, sims }))
            predictions.push({ season, week, sims, picks: snapshot.picks, result, legacy })
        }
        if (week && inputs.has(season)) {
            const table = standings(snapshot.teams)
            const projection = metrics.time('bracket', () => projectPlayoffs(table, { playoffEntrants: 6 }))
            brackets.push({ season, week, seeds: projection.seeds })
        }
    }, {
        week(season, week, active, pairs) {
            if (inputs.has(season)) replayWeek(world, season, week, active, pairs, inputs.get(season), metrics, { reference, automatic, source })
        },
        finish(season, record) {
            // The draft and playoff orders break equal records differently: both
            // favor higher scoring. Reversing the draft slots is not a seed oracle.
            const order = record.wins.map((_, i) => i).sort((a, b) =>
                2 * (record.wins[b] - record.wins[a]) + record.ties[b] - record.ties[a] || record.points[b] - record.points[a])
            finals.set(season, order.slice(0, 6).map(String))
        },
    })
    for (const { season, week, seeds } of brackets) {
        const actual = finals.get(season)
        for (const seed of seeds) {
            metrics.points(`week ${week} entrant miss`, Number(!actual.includes(seed.memberId)), 0)
            metrics.points(`week ${week} seed miss`, Number(actual[seed.seed - 1] !== seed.memberId), 0)
        }
    }
    for (const { season, week, sims, picks, result, legacy } of predictions) {
        const n = result.teams
        picks.forEach((pick, i) => {
            if (pick.round !== 1) return
            const actual = truth.get(`${pick.year}:${pick.original}`)
            const odds = result.odds.subarray(i * n, (i + 1) * n)
            const outcome = Array.from({ length: n }, (_, k) => Number(k + 1 === actual))
            const bucket = pick.year === season ? `week ${week}` : `year +${pick.year - season}`
            metrics.probability(`slot ${sims}`, odds, outcome)
            metrics.probability(`${bucket} ${sims}`, odds, outcome)
            metrics.points(`slot miss ${sims}`, result.projectedSlot[i], actual)
            const tier = Object.values(slotOddsToThirds(outcome))
            metrics.probability(`tier ${sims}`, Object.values(slotOddsToThirds(odds)), tier)
            metrics.points(`expected slot ${sims}`, odds.reduce((sum, p, k) => sum + p * (k + 1), 0), actual)
            if (sims === 2000) metrics.probability('legacy tier proxy', Object.values(legacy[pick.year - season][pick.original].odds), tier)
        })
    }
}

const leagues = fit || automatic ? 20 : 100
const offset = automatic ? 400 : split === 'confirm' ? 200 : 0
for (let i = 1; i <= leagues; i++) evaluateLeague(2 * i - Number(fit) + offset)
console.log(JSON.stringify({ split, source, leagues, matchupSeasons: seasons, coverage, ...metrics.report() }, null, 2))
