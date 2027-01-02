import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import { leagueSnapshotRevision } from '@/lib/league-changes'
import { leagueVersionSnapshot } from '@/lib/league-version'
import {
    getPlayerCompareBio,
    getPlayerCompareCoverage,
    getPlayerCompareGames,
    getPlayerCompareStarts,
} from '@/lib/players'
import type { CompareBio, CompareGame, SeasonCoverage } from '@/lib/player-compare-types'

export type ComparePlayerData = {
    bio: CompareBio | null
    games: CompareGame[]
}

type CompareCache = {
    revision: string | null
    version: string
    players: Map<string, Promise<ComparePlayerData>>
    coverage: Map<number, SeasonCoverage>
}

const leagues = new Map<string, CompareCache>()
const MAX_LEAGUES = 4
const MAX_PLAYERS = 12
onSessionCachesCleared(() => leagues.clear())

function compareCache(leagueId: string): CompareCache {
    const revision = leagueSnapshotRevision(leagueId, 'live')
    const { version } = leagueVersionSnapshot(leagueId)
    const cached = leagues.get(leagueId)
    if (revision && cached?.revision === revision && cached.version === version) return cached
    // Without a connected stream we cannot certify a previous result. Replace both maps together
    // so an older coverage request can finish without writing into the new game snapshot.
    const next = { revision, version, players: new Map<string, Promise<ComparePlayerData>>(), coverage: new Map<number, SeasonCoverage>() }
    leagues.delete(leagueId)
    if (revision) leagues.set(leagueId, next)
    if (leagues.size > MAX_LEAGUES) leagues.delete(leagues.keys().next().value!)
    return next
}

export function loadComparePlayer(leagueId: string, playerId: string): Promise<ComparePlayerData> {
    const playerCache = compareCache(leagueId).players
    const hit = playerCache.get(playerId)
    if (hit) {
        playerCache.delete(playerId)
        playerCache.set(playerId, hit)
        return hit
    }
    const promise = Promise.all([
        getPlayerCompareBio(playerId),
        getPlayerCompareGames(playerId),
        getPlayerCompareStarts(leagueId, playerId),
    ])
        .then(([bio, games, startedDates]) => {
            const starts = new Set(startedDates)
            return {
                bio,
                games: games.map((game) => ({
                    ...game,
                    started: starts.has(game.statsDate ?? game.gameDate),
                })),
            }
        })
        .catch((error: unknown) => {
            if (playerCache.get(playerId) === promise) playerCache.delete(playerId)
            throw error
        })
    playerCache.set(playerId, promise)
    if (playerCache.size > MAX_PLAYERS) playerCache.delete(playerCache.keys().next().value!)
    return promise
}

export async function loadCompareCoverage(
    leagueId: string,
    seasonYears: number[],
): Promise<Record<number, SeasonCoverage>> {
    const coverageCache = compareCache(leagueId).coverage
    const missing = [...new Set(seasonYears)].filter((year) => !coverageCache.has(year))
    if (missing.length > 0) {
        const rows = await getPlayerCompareCoverage(missing)
        for (const row of rows) coverageCache.set(row.seasonYear, row)
        for (const year of missing) {
            if (!coverageCache.has(year)) {
                coverageCache.set(year, {
                    seasonYear: year,
                    firstRecorded: null,
                    lastRecorded: null,
                    recordedGames: 0,
                    scheduledGames: 0,
                })
            }
        }
    }
    const result: Record<number, SeasonCoverage> = {}
    for (const year of seasonYears) {
        const row = coverageCache.get(year)
        if (row) result[year] = row
    }
    return result
}

export * from './player-compare-periods'
export * from './player-compare-stats'
export type { SeasonCoverage } from './player-compare-types'
