// Sleeper keeps its past daily projections, so the audit can replay provider numbers.
// Collect them beside the box scores: node scripts/backtest/forecasts/sleeper-archive.mjs DATA_DIR
import fs from 'node:fs'
import path from 'node:path'
import { normalizeName } from '../../../supabase/functions/_shared/nameMatch.ts'
import { fantasyPoints, gameDay } from '../pick-slots/backtest.mjs'
import { box } from './players.mjs'

const WEEKS = 25
const file = (dir, season, week) => path.join(dir, 'sleeper', `${season}_${week}.json`)

async function collect(dir) {
    fs.mkdirSync(path.join(dir, 'sleeper'), { recursive: true })
    for (let season = 2022; season <= 2026; season++) for (let week = 1; week <= WEEKS; week++) {
        const target = file(dir, season, week)
        if (fs.existsSync(target)) continue
        const response = await fetch(`https://api.sleeper.app/projections/nba/${season - 1}/${week}?season_type=regular`, { signal: AbortSignal.timeout(20000) })
        if (!response.ok) throw new Error(`Sleeper answered ${response.status} for ${season - 1} week ${week}`)
        const rows = (await response.json()).filter(row => row.date && row.player && row.stats)
        fs.writeFileSync(target, JSON.stringify(rows.map(({ date, player_id, player, stats }) =>
            ({ date, player: player_id, name: `${player.first_name} ${player.last_name}`, stats }))))
    }
}

// Sleeper ids carry no ESPN id. Use the player whose name and game dates match most of a Sleeper player's rows.
export function sleeperArchive(dir, season) {
    const named = new Map(), votes = new Map()
    for (const row of box(dir, season)) {
        const key = `${gameDay(row.d)}:${normalizeName(row.n)}`
        named.set(key, named.has(key) && named.get(key) !== row.a ? null : row.a)
    }
    const rows = Array.from({ length: WEEKS }, (_, i) => JSON.parse(fs.readFileSync(file(dir, season, i + 1), 'utf8'))).flat()
    for (const row of rows) {
        const id = named.get(`${row.date}:${normalizeName(row.name)}`)
        if (!id) continue
        if (!votes.has(row.player)) votes.set(row.player, new Map())
        votes.get(row.player).set(id, (votes.get(row.player).get(id) ?? 0) + 1)
    }
    const byPlayer = new Map()
    for (const { date, player, stats } of rows) {
        const [match] = [...votes.get(player) ?? []].sort((a, b) => b[1] - a[1])
        if (!match) continue
        if (!byPlayer.has(match[0])) byPlayer.set(match[0], [])
        byPlayer.get(match[0]).push({ date, points: sleeperPoints(stats) })
    }
    for (const list of byPlayer.values()) list.sort((a, b) => a.date.localeCompare(b.date))
    return byPlayer
}

// A ruled-out player keeps a row without a projected game. Attempts can round below makes.
export const sleeperPoints = stats => stats.gp ? Math.round(100 * fantasyPoints({ ...stats,
    fga: Math.max(stats.fga ?? 0, stats.fgm ?? 0), fta: Math.max(stats.fta ?? 0, stats.ftm ?? 0) })) / 100 : 0

if (import.meta.main) {
    if (!process.argv[2]) throw new Error('Usage: node scripts/backtest/forecasts/sleeper-archive.mjs DATA_DIR')
    await collect(path.resolve(process.argv[2]))
}
