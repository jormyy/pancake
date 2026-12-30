import { gameAvailable, hasPeriodLabel, periodBreakPeriod } from '@pancake/core'

export type MatchupGame = { opponent: string; isHome: boolean; gameTime?: string | null; status?: string; statusText?: string | null; timezone?: string; statusLabel?: string | null; hasLiveBox?: boolean; clockUnavailable?: boolean; lastKnownPeriod?: string | null }

export function sameMatchupGame(a: MatchupGame | undefined, b: MatchupGame | undefined): boolean {
    return a === b || Boolean(a && b && a.opponent === b.opponent && a.isHome === b.isHome && a.gameTime === b.gameTime
        && a.hasLiveBox === b.hasLiveBox && a.status === b.status && a.statusText === b.statusText && a.timezone === b.timezone && a.statusLabel === b.statusLabel
        && Boolean(a.clockUnavailable) === Boolean(b.clockUnavailable) && (a.lastKnownPeriod ?? null) === (b.lastKnownPeriod ?? null))
}

const ISO_CLOCK = /PT(?:(\d+)M)?(\d+(?:\.\d+)?)S/i
const CLOCK_TEXT = /(?:^|\s)(\d{1,2}):(\d{2}(?:\.\d+)?)(?=\s|$)/
const COLON_SECONDS_TEXT = /(?:^|\s):(\d{1,2}(?:\.\d+)?)(?=\s|$)/
const DECIMAL_SECONDS_TEXT = /(?:^|\s)(\d{1,2}\.\d+)(?=\s|$)/
const NON_CLOCK_SUBMINUTE = /\b(?:delay(?:ed)?|min(?:ute)?s?)\b/i
const QUARTER_CODE = /\bQ([1-4])\b/i
const QUARTER_WORD = /\b([1-4])(?:st|nd|rd|th)\s+(?:qtr|quarter)\b/i
const OVERTIME_CODE = /\b(\d+)?OT(\d+)?\b/i
const OVERTIME_WORD = /\b(\d+)(?:st|nd|rd|th)\s+overtime\b/i

export function feedClockText(text: string | null | undefined): string | null {
    const value = text?.trim() ?? ''
    if (!value || /(?:am|pm)\b/i.test(value)) return null
    const iso = ISO_CLOCK.exec(value)
    const match = iso ? null : CLOCK_TEXT.exec(value)
    const allowSubMinute = !iso && !match && hasPeriodLabel(value) && !NON_CLOCK_SUBMINUTE.test(value) && gameAvailable({ status: 'InProgress', game_status_text: value })
    const subMinute = allowSubMinute ? COLON_SECONDS_TEXT.exec(value) ?? DECIMAL_SECONDS_TEXT.exec(value) : null
    const minutes = match ? Number(match[1]) : iso ? Number(iso[1] ?? 0) : subMinute ? 0 : null
    const seconds = match ? Number(match[2]) : iso ? Number(iso[2]) : subMinute ? Number(subMinute[1]) : null
    if (minutes == null || seconds == null || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null
    if (minutes < 0 || minutes > 59 || seconds < 0 || seconds >= 60) return null
    if (minutes === 0 && seconds > 0 && seconds < 1) {
        return `0:00.${Math.max(1, Math.min(9, Math.floor(seconds * 10 + 1e-9)))}`
    }
    return `${minutes}:${String(Math.floor(seconds)).padStart(2, '0')}`
}

export function gamePeriodLabel(text: string | null | undefined, period?: number | null): string | null {
    const value = text?.trim() ?? ''
    if (/^half/i.test(value)) return 'Half'
    const breakPeriod = periodBreakPeriod(value)
    if (breakPeriod !== null) return breakPeriod > 5 ? `${breakPeriod - 4}OT` : breakPeriod === 5 ? 'OT' : `Q${breakPeriod}`
    const quarter = QUARTER_CODE.exec(value) ?? QUARTER_WORD.exec(value)
    if (quarter) return `Q${quarter[1]}`
    const overtime = OVERTIME_CODE.exec(value) ?? OVERTIME_WORD.exec(value)
    if (overtime) {
        const count = Number(overtime[1] ?? overtime[2] ?? 1)
        return count > 1 ? `${count}OT` : 'OT'
    }
    if (period != null && Number.isInteger(period) && period > 0) return period > 5 ? `${period - 4}OT` : period === 5 ? 'OT' : `Q${period}`
    return null
}

export function gameClockLabel(input: { status?: string | null; statusText?: string | null; clock?: string | null; period?: number | null }): string | null {
    const text = input.statusText?.trim() ?? ''
    if (input.status === 'Final') return 'Final'
    if (input.status === 'InProgress' && /^(?:Awaiting final stats|Final pending)$/i.test(text)) return 'Final pending'
    if (/\bdelay(?:ed)?\b/i.test(text)) return 'Delayed'
    if (input.status && ['Scheduled', 'InProgress'].includes(input.status) && !gameAvailable({ status: input.status, game_status_text: text })) {
        if (/suspend/i.test(text)) return 'Suspended'
        if (/cancel/i.test(text)) return 'Canceled'
        return 'Postponed'
    }
    if (input.status === 'Scheduled') return null
    if (input.status !== 'InProgress') return null
    if (/^half/i.test(text)) return 'Half'
    const period = gamePeriodLabel(null, input.period) ?? gamePeriodLabel(text)
    const clock = feedClockText(input.clock) ?? feedClockText(text)
    if (period && clock) return `${period} ${clock}`
    return period ?? clock
}
