import { gameAvailable } from '@pancake/core'
import type { LiveStatLine, NBAGameRow } from '@/lib/games'
import { onSessionCachesCleared, sessionOwner } from '@/lib/session-cache-registry'

type HomeSurface = 'draft' | 'matchup' | 'loading' | 'error' | 'empty'

export function resolveHomeSurface(input: {
    leagueStatus: string | null | undefined
    hasMatchup: boolean
    emptyConfirmed: boolean
    loading: boolean
    error: string | null | undefined
}): HomeSurface {
    if (input.hasMatchup) return 'matchup'
    if (input.leagueStatus === 'drafting') return 'draft'
    if (input.emptyConfirmed) return 'empty'
    if (input.loading) return 'loading'
    if (input.error) return 'error'
    return 'loading'
}

export function getGameDisplayState(
    games: readonly { home_team: string; away_team: string; status: string; game_status_text?: string | null; liveVerified?: boolean }[],
    freshness: 'fresh' | 'refreshing' | 'failed' | 'offline',
) {
    return {
        ready: freshness !== 'refreshing' || games.length > 0,
        liveTeams: new Set(freshness === 'offline' ? [] : games
            .filter(game => game.status === 'InProgress' && gameAvailable(game)
                && !/delay|awaiting|pending/i.test(game.game_status_text ?? '') && (game.liveVerified ?? freshness !== 'failed'))
            .flatMap(game => [game.home_team, game.away_team])),
    }
}

type GameDisplay = {
    todaysGames: NBAGameRow[]
    liveStats: Map<string, LiveStatLine>
    startedTeams: Set<string>
    teamMatchups: Map<string, { opponent: string; isHome: boolean }>
}
type SavedGameDisplay = { date: string; players: string; savedAt: number; display: GameDisplay }
const gameDisplays = new Map<string, SavedGameDisplay>()
onSessionCachesCleared(() => gameDisplays.clear())

export function readHomeGameDisplay(scope: string, date: string, players: string): GameDisplay | null {
    const saved = gameDisplays.get(scope)
    const age = saved ? Date.now() - saved.savedAt : Infinity
    if (!saved || !Number.isFinite(age) || age < 0 || age > 60_000) {
        gameDisplays.delete(scope)
        return null
    }
    return saved.date === date && saved.players === players ? saved.display : null
}

export function saveHomeGameDisplay(scope: string, date: string, players: string, display: GameDisplay) {
    if (sessionOwner() === null || !display.todaysGames.length) return
    for (const [key, saved] of gameDisplays) {
        if (Date.now() - saved.savedAt > 60_000) gameDisplays.delete(key)
    }
    gameDisplays.set(scope, { date, players, savedAt: Date.now(), display })
}
