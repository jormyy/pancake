import type { BracketMatchup } from '@/lib/bracket'
import type { RosterView } from '@/lib/cache/view-types'
import { getAddLimitStatus } from '@/lib/pickup'
import { isIsoDate } from '@/lib/player-compare-periods'
import { formatLeagueDateTime, formatLeagueTime, resolveLeagueTimezone } from '@/lib/timezone'
import { tradeCutoffAt } from '@/lib/trade-cutoff'
import { claimRunAt, scheduledClaimRunAt } from '@/lib/waivers'
import type { LeagueInfo } from '@/types/app'

type Rules = Pick<LeagueInfo, 'status' | 'timezone' | 'trade_deadline' | 'weekly_add_limit' | 'waiver_mode'>
type Roster = Pick<RosterView, 'waiverPriority' | 'transactionState'> & {
    claims: Pick<RosterView['claims'][number], 'status' | 'processDate' | 'clearsAt'>[]
}
type Final = Pick<BracketMatchup, 'isFinalized' | 'winnerId'>
export type DeadlineRow = { title: string; detail?: string; count?: string; unknown?: boolean }
export type Deadlines = { claims?: DeadlineRow; adds?: DeadlineRow; trades: DeadlineRow; refreshAt?: number }

const unknownTrade = { title: 'Trade deadline unknown', unknown: true }
const unknownAdds = { title: 'Weekly adds unknown', unknown: true }
const validCount = (value: number | null) => value != null && Number.isSafeInteger(value) && value >= 0

function instant(value: string | null | undefined) {
    if (typeof value !== 'string' || !isIsoDate(value.slice(0, 10)) || !/T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN
    return Date.parse(value)
}

function label(time: number, zone: string) {
    const date = formatLeagueDateTime(time, zone, { weekday: 'short', month: 'short', day: 'numeric' })
    return `${date} at ${formatLeagueTime(time, zone)}`
}

export function hasPickups(status: Rules['status']) {
    return status === 'active' || status === 'playoffs' || status === 'offseason'
}

function claimTimes(claims: Roster['claims'], run: number, now: number, zone?: string): DeadlineRow {
    const unknown = { title: 'Claim time unknown', unknown: true }
    if (!zone || !Array.isArray(claims)) return unknown
    let earliest = Infinity
    for (const claim of claims) {
        if (claim.status !== 'pending') continue
        if (!isIsoDate(claim.processDate)) return unknown
        const saved = scheduledClaimRunAt(claim.processDate, zone).getTime()
        if (claim.clearsAt != null && !(instant(claim.clearsAt) <= saved)) return unknown
        earliest = Math.min(earliest, saved)
    }
    if (earliest === run) return { title: `Your next claim: ${label(run, zone)}` }
    return {
        title: `Next waiver run: ${label(run, zone)}`,
        detail: earliest <= now ? 'Your claim: Awaiting result' : Number.isFinite(earliest) ? `Your next claim: ${label(earliest, zone)}` : undefined,
    }
}

function claimsRow(roster: Roster, rules: Rules, run: number, now: number, zone?: string): DeadlineRow {
    const timing = claimTimes(roster.claims, run, now, zone)
    const state = roster.transactionState
    const rank = roster.waiverPriority
    let priority: string | undefined
    if (state.waiverMode === 'faab' && rules.waiver_mode === 'faab' && validCount(state.faabBalance)) {
        priority = `$${state.faabBalance} available. Top bid wins. Priority breaks ties.`
    } else if (state.waiverMode === 'rolling' && rules.waiver_mode === 'rolling' && rank && validCount(rank)) {
        priority = `Priority #${rank}. Winners go to the back.`
    }
    return { ...timing, detail: [timing.detail, priority ?? 'Waiver priority or budget unknown'].filter(Boolean).join('\n'), unknown: timing.unknown || !priority }
}

function addsRow(state: Roster['transactionState'], rules: Rules, reset: number, now: number, zone?: string): DeadlineRow {
    if (state.weeklyAddLimit !== rules.weekly_add_limit) return unknownAdds
    if (state.weeklyAddLimit === null) return { title: 'No weekly add limit' }
    const status = getAddLimitStatus(state, now)
    if (!status || status.weekEnded || !validCount(status.limit) || !validCount(status.used)) return unknownAdds
    const left = Math.max(0, status.limit - status.used)
    const row = { title: 'Adds left this week', count: `${left} of ${status.limit}` }
    if (!zone || !Number.isFinite(reset)) return { ...row, detail: 'Reset time unknown', unknown: true }
    return { ...row, detail: left === 0 ? `No new claims until ${label(reset, zone)}.` : `Resets ${label(reset, zone)}` }
}

function tradeRow(rules: Rules, startup: boolean, cutoff: number, now: number, final: Final | null | undefined, zone?: string): DeadlineRow {
    if (rules.status === 'archived') return { title: 'Archived league. Read-only.' }
    if (rules.status === 'setup' || startup) return { title: 'Trades open after the startup draft' }
    if (rules.status === 'drafting') return { title: 'No trade cutoff during this draft' }
    if (rules.status === 'offseason') return { title: 'No offseason trade cutoff' }
    if (rules.trade_deadline === null) return { title: 'No trade deadline' }
    if (!Number.isFinite(cutoff)) return unknownTrade
    if (rules.status === 'playoffs') {
        if (final === undefined) return { ...unknownTrade, detail: 'Could not verify the champion.' }
        if (final?.isFinalized === true && final.winnerId) {
            return { title: 'The trade deadline no longer applies', detail: 'Champion confirmed. Check Offers for other limits.' }
        }
    }
    if (cutoff <= now) return { title: 'Trades locked', detail: 'The deadline lifts when the champion is official.' }
    if (!zone) return unknownTrade
    return { title: `Trades lock ${label(cutoff, zone)}`, detail: 'New offers and final acceptance lock then.' }
}

export function deadlineSummary(rules: Rules, startup: boolean, roster: Roster | null, final: Final | null | undefined, now: number): Deadlines {
    const zone = rules.timezone && resolveLeagueTimezone(rules.timezone) === rules.timezone ? rules.timezone : undefined
    const cutoff = rules.trade_deadline && isIsoDate(rules.trade_deadline) ? tradeCutoffAt(rules.trade_deadline) : NaN
    const trades = tradeRow(rules, startup, cutoff, now, final, zone)
    if (!hasPickups(rules.status)) return { trades }
    const run = zone ? claimRunAt(null, new Date(now), zone).getTime() : NaN
    const reset = instant(roster?.transactionState.addLimitResetsAt)
    const boundary = Math.min(...[run, reset, cutoff].filter(time => time > now))
    return {
        claims: roster ? claimsRow(roster, rules, run, now, zone) : { title: 'Claim time unknown', unknown: true },
        adds: roster ? addsRow(roster.transactionState, rules, reset, now, zone) : unknownAdds,
        trades,
        refreshAt: Number.isFinite(boundary) ? boundary : undefined,
    }
}
