export type DraftTimerOption = number
export type RookieRoundOption = 2 | 3
export const DRAFT_TIMER_MIN_SECONDS = 5
export const DRAFT_TIMER_MAX_SECONDS = 3600
export const ROOKIE_TIMER_MIN_SECONDS = 60
export const ROOKIE_TIMER_MAX_SECONDS = 604800
export const OFFICIAL_ROOKIE_TIMER_MAX_SECONDS = 1209600
const OFFICIAL_LEAGUE_ID = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'
export type RookieTimerSelection = number | null

export function isOfficialRookieTimerLeague(leagueId: string | undefined | null): boolean {
    return leagueId === OFFICIAL_LEAGUE_ID
}

export function officialRookieTimerSeconds(league: {
    id: string
    rookie_pick_timer_seconds?: number | null
    rookie_pick_timer_unlimited?: boolean
} | null | undefined): RookieTimerSelection | undefined {
    if (!league || !isOfficialRookieTimerLeague(league.id)) return undefined
    if (league.rookie_pick_timer_unlimited) return null
    return league.rookie_pick_timer_seconds ?? OFFICIAL_ROOKIE_TIMER_MAX_SECONDS
}

export function normalizeDraftTimerSeconds(value: number): DraftTimerOption {
    if (!Number.isInteger(value) || value < DRAFT_TIMER_MIN_SECONDS || value > ROOKIE_TIMER_MAX_SECONDS) {
        throw new Error('Draft timer must be a whole number of seconds within the allowed range.')
    }
    return value
}

export function validateRookieTimerSeconds(value: number, maximum = ROOKIE_TIMER_MAX_SECONDS): number {
    if (!Number.isInteger(value) || value < ROOKIE_TIMER_MIN_SECONDS || value > maximum) {
        throw new Error(maximum === OFFICIAL_ROOKIE_TIMER_MAX_SECONDS
            ? 'Pick timer must be between 1 minute and 2 weeks (60–1209600 seconds).'
            : 'Rookie pick timer must be between 1 minute and 7 days (60–604800 seconds).')
    }
    return value
}

export function formatDraftDuration(seconds: number | null): string {
    if (seconds === null) return 'Unlimited'
    if (seconds >= 1209600 && seconds % 604800 === 0) return `${seconds / 604800} weeks`
    if (seconds % 86400 === 0) return `${seconds / 86400}d`
    if (seconds % 3600 === 0) return `${seconds / 3600}h`
    if (seconds % 60 === 0) return `${seconds / 60}m`
    return `${seconds}s`
}
