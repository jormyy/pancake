import { calculateFantasyPoints, roundFantasyPoints } from '../scoring/formula'
import type { ScoringSettings, StatLine } from '../scoring/types'
import { liveLineStats } from './codec'
import { gameAvailable, isPausedClockStatusText } from './phase'
export { liveLineStats } from './codec'

export type LiveLine = [id: string, points: number, rebounds: number, assists: number, steals: number, blocks: number,
    turnovers: number, threesMade: number, fieldGoalsMade: number, fieldGoalsAttempted: number,
    freeThrowsMade: number, freeThrowsAttempted: number, fouls: number, minutes: number | null, didNotPlay: number]

export type PublicLiveGame = {
    id: string
    nbaId: string | null
    espnId: string | null
    gameDate?: string
    source?: 'nba' | 'espn'
    status: 'Scheduled' | 'InProgress' | 'Final'
    updatedAt: number
    observedAt?: number
    completionPending?: boolean
    period?: number
    clock?: string
    statusText?: string
    home: { team: string; score: number; players: LiveLine[] }
    away: { team: string; score: number; players: LiveLine[] }
    onCourt?: string[]
}

export type LiveSnapshot = { version: 1; mode: 'public' | 'database'; date: string; capturedAt: number; games: PublicLiveGame[]; unavailable?: string[] }

export type SavedLivePlayer = {
    gameDate?: string
    playerId: string
    memberId: string
    nbaId: string | null
    espnId: string | null
    team: string | null
    gameId: string | null
    savedPoints: number
    savedAt: number
    starter: boolean
    final?: boolean
    scheduledAt?: number
}

export type SavedLiveMatchup = {
    id: string
    homeMemberId: string
    awayMemberId: string
    homePoints: number
    awayPoints: number
    finalized: boolean
    ready?: boolean
    players: SavedLivePlayer[]
}

export type PublicLiveStats = StatLine & {
    minutesPlayed: number | null
    fouls: number
}

type IndexedGame = {
    game: PublicLiveGame
    gameDate: string
    validUpdatedAt: boolean
    current: boolean
    canBeOnCourt: boolean
    homePlayers: Map<string, LiveLine | null> | null
    awayPlayers: Map<string, LiveLine | null> | null
    onCourtSet: Set<string> | null
}

const ZERO_CLOCK_RE = /^PT(?:0+M)?0+(?:\.0+)?S$/

function indexPlayers(players: LiveLine[]): Map<string, LiveLine | null> {
    const map = new Map<string, LiveLine | null>()
    for (let i = 0; i < players.length; i++) {
        const row = players[i]
        const id = row[0]
        map.set(id, map.has(id) ? null : row)
    }
    return map
}

function addTeamEntry(map: Map<string, IndexedGame[]>, key: string, entry: IndexedGame) {
    let list = map.get(key)
    if (!list) { list = []; map.set(key, list) }
    list.push(entry)
}

