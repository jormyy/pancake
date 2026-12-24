import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NBA_DRAFT_TEAMS_PATH = path.join(ROOT, 'lib/nba-draft-teams.json')
const FIRST_DRAFT_YEAR = 2003
const DEFAULT_LAST_DRAFT_YEAR = 2026

const ESPN_DRAFT_BASE = 'https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons'

const STANDARD_ESPN_CODES = /** @type {Record<string, string>} */ ({
    GS: 'GSW',
    NY: 'NYK',
    SA: 'SAS',
    UTAH: 'UTA',
    WSH: 'WAS',
})

export const VALID_DRAFT_TEAM_CODES = new Set([
    'ATL', 'BKN', 'BOS', 'CHA', 'CHI', 'CLE', 'DAL', 'DEN', 'DET', 'GSW',
    'HOU', 'IND', 'LAC', 'LAL', 'MEM', 'MIA', 'MIL', 'MIN', 'NOP', 'NYK',
    'OKC', 'ORL', 'PHI', 'PHX', 'POR', 'SAC', 'SAS', 'TOR', 'UTA', 'WAS',
    // Historical codes active on draft night for 2003-2012 franchises.
    'NJN', 'NOH', 'NOK', 'SEA',
])

/**
 * Normalize an ESPN team abbreviation to the official 3-letter NBA code in force on draft night.
 * ESPN labels a season by its ending year (e.g. seasons/2012 is 2011-12), which lags April/May
 * pre-draft rebrands by one year (Brooklyn Nets Apr 30 2012; New Orleans Pelicans Apr 18 2013).
 *
 * @param {number} draftYear
 * @param {string} rawAbbreviation
 * @returns {string}
 */
export function normalizeDraftTeamAbbreviation(draftYear, rawAbbreviation) {
    const raw = rawAbbreviation.trim().toUpperCase()
    if (raw === 'NJ') return draftYear >= 2012 ? 'BKN' : 'NJN'
    if (raw === 'NO') {
        if (draftYear === 2006) return 'NOK'
        if (draftYear <= 2012) return 'NOH'
        return 'NOP'
    }
    const code = STANDARD_ESPN_CODES[raw] ?? raw
    if (!VALID_DRAFT_TEAM_CODES.has(code)) {
        throw new Error(`Unexpected NBA draft team code "${rawAbbreviation}" in ${draftYear}`)
    }
    return code
}

/**
 * @param {Record<string, string>} data
 */
export function validateDraftTeamsMap(data) {
    const years = Object.keys(data).sort()
    if (years.length === 0) throw new Error('Draft teams map is empty')
    for (const key of years) {
        if (!/^\d{4}$/.test(key)) throw new Error(`Invalid draft year key: ${key}`)
        const value = data[key]
        if (typeof value !== 'string' || value.length === 0) throw new Error(`Missing picks for ${key}`)
        const picks = value.split(' ')
        if (picks.length < 50 || picks.length > 65) {
            throw new Error(`Unexpected pick count for ${key}: ${picks.length}`)
        }
        for (const code of picks) {
            if (!/^[A-Z]{3}$/.test(code) || !VALID_DRAFT_TEAM_CODES.has(code)) {
                throw new Error(`Invalid draft team code "${code}" in ${key}`)
            }
        }
        if (value.length !== picks.length * 4 - 1) {
            throw new Error(`Non-canonical spacing in ${key}`)
        }
    }
}

/** @param {string} url @returns {Promise<any>} */
async function fetchJson(url) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) })
            if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
            return await response.json()
        } catch (error) {
            if (attempt === 2) throw error
            await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
        }
    }
    throw new Error(`Failed to fetch ${url}`)
}

/**
 * @param {number} year
 * @param {Map<string, string>} teamCache
 * @returns {Promise<string>}
 */
