import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import {
    getPlayerCompareBio,
    getPlayerCompareCoverage,
    getPlayerCompareGames,
} from '@/lib/players'
import type { CompareBio, CompareGame, SeasonCoverage } from '@/lib/player-compare-types'

export type ComparePlayerData = {
    bio: CompareBio | null
    games: CompareGame[]
}

const playerCache = new Map<string, Promise<ComparePlayerData>>()
const coverageCache = new Map<number, SeasonCoverage>()

onSessionCachesCleared(() => {
    playerCache.clear()
    coverageCache.clear()
})

export function loadComparePlayer(playerId: string): Promise<ComparePlayerData> {
    const hit = playerCache.get(playerId)
    if (hit) return hit
    const promise = Promise.all([getPlayerCompareBio(playerId), getPlayerCompareGames(playerId)])
        .then(([bio, games]) => ({ bio, games }))
        .catch((error: unknown) => {
            if (playerCache.get(playerId) === promise) playerCache.delete(playerId)
            throw error
        })
    playerCache.set(playerId, promise)
    return promise
}

export async function loadCompareCoverage(
    seasonYears: number[],
): Promise<Record<number, SeasonCoverage>> {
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