export function overlayLiveScores(saved: readonly SavedLiveMatchup[], snapshot: LiveSnapshot | null, settings: ScoringSettings, now: number) {
    const mode = snapshot?.mode ?? 'public'
    const maxUpdatedAt = now + 5000
    const usable = snapshot?.version === 1 && Number.isFinite(snapshot.capturedAt)
        && snapshot.capturedAt <= maxUpdatedAt && now - snapshot.capturedAt <= 120000
    const stats: Record<string, PublicLiveStats> = {}
    const onCourt = new Set<string>()
    const sources: Record<string, PublicLiveGame['source']> = {}
    let delayed = false

    let byNbaId: Map<string, IndexedGame | null> | null = null
    let byDateTeam: Map<string, IndexedGame[]> | null = null
    let byDateTeamNullNbaId: Map<string, IndexedGame[]> | null = null
    let entries: IndexedGame[] | null = null
    let hasLiveGame = false

    if (usable && mode === 'public' && snapshot) {
        byNbaId = new Map()
        const snapGames = snapshot.games
        const snapDate = snapshot.date
        entries = new Array<IndexedGame>(snapGames.length)
        for (let i = 0; i < snapGames.length; i++) {
            const game = snapGames[i]
            const isInProgress = game.status === 'InProgress'
            if (isInProgress) hasLiveGame = true
            const gameDate = game.gameDate ?? snapDate
            const validUpdatedAt = Number.isFinite(game.updatedAt) && game.updatedAt <= maxUpdatedAt
            const observedAt = game.observedAt ?? snapshot.capturedAt
            const current = observedAt <= maxUpdatedAt && now - observedAt <= 120000
            const canBeOnCourt = validUpdatedAt && isInProgress && gameDate === snapDate && current
                && !game.completionPending && now - game.updatedAt <= 120000 && Boolean(game.onCourt?.length)
                && gameAvailable({ status: game.status, game_status_text: game.statusText })
                && !isPausedClockStatusText(game.statusText)
                && !ZERO_CLOCK_RE.test(game.clock ?? '')
            const entry: IndexedGame = {
                game, gameDate, validUpdatedAt, current, canBeOnCourt,
                homePlayers: null, awayPlayers: null, onCourtSet: null,
            }
            entries[i] = entry
            if (game.nbaId) {
                byNbaId.set(game.nbaId, byNbaId.has(game.nbaId) ? null : entry)
            } else {
                if (!byDateTeamNullNbaId) byDateTeamNullNbaId = new Map()
                addTeamEntry(byDateTeamNullNbaId, `${gameDate}\0${game.home.team}`, entry)
                if (game.away.team !== game.home.team) addTeamEntry(byDateTeamNullNbaId, `${gameDate}\0${game.away.team}`, entry)
            }
        }
    }

    const ensureByDateTeam = () => {
        if (byDateTeam || !entries) return byDateTeam
        byDateTeam = new Map()
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]
            addTeamEntry(byDateTeam, `${entry.gameDate}\0${entry.game.home.team}`, entry)
            if (entry.game.away.team !== entry.game.home.team) addTeamEntry(byDateTeam, `${entry.gameDate}\0${entry.game.away.team}`, entry)
        }
        return byDateTeam
    }

    const matchups = new Array(saved.length)
    let anyStale = false

    for (let m = 0; m < saved.length; m++) {
        const matchup = saved[m]
        let homePoints = matchup.homePoints, awayPoints = matchup.awayPoints
        let stale = !matchup.finalized && mode === 'public' && (!usable || matchup.ready === false)

        if (usable && mode === 'public' && !matchup.finalized && snapshot && byNbaId) {
            const rawPlayers = matchup.players
            let needPartition = false
            let sawNoGameId = false
            for (let i = 0; i < rawPlayers.length; i++) {
                if (!rawPlayers[i].gameId) sawNoGameId = true
                else if (sawNoGameId) { needPartition = true; break }
            }
            let ordered: readonly SavedLivePlayer[] = rawPlayers
            if (needPartition) {
                const tmp: SavedLivePlayer[] = []
                for (let i = 0; i < rawPlayers.length; i++) if (rawPlayers[i].gameId) tmp.push(rawPlayers[i])
                for (let i = 0; i < rawPlayers.length; i++) if (!rawPlayers[i].gameId) tmp.push(rawPlayers[i])
                ordered = tmp
            }

            // Track unique playerIds with one index map and zero wrapper allocations unless a playerId repeats.
            const firstSeenIdx = new Map<string, number>()
            let seen: Set<string> | null = null
            let resolved: Set<string> | null = null
            let resolvedDates: (string | undefined)[] | null = null
            let resolvedGameIds: (string | undefined)[] | null = null
            const snapDate = snapshot.date

            for (let i = 0; i < ordered.length; i++) {
                const player = ordered[i]
                if (player.final) continue
                const prevIdx = firstSeenIdx.get(player.playerId)
                if (prevIdx === undefined) {
                    firstSeenIdx.set(player.playerId, i)
                } else {
                    const prevSeen = ordered[prevIdx]
                    if (!seen) seen = new Set()
                    seen.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${prevSeen.gameDate ?? ''}\0${prevSeen.gameId ?? ''}`)
                    const key = `${player.memberId}\0${player.playerId}\0${player.gameDate ?? ''}\0${player.gameId ?? ''}`
                    if (seen.has(key)) { stale = true; continue }
                    seen.add(key)
                }

                let matched: IndexedGame | null = null
                let matchCount = 0
                if (player.gameId) {
                    const byId = byNbaId.get(player.gameId)
                    if (byId === null) { stale = true; continue }
                    if (byId) { matched = byId; matchCount = 1 }
                    if (byDateTeamNullNbaId) {
                        const fallback = byDateTeamNullNbaId.get(`${player.gameDate ?? snapDate}\0${player.team ?? ''}`)
                        if (fallback) {
                            for (let j = 0; j < fallback.length; j++) {
                                if (fallback[j] !== matched) { matched = fallback[j]; matchCount++ }
                            }
                        }
                    }
                } else {
                    const map = ensureByDateTeam()
                    const byTeam = map?.get(`${player.gameDate ?? snapDate}\0${player.team ?? ''}`)
                    if (byTeam) {
                        matchCount = byTeam.length
                        if (matchCount === 1) matched = byTeam[0]
                    }
                }
                if (matchCount === 0) continue
                if (matchCount !== 1 || !matched) { stale = true; continue }

                const game = matched.game
                if (player.gameDate && player.gameDate !== matched.gameDate) { stale = true; continue }
                if (prevIdx === undefined) {
                    if (resolvedDates) {
                        resolvedDates[i] = matched.gameDate
                        resolvedGameIds![i] = game.id
                    }
                } else {
                    if (!resolved) resolved = new Set()
                    const prevGameId = resolvedGameIds?.[prevIdx]
                    if (prevGameId !== undefined) {
                        const prevSeen = ordered[prevIdx]
                        resolved.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${resolvedDates![prevIdx]}\0${prevGameId}`)
                    } else {
                        // First occurrence resolved before any duplicate appeared; recover its matched game once.
                        const prevSeen = ordered[prevIdx]
                        const prevMatch = prevSeen.gameId ? byNbaId.get(prevSeen.gameId) : ensureByDateTeam()?.get(`${prevSeen.gameDate ?? snapDate}\0${prevSeen.team ?? ''}`)?.[0]
                        if (prevMatch && (!prevSeen.gameDate || prevSeen.gameDate === prevMatch.gameDate)) {
                            resolved.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${prevMatch.gameDate}\0${prevMatch.game.id}`)
                        }
                    }
                    const resolvedKey = `${player.memberId}\0${player.playerId}\0${matched.gameDate}\0${game.id}`
                    if (resolved.has(resolvedKey)) continue
                    resolved.add(resolvedKey)
                    if (!resolvedDates) {
                        resolvedDates = new Array<string | undefined>(ordered.length)
                        resolvedGameIds = new Array<string | undefined>(ordered.length)
                    }
                    resolvedDates[i] = matched.gameDate
                    resolvedGameIds![i] = game.id
                }
                if (game.status === 'Scheduled') continue

                if (!matched.validUpdatedAt) { stale = true; continue }
                if (!matched.current && game.status === 'InProgress') delayed = true
                const providerId = game.source === 'espn' ? player.espnId : player.nbaId
                if (game.updatedAt < player.savedAt && game.status !== 'Final') continue
                let line: LiveLine | null = null
                if (providerId) {
                    if (game.home.team === player.team) {
                        if (!matched.homePlayers) matched.homePlayers = indexPlayers(game.home.players)
                        line = matched.homePlayers.get(providerId) ?? null
                    } else if (game.away.team === player.team) {
                        if (!matched.awayPlayers) matched.awayPlayers = indexPlayers(game.away.players)
                        line = matched.awayPlayers.get(providerId) ?? null
                    }
                }
                if (line && !line[14] && matched.canBeOnCourt && providerId) {
                    if (!matched.onCourtSet) matched.onCourtSet = new Set(game.onCourt)
                    if (matched.onCourtSet.has(providerId)) onCourt.add(player.playerId)
                }
                if (game.updatedAt === player.savedAt && game.status !== 'Final') continue
                if (!line) { if (player.starter) stale = true; continue }
                const sameDay = matched.gameDate === snapDate
                if (!sameDay && !player.starter) continue
                const values = liveLineStats(line)
                if (!values) { if (player.starter) stale = true; continue }
                if (sameDay) {
                    // The weekly total needs a consistent checkpoint, but this player's line stands on its own.
                    stats[player.playerId] = values
                    sources[player.playerId] = game.source
                }
                if (!player.starter) continue
                const delta = calculateFantasyPoints(values, settings) - player.savedPoints
                if (player.memberId === matchup.homeMemberId) homePoints += delta
                else if (player.memberId === matchup.awayMemberId) awayPoints += delta
                else stale = true
            }
        }
        if (stale) anyStale = true
        matchups[m] = { id: matchup.id, homeMemberId: matchup.homeMemberId, awayMemberId: matchup.awayMemberId,
            homePoints: stale ? matchup.homePoints : roundFantasyPoints(homePoints),
            awayPoints: stale ? matchup.awayPoints : roundFantasyPoints(awayPoints), stale }
    }
    return { mode, matchups, stats, sources, onCourt: [...onCourt], stale: anyStale || delayed, live: hasLiveGame }
}
