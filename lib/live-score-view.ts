import { gameAvailable, overlayLiveScores, readLiveSnapshot, type LiveSnapshot, type SavedLiveMatchup, type ScoringSettings } from '@pancake/core'
import type { HomeView } from '@/lib/cache/view-types'
import type { NBAGameRow, LiveStatLine } from '@/lib/games'
import { gameClockLabel } from '@/lib/game-clock'

type LiveHome = HomeView & { todaysGames: NBAGameRow[]; liveStats: Record<string, LiveStatLine>; liveBasis?: SavedLiveMatchup[] }

export function liveScoreView(saved: LiveHome, snapshot: LiveSnapshot | readonly (LiveSnapshot | null)[] | null, settings: ScoringSettings, now: number) {
    const sources = Array.isArray(snapshot) ? snapshot.map(source => readLiveSnapshot(source, source?.date ?? saved.selectedDate, now)).filter((source): source is LiveSnapshot => source !== null)
        : [readLiveSnapshot(snapshot, saved.selectedDate, now)].filter((source): source is LiveSnapshot => source !== null)
    const current: LiveSnapshot | null = sources.length ? { version: 1, date: saved.selectedDate,
        mode: sources.some(source => source.mode === 'database') ? 'database' : 'public',
        capturedAt: Math.min(...sources.map(source => source.capturedAt)), games: sources.flatMap(source => source.games.map(game => ({ ...game, gameDate: source.date, observedAt: game.observedAt ?? source.capturedAt }))) } : null
    const games = [...(saved.liveGames ?? []), ...(saved.todaysGames ?? [])]
    const byNbaId = new Map<string, (typeof games)[number]>()
    const unavailable = new Set<string>()
    for (const game of games) {
        if (!game.nba_game_id) continue
        if (!byNbaId.has(game.nba_game_id)) byNbaId.set(game.nba_game_id, game)
        if (!gameAvailable(game)) unavailable.add(game.nba_game_id)
    }
    const basis = (saved.liveBasis ?? []).map(matchup => ({ ...matchup, players: matchup.players.filter(player =>
        !unavailable.has(player.gameId ?? '')).map(player => {
        const game = player.gameId ? byNbaId.get(player.gameId) : undefined
        return { ...player, scheduledAt: game?.status === 'Scheduled' && game.game_time ? Date.parse(game.game_time) : undefined }
    }) }))
    const overlay = overlayLiveScores(basis, current, settings, now)
    const points = new Map(overlay.matchups.map(matchup => [matchup.id, matchup]))
    const displayed = saved.matchup ? points.get(saved.matchup.id) : null
    const matchup = saved.matchup && displayed ? { ...saved.matchup,
        myPoints: saved.matchup.myMemberId === displayed.homeMemberId ? displayed.homePoints : displayed.awayPoints,
        opponentPoints: saved.matchup.opponentMemberId === displayed.homeMemberId ? displayed.homePoints : displayed.awayPoints,
    } : saved.matchup
    const liveStats = { ...saved.liveStats }
    for (const [id, value] of Object.entries(overlay.stats)) liveStats[id] = {
        points: value.points, rebounds: value.rebounds, assists: value.assists, steals: value.steals, blocks: value.blocks,
        turnovers: value.turnovers, threeMade: value.threePointersMade, fgMade: value.fieldGoalsMade, fgAttempted: value.fieldGoalsAttempted,
        ftMade: value.freeThrowsMade, ftAttempted: value.freeThrowsAttempted, fouls: value.fouls,
        doubleDouble: value.doubleDouble, tripleDouble: value.tripleDouble, minutesPlayed: value.minutesPlayed, didNotPlay: value.didNotPlay,
    }
    const freshById = new Map<string, LiveSnapshot['games'][number]>()
    for (const row of current?.games ?? []) if (row.nbaId) freshById.set(row.nbaId, row)
    const verifiedClocks = new Set<string>()
    const todaysGames = (saved.todaysGames ?? []).map(game => {
        const fresh = current?.mode === 'public' ? freshById.get(game.nba_game_id ?? '') ?? current.games.find(row => row.nbaId == null
            && row.gameDate === (game.game_date ?? saved.selectedDate) && row.home.team === game.home_team && row.away.team === game.away_team) : undefined
        if (!fresh || game.status === 'Final' || fresh.status === 'Scheduled') return game
        if (!Number.isFinite(fresh.updatedAt) || fresh.updatedAt > now + 5000) return game
        const observedAt = fresh.observedAt ?? current!.capturedAt
        const clockFresh = Number.isFinite(observedAt) && observedAt <= now + 5000 && now - observedAt <= 120000
        if (clockFresh || fresh.status === 'Final') verifiedClocks.add(game.id)
        const statusText = gameClockLabel({ status: fresh.status, statusText: fresh.statusText, clock: fresh.clock, period: fresh.period })
        return { ...game, home_score: fresh.home.score, away_score: fresh.away.score, status: fresh.status,
            game_status_text: statusText ?? (fresh.status === 'InProgress' ? null : game.game_status_text) }
    })
    return { matchup, todaysGames, liveStats, onCourt: overlay.onCourt, delayed: overlay.stale, clockMode: current?.mode ?? null, verifiedClocks,
        leagueMatchups: (saved.leagueMatchups ?? []).map(matchup => {
            const score = points.get(matchup.id)
            return score ? { ...matchup, homePoints: score.homePoints, awayPoints: score.awayPoints } : matchup
        }),
    }
}
