import { gameAvailable, isPausedClockStatusText, overlayLiveScores, readLiveSnapshot, type LiveSnapshot, type SavedLiveMatchup, type ScoringSettings } from '@pancake/core'
import type { HomeView } from '@/lib/cache/view-types'
import type { NBAGameRow, LiveStatLine } from '@/lib/games'
import { gameClockLabel } from '@/lib/game-clock'

type LiveHome = HomeView & { todaysGames: NBAGameRow[]; liveStats: Record<string, LiveStatLine>; liveBasis?: SavedLiveMatchup[] }

export function liveScoreView(saved: LiveHome, snapshot: LiveSnapshot | readonly (LiveSnapshot | null)[] | null, settings: ScoringSettings, now: number) {
    const sources = Array.isArray(snapshot) ? snapshot.map(source => readLiveSnapshot(source, source?.date ?? saved.selectedDate, now)).filter((source): source is LiveSnapshot => source !== null)
        : [readLiveSnapshot(snapshot, saved.selectedDate, now)].filter((source): source is LiveSnapshot => source !== null)
    const recent = (at: number | null | undefined): at is number => at != null && at <= now + 5000 && now - at <= 120000
    const current: LiveSnapshot | null = sources.length ? { version: 1, date: saved.selectedDate,
        mode: sources.some(source => source.mode === 'database') ? 'database' : 'public',
        capturedAt: Math.min(...sources.map(source => source.capturedAt)),
        games: sources.flatMap(source => source.games
            // The poller retains missing games; an expired, unavailable box must not replace saved points.
            .filter(game => game.status !== 'InProgress' || !source.unavailable?.includes(game.id) || recent(game.observedAt ?? source.capturedAt))
            .map(game => ({ ...game, gameDate: source.date, observedAt: game.observedAt ?? source.capturedAt }))),
    } : null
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
    const onCourt = new Set(overlay.onCourt)
    for (const [id, value] of Object.entries(overlay.stats)) liveStats[id] = {
        source: overlay.sources[id], onCourt: onCourt.has(id),
        points: value.points, rebounds: value.rebounds, assists: value.assists, steals: value.steals, blocks: value.blocks,
        turnovers: value.turnovers, threeMade: value.threePointersMade, fgMade: value.fieldGoalsMade, fgAttempted: value.fieldGoalsAttempted,
        ftMade: value.freeThrowsMade, ftAttempted: value.freeThrowsAttempted, fouls: value.fouls,
        doubleDouble: value.doubleDouble, tripleDouble: value.tripleDouble, minutesPlayed: value.minutesPlayed, didNotPlay: value.didNotPlay,
    }
    const freshById = new Map<string, LiveSnapshot['games'][number]>()
    for (const row of current?.games ?? []) if (row.nbaId && row.gameDate === saved.selectedDate) freshById.set(row.nbaId, row)
    const verifiedClocks = new Set<string>()
    let incomplete = sources.some(source => source.unavailable?.length) || Array.isArray(snapshot) && sources.length < snapshot.length
    const todaysGames = (saved.todaysGames ?? []).map(game => {
        if (game.status === 'Final' || !gameAvailable(game)) return game
        const candidate = current?.mode === 'public' ? freshById.get(game.nba_game_id ?? '') ?? current.games.find(row => row.nbaId == null
            && row.gameDate === (game.game_date ?? saved.selectedDate) && row.home.team === game.home_team && row.away.team === game.away_team) : undefined
        const fresh = candidate && candidate.status !== 'Scheduled' && candidate.home.team === game.home_team && candidate.away.team === game.away_team
            ? candidate : undefined
        const feed = game.liveFeed
        if (feed?.source && game.status === 'InProgress') {
            const useCourt = recent(feed.statsAt) && (!fresh || fresh.updatedAt < feed.statsAt) && !fresh?.completionPending && fresh?.status !== 'Final'
                && !isPausedClockStatusText(game.game_status_text)
            for (const id of feed.players) {
                if (!liveStats[id] || overlay.stats[id]) continue
                liveStats[id] = { ...liveStats[id], source: feed.source }
                if (useCourt && feed.onCourt.includes(id)) onCourt.add(id)
            }
        }
        const observedAt = fresh?.observedAt
        const clockFresh = recent(observedAt)
        const storedAt = feed?.clockAt
        if (game.status === 'InProgress' && recent(storedAt) && fresh?.status !== 'Final' && !fresh?.completionPending
            && (!fresh || !clockFresh || Math.min(observedAt, fresh.updatedAt) < storedAt || !fresh.clock && !fresh.statusText && !fresh.period)) {
            verifiedClocks.add(game.id)
            return { ...game, liveVerified: true }
        }
        if (!fresh) {
            if (current?.mode === 'public' && game.status === 'InProgress' && game.game_date === saved.selectedDate) incomplete = true
            return game
        }
        if (clockFresh || fresh.status === 'Final') verifiedClocks.add(game.id)
        const statusText = fresh.completionPending ? 'Final pending' : gameClockLabel({ status: fresh.status, statusText: fresh.statusText, clock: fresh.clock, period: fresh.period })
        return { ...game, liveVerified: Boolean(clockFresh && !fresh.completionPending), home_score: fresh.home.score, away_score: fresh.away.score, status: fresh.status,
            game_status_text: statusText ?? (fresh.status === 'InProgress' ? null : game.game_status_text) }
    })
    for (const id of onCourt) {
        if (liveStats[id] && !liveStats[id].onCourt) liveStats[id] = { ...liveStats[id], onCourt: true }
    }
    return { matchup, todaysGames, liveStats, onCourt: [...onCourt], delayed: overlay.stale || incomplete, clockMode: current?.mode ?? null, verifiedClocks,
        leagueMatchups: (saved.leagueMatchups ?? []).map(matchup => {
            const score = points.get(matchup.id)
            return score ? { ...matchup, homePoints: score.homePoints, awayPoints: score.awayPoints } : matchup
        }),
    }
}
