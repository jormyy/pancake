export const MATCHUP_FORECAST_VERSION = 'independent-games-v1'

export type ForecastGame = {
    gameId: string
    playerId: string
    memberId: string
    expectedPoints: number | null
    variance: number | null
    completed: boolean
    eligible: boolean
}

export type ForecastTeam = {
    memberId: string
    currentPoints: number
    projectedFinal: number | null
    winProbability: number | null
    remainingGames: number
    coveredGames: number
    variance: number | null
}

export type MatchupEstimate = {
    modelVersion: string
    status: 'available' | 'limited' | 'unavailable'
    teams: ForecastTeam[]
    tieProbability: number | null
    missingInputs: string[]
}

const SQRT_2PI = Math.sqrt(2 * Math.PI)

export function sampleScoringVariation(values: readonly number[]): { mean: number; variance: number; samples: number } | null {
    const n = values.length
    let sum = 0
    for (let i = 0; i < n; i++) {
        const v = values[i]
        if (!Number.isFinite(v)) throw new Error('Scoring observations must be finite.')
        sum += v
    }
    if (n < 5) return null
    const mean = sum / n
    let sq = 0
    for (let i = 0; i < n; i++) {
        const diff = values[i] - mean
        sq += diff * diff
    }
    return { mean, variance: sq / (n - 1), samples: n }
}

function normalCdf(value: number): number {
    if (value === 0) return 0.5
    const magnitude = Math.abs(value)
    const t = 1 / (1 + 0.2316419 * magnitude)
    const tail = Math.exp(-magnitude * magnitude / 2) / SQRT_2PI * t *
        (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
    const p = value > 0 ? 1 - tail : tail
    return p < 0 ? 0 : p > 1 ? 1 : p
}

export function estimateMatchup(
    scores: readonly { memberId: string; currentPoints: number }[],
    games: readonly ForecastGame[],
    missingInputs: readonly string[] = [],
): MatchupEstimate {
    if (scores.length !== 2) {
        throw new Error('A forecast requires two distinct teams and finite current scores.')
    }
    const s0 = scores[0], s1 = scores[1]
    const m0 = s0.memberId, m1 = s1.memberId
    if (!m0 || !m1 || m0 === m1 || !Number.isFinite(s0.currentPoints) || !Number.isFinite(s1.currentPoints)) {
        throw new Error('A forecast requires two distinct teams and finite current scores.')
    }
    const seen = new Map<string, Set<string>>()
    let missing: Set<string> | null = missingInputs.length > 0 ? new Set(missingInputs) : null
    let rem0 = 0, cov0 = 0, pts0 = 0, var0 = 0, hasAllVar0 = true
    let rem1 = 0, cov1 = 0, pts1 = 0, var1 = 0, hasAllVar1 = true

    for (let i = 0; i < games.length; i++) {
        const game = games[i]
        const pid = game.playerId, gid = game.gameId, mid = game.memberId
        const isTeam0 = mid === m0
        if (!pid || !gid || (!isTeam0 && mid !== m1)) {
            throw new Error('A forecast game must identify one player, game, and participating owner.')
        }
        let playerGames = seen.get(pid)
        if (!playerGames) {
            playerGames = new Set<string>()
            seen.set(pid, playerGames)
        } else if (playerGames.has(gid)) {
            throw new Error('A forecast game must identify one player, game, and participating owner.')
        }
        const ep = game.expectedPoints
        const gv = game.variance
        if ((ep !== null && !Number.isFinite(ep)) || (gv !== null && (!Number.isFinite(gv) || gv < 0))) {
            throw new Error('Forecast points and scoring variation must be valid numbers.')
        }
        playerGames.add(gid)
        if (!game.eligible || game.completed) continue
        if (isTeam0) {
            rem0++
            if (ep !== null) { cov0++; pts0 += ep }
            else { (missing ??= new Set()).add(`Projection unavailable: ${pid}`) }
            if (gv !== null) { var0 += gv }
            else { hasAllVar0 = false; (missing ??= new Set()).add(`Scoring history unavailable: ${pid}`) }
        } else {
            rem1++
            if (ep !== null) { cov1++; pts1 += ep }
            else { (missing ??= new Set()).add(`Projection unavailable: ${pid}`) }
            if (gv !== null) { var1 += gv }
            else { hasAllVar1 = false; (missing ??= new Set()).add(`Scoring history unavailable: ${pid}`) }
        }
    }

    const pf0 = cov0 === rem0 ? s0.currentPoints + pts0 : null
    const pf1 = cov1 === rem1 ? s1.currentPoints + pts1 : null
    const tv0 = hasAllVar0 ? var0 : null
    const tv1 = hasAllVar1 ? var1 : null
    const teams: ForecastTeam[] = [
        { memberId: m0, currentPoints: s0.currentPoints, projectedFinal: pf0, winProbability: null, remainingGames: rem0, coveredGames: cov0, variance: tv0 },
        { memberId: m1, currentPoints: s1.currentPoints, projectedFinal: pf1, winProbability: null, remainingGames: rem1, coveredGames: cov1, variance: tv1 },
    ]
    const hasMissing = missing !== null && missing.size > 0
    let tieProbability: number | null = null
    if (!hasMissing && pf0 !== null && pf1 !== null) {
        const variance = (tv0 ?? 0) + (tv1 ?? 0)
        if (variance === 0) {
            teams[0].winProbability = pf0 > pf1 ? 1 : 0
            teams[1].winProbability = pf1 > pf0 ? 1 : 0
            tieProbability = pf0 === pf1 ? 1 : 0
        } else {
            teams[0].winProbability = normalCdf((pf0 - pf1) / Math.sqrt(variance))
            teams[1].winProbability = 1 - teams[0].winProbability
            tieProbability = 0
        }
    }
    return {
        modelVersion: MATCHUP_FORECAST_VERSION,
        status: !hasMissing ? 'available' : (cov0 > 0 || cov1 > 0) ? 'limited' : 'unavailable',
        teams,
        tieProbability,
        missingInputs: hasMissing ? [...missing!].sort() : [],
    }
}
