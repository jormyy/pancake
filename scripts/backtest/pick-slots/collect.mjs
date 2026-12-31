// The pick replay uses October through April, even for the shortened 2020-21 season.
// --sleeper adds just the games covered by the dated projection fixtures, not a new pick season.
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const SEASONS = [2021, 2022, 2023, 2024, 2025, 2026]
const dir = path.resolve(process.argv[2] ?? '')
if (!process.argv[2] || process.argv[2].startsWith('--')) throw new Error('Pass the data directory, for example node scripts/backtest/pick-slots/collect.mjs /tmp/pick-slot-data')
fs.mkdirSync(dir, { recursive: true })

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function get(url) {
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const response = await fetch(url, { headers: { 'User-Agent': 'pick-slot-backtest/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(20000) })
            if (response.ok) return await response.json()
            if (response.status === 404) return null
        } catch { /* retried below */ }
        await pause(500 * (attempt + 1))
    }
    throw new Error(`Download failed after four tries: ${url}`)
}
async function pool(items, width, work) {
    let next = 0
    await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) await work(items[next++]) }))
}
const day = date => date.toISOString().slice(0, 10).replace(/-/g, '')

const sleeper = process.argv.includes('--sleeper')
const plays = process.argv.includes('--plays')
if (plays) fs.mkdirSync(path.join(dir, 'plays'), { recursive: true })
for (const season of sleeper ? [...SEASONS, 2027] : SEASONS) {
    const file = path.join(dir, `box_${season}.jsonl`)
    const savePlays = plays && season >= 2022 && season <= 2026
    if (fs.existsSync(file)) {
        if (savePlays) {
            const ids = new Set(fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).g))
            if ([...ids].some(id => !fs.existsSync(path.join(dir, 'plays', `${id}.json.gz`)))) {
                throw new Error('Missing plays for existing boxes. Collect with --plays in a fresh directory.')
            }
        }
        console.error(`${season}: already collected`)
        continue
    }
    const events = new Map()
    const days = []
    const start = season === 2027 ? Date.UTC(2026, 9, 20) : Date.UTC(season - 1, 9, 1)
    const end = season === 2027 ? Date.UTC(2026, 10, 2) : Date.UTC(season, 4, 1)
    for (let date = start; date < end; date += 86400000) days.push(day(new Date(date)))
    await pool(days, 8, async date => {
        const board = await get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date}`)
        // Season type 2 is the regular season; preseason, play-in and playoff games are left out.
        for (const event of board?.events ?? []) if (event.season?.type === 2 && event.competitions?.[0]?.status?.type?.completed) events.set(event.id, event.date)
    })
    const rows = []
    await pool([...events], 12, async ([id, date]) => {
        const summary = await get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${id}`)
        if (!summary) return
        if (savePlays) fs.writeFileSync(path.join(dir, 'plays', `${id}.json.gz`), gzipSync(JSON.stringify(summary.plays ?? [])))
        const tipoff = summary.header?.competitions?.[0]?.date ?? date
        for (const team of summary.boxscore?.players ?? []) {
            const table = team.statistics?.[0]
            if (!table) continue
            const column = Object.fromEntries(table.names.map((name, index) => [name, index]))
            for (const athlete of table.athletes ?? []) {
                const base = { s: season, g: id, d: tipoff, t: team.team?.abbreviation, a: athlete.athlete?.id, n: athlete.athlete?.displayName, p: athlete.athlete?.position?.abbreviation }
                if (athlete.didNotPlay || !athlete.stats?.length) { rows.push({ ...base, dnp: 1 }); continue }
                const stat = name => athlete.stats[column[name]]
                const [fgm, fga] = stat('FG').split('-').map(Number), [tpm, tpa] = stat('3PT').split('-').map(Number), [ftm, fta] = stat('FT').split('-').map(Number)
                rows.push({ ...base, min: Number(stat('MIN')) || 0, pts: +stat('PTS'), fgm, fga, tpm, tpa, ftm, fta, reb: +stat('REB'), ast: +stat('AST'), to: +stat('TO'), stl: +stat('STL'), blk: +stat('BLK') })
            }
        }
    })
    fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n'))
    console.error(`${season}: ${events.size} games, ${rows.length} player lines`)
}

const athleteFile = path.join(dir, 'athletes.json')
const ids = new Set()
for (const season of SEASONS) for (const line of fs.readFileSync(path.join(dir, `box_${season}.jsonl`), 'utf8').split('\n')) if (line) ids.add(JSON.parse(line).a)
const athletes = fs.existsSync(athleteFile) ? JSON.parse(fs.readFileSync(athleteFile, 'utf8')) : {}
await pool([...ids].filter(id => id && !athletes[id]), 12, async id => {
    const athlete = await get(`https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/athletes/${id}`).catch(() => null)
    athletes[id] = { dob: athlete?.dateOfBirth ?? null, draft: athlete?.draft ? { year: athlete.draft.year, round: athlete.draft.round, pick: athlete.draft.selection } : null }
})
fs.writeFileSync(athleteFile, JSON.stringify(athletes))
console.error(`athletes: ${Object.keys(athletes).length}`)
