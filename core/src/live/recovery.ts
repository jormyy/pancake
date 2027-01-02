import { gamePhase, type PhaseGame } from './phase'

type RecoveryGame = PhaseGame & { game_time?: string | null }

/** A game still "Scheduled" this long after tip-off was postponed or lost its status. */
export const PAST_TIP_LIMIT_MS = 6 * 60 * 60_000

/** Past tip-off, and recent enough to be under way while its status catches up. */
export function recentlyTipped(gameTime: string | null | undefined, now: number): boolean {
    const tip = Date.parse(gameTime ?? '')
    return tip <= now && now - tip < PAST_TIP_LIMIT_MS
}

export function nextLiveRecovery(games: readonly RecoveryGame[], now: number, publicLive: boolean): number | null {
    const interval = publicLive ? 600000 : 20000
    const scheduled = games.filter(game => gamePhase(game) === 'upcoming')
    if (games.some(game => ['live', 'finalPending'].includes(gamePhase(game))) || scheduled.some(game => recentlyTipped(game.game_time, now))) return interval
    const times = scheduled.map(game => Date.parse(game.game_time ?? '')).filter(time => Number.isFinite(time) && time > now)
    if (times.length) return Math.min(Math.min(...times) - now, 2_147_483_647)
    return scheduled.some(game => !Number.isFinite(Date.parse(game.game_time ?? ''))) ? interval : null
}