async function fetchDraftYear(year, teamCache) {
    const payload = await fetchJson(`${ESPN_DRAFT_BASE}/${year}/draft/rounds?limit=10`)
    const items = Array.isArray(payload?.items) ? payload.items : []
    /** @type {{ overall: number; teamRef: string }[]} */
    const picks = []
    for (const round of items) {
        for (const pick of Array.isArray(round?.picks) ? round.picks : []) {
            if (pick?.status?.name !== 'SELECTION_MADE') continue
            const overall = Number(pick?.overall)
            const teamRef = typeof pick?.team?.$ref === 'string' ? pick.team.$ref : ''
            if (!Number.isInteger(overall) || overall < 1 || !teamRef) {
                throw new Error(`Malformed pick in ${year} draft payload`)
            }
            picks.push({ overall, teamRef })
        }
    }
    picks.sort((left, right) => left.overall - right.overall)
    if (picks.length < 50) throw new Error(`Incomplete ${year} draft board: ${picks.length} picks`)

    const uniqueRefs = [...new Set(picks.map(pick => pick.teamRef).filter(ref => !teamCache.has(ref)))]
    for (let offset = 0; offset < uniqueRefs.length; offset += 8) {
        const batch = uniqueRefs.slice(offset, offset + 8)
        const resolved = await Promise.all(batch.map(async ref => {
            const team = await fetchJson(ref)
            if (typeof team?.abbreviation !== 'string' || !team.abbreviation.trim()) {
                throw new Error(`Missing team abbreviation at ${ref}`)
            }
            return /** @type {[string, string]} */ ([ref, team.abbreviation])
        }))
        for (const [ref, abbrev] of resolved) teamCache.set(ref, abbrev)
    }

    /** @type {string[]} */
    const codes = []
    for (let index = 0; index < picks.length; index += 1) {
        const expectedOverall = index + 1
        if (picks[index].overall !== expectedOverall) {
            throw new Error(`Non-contiguous overall pick in ${year}: expected ${expectedOverall}, saw ${picks[index].overall}`)
        }
        const raw = teamCache.get(picks[index].teamRef)
        if (!raw) throw new Error(`Unresolved team ref ${picks[index].teamRef}`)
        codes.push(normalizeDraftTeamAbbreviation(year, raw))
    }
    return codes.join(' ')
}

/** @param {string[]} argv */
async function main(argv) {
    const checkOnly = argv.includes('--check')
    if (checkOnly) {
        const existing = JSON.parse(await readFile(NBA_DRAFT_TEAMS_PATH, 'utf8'))
        validateDraftTeamsMap(existing)
        console.log(`OK ${NBA_DRAFT_TEAMS_PATH} (${Object.keys(existing).length} draft years)`)
        return
    }

    /** @type {number[]} */
    const targetYears = []
    let mergeExisting = false
    for (const arg of argv) {
        if (arg.startsWith('--year=')) {
            const year = Number(arg.slice('--year='.length))
            if (!Number.isInteger(year) || year < FIRST_DRAFT_YEAR || year > 2100) {
                throw new Error(`Invalid --year value: ${arg}`)
            }
            targetYears.push(year)
            mergeExisting = true
        }
    }
    if (targetYears.length === 0) {
        const toArg = argv.find(arg => arg.startsWith('--to='))
        const lastYear = toArg ? Number(toArg.slice('--to='.length)) : DEFAULT_LAST_DRAFT_YEAR
        if (!Number.isInteger(lastYear) || lastYear < FIRST_DRAFT_YEAR || lastYear > 2100) {
            throw new Error(`Invalid --to value: ${toArg}`)
        }
        for (let year = FIRST_DRAFT_YEAR; year <= lastYear; year += 1) targetYears.push(year)
    }

    /** @type {Record<string, string>} */
    const result = mergeExisting ? JSON.parse(await readFile(NBA_DRAFT_TEAMS_PATH, 'utf8')) : {}
    /** @type {Map<string, string>} */
    const teamCache = new Map()
    for (const year of targetYears) {
        result[String(year)] = await fetchDraftYear(year, teamCache)
    }

    /** @type {Record<string, string>} */
    const sorted = {}
    for (const key of Object.keys(result).sort()) sorted[key] = result[key]
    validateDraftTeamsMap(sorted)
    await writeFile(NBA_DRAFT_TEAMS_PATH, `${JSON.stringify(sorted, null, 2)}\n`)
    const totalPicks = Object.values(sorted).reduce((sum, line) => sum + line.split(' ').length, 0)
    console.log(`Wrote ${NBA_DRAFT_TEAMS_PATH} (${Object.keys(sorted).length} years, ${totalPicks} picks)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    await main(process.argv.slice(2))
}
