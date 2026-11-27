import { DEFAULT_LEAGUE_TIMEZONE, resolveLeagueTimezone } from '@/lib/timezone'
import type { TradeVetoMode } from '@/types/app'
import type { LeagueSettingsUpdate, WaiverMode } from '@/lib/league'
import type { LeagueStatus } from '@/types/database'
import type { RookieTimerSelection } from '@/lib/draft-options'

export type CommissionerSettingsDraft = {
    timezone?: string
    teamLimit?: string
    taxiMaxSeasons?: string
    allowInactiveTrades?: boolean
    playoffEntrants: string
    playoffRoundCount: string
    skippedWeeks?: number[]
    scoring: Record<string, string>
    slots: Record<string, number>
    rosterSize: string
    irSlots: string
    taxiSlots: string
    auctionBudget: string
    playoffWeek: string
    playoffRoundWeeks: string[]
    weeklyAddLimit: string
    rookiePickTimer?: RookieTimerSelection
    waiverMode: WaiverMode
    faabBudget: string
    tradeVetoMode: TradeVetoMode
    tradeVetoWindowHours: string
    tradeVetoThresholdPercent: string
    tradeDeadline: string
}

export const EMPTY_COMMISSIONER_SETTINGS_DRAFT: CommissionerSettingsDraft = {
    timezone: DEFAULT_LEAGUE_TIMEZONE,
    scoring: {},
    slots: {},
    rosterSize: '',
    irSlots: '',
    taxiSlots: '',
    auctionBudget: '',
    playoffWeek: '',
    playoffEntrants: '',
    playoffRoundCount: '',
    playoffRoundWeeks: [],
    weeklyAddLimit: '',
    waiverMode: 'faab',
    faabBudget: '',
    tradeVetoMode: 'member_vote',
    tradeVetoWindowHours: '',
    tradeVetoThresholdPercent: '',
    tradeDeadline: '',
}

const DRAFT_SCALAR_FIELDS = [
    'timezone',
    'teamLimit', 'taxiMaxSeasons', 'allowInactiveTrades', 'playoffEntrants', 'playoffRoundCount',
    'rosterSize',
    'irSlots',
    'taxiSlots',
    'auctionBudget',
    'playoffWeek',
    'weeklyAddLimit',
    'rookiePickTimer',
    'waiverMode',
    'faabBudget',
    'tradeVetoMode',
    'tradeVetoWindowHours',
    'tradeVetoThresholdPercent',
    'tradeDeadline',
] as const

function sameRecord<Value>(left: Record<string, Value>, right: Record<string, Value>): boolean {
    const leftKeys = Object.keys(left)
    return leftKeys.length === Object.keys(right).length &&
        leftKeys.every((key) => Object.hasOwn(right, key) && left[key] === right[key])
}

function sameCommissionerSettingsDraft(
    left: CommissionerSettingsDraft,
    right: CommissionerSettingsDraft,
): boolean {
    return JSON.stringify(left.skippedWeeks ?? []) === JSON.stringify(right.skippedWeeks ?? []) && DRAFT_SCALAR_FIELDS.every((field) => left[field] === right[field]) &&
        left.playoffRoundWeeks.length === right.playoffRoundWeeks.length &&
        left.playoffRoundWeeks.every((value, index) => value === right.playoffRoundWeeks[index]) &&
        sameRecord(left.scoring, right.scoring) && sameRecord(left.slots, right.slots)
}

export function waiverModeFromValue(value: string | null | undefined): WaiverMode {
    return value === 'rolling' ? 'rolling' : 'faab'
}

export function tradeVetoModeFromValue(value: string | null | undefined): TradeVetoMode {
    if (value === 'disabled' || value === 'commissioner') return value
    return 'member_vote'
}

/** The stored deadline is a date in the current season; commissioners edit its month and day. */
export function tradeDeadlineDraftValue(value: string | null | undefined): string {
    const match = /^\d{4}-(\d{2})-(\d{2})/.exec(value ?? '')
    return match ? `${match[1]}/${match[2]}` : ''
}

/** Parses "M/D" or "MM/DD" into the "MM-DD" payload; null when the date cannot exist. */
function parseTradeDeadline(value: string): string | null {
    const match = /^(\d{1,2})\/(\d{1,2})$/.exec(value.trim())
    if (!match) return null
    const month = Number(match[1])
    const day = Number(match[2])
    // 2000 is a leap year, so Feb 29 is accepted; off-years fall back to Feb 28.
    const date = new Date(Date.UTC(2000, month - 1, day))
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
    return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

type CommissionerHydrationInput = {
    incomingLeagueId: string
    hydratedLeagueId: string | null
    draft: CommissionerSettingsDraft
    baseline: CommissionerSettingsDraft
    remote: CommissionerSettingsDraft
    force: boolean
}

export function commissionerHydrationDecision(input: CommissionerHydrationInput): 'hydrate' | 'preserve' | 'conflict' {
    if (input.force || input.hydratedLeagueId !== input.incomingLeagueId) return 'hydrate'
    const dirty = !sameCommissionerSettingsDraft(input.draft, input.baseline)
    const remoteChanged = !sameCommissionerSettingsDraft(input.remote, input.baseline)
    if (!remoteChanged) return dirty ? 'preserve' : 'hydrate'
    return dirty ? 'conflict' : 'hydrate'
}

type SettingsChange = {
    updates: LeagueSettingsUpdate
    slotsChanged: boolean
    slotUpdates: { slot_type: string; slot_count: number }[] | null
}

function parseStrictInteger(value: string): number | null {
    const normalized = value.trim()
    if (!/^-?\d+$/.test(normalized)) return null
    const parsed = Number(normalized)
    return Number.isSafeInteger(parsed) ? parsed : null
}

function parseStrictDecimal(value: string): number | null {
    const normalized = value.trim()
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null
    const parsed = Number(normalized)
    return Number.isFinite(parsed) ? parsed : null
}

export function buildCommissionerSettingsChange(
    draft: CommissionerSettingsDraft,
    baseline: CommissionerSettingsDraft,
    status: LeagueStatus,
    scoringKeys: string[],
    slotTypes: readonly string[],
): SettingsChange | { error: string } {
    const integerFields = [
        ['rosterSize', 1, Infinity, 'Roster size must be at least 1.'],
        ['irSlots', 0, Infinity, 'IR slots must be 0 or more.'],
        ['taxiSlots', 0, Infinity, 'Taxi squad slots must be 0 or more.'],
        ['auctionBudget', 1, Infinity, 'Auction budget must be at least 1.'],
        ['playoffWeek', 1, Infinity, 'Playoff start week must be a positive whole number.'],
        ['weeklyAddLimit', 0, Infinity, 'Weekly add limit must be 0 or more.'],
        ['faabBudget', 0, Infinity, 'FAAB starting budget must be 0 or more.'],
        ['tradeVetoWindowHours', draft.tradeVetoMode === 'disabled' ? 0 : 1, 168,
            `Veto window must be between ${draft.tradeVetoMode === 'disabled' ? 0 : 1} and 168 hours.`],
        ['tradeVetoThresholdPercent', 1, 100, 'Member veto threshold must be between 1% and 100%.'],
    ] as const
    type IntegerField = (typeof integerFields)[number][0]
    const parsed = new Map<IntegerField, number>()
    for (const [field, min, max, message] of integerFields) {
        const value = parseStrictInteger(draft[field])
        if (value == null || value < min || value > max) return { error: message }
        parsed.set(field, value)
    }
    const integerValue = (field: IntegerField) => {
        const value = parsed.get(field)
        if (value == null) throw new Error(`Missing validated commissioner setting: ${field}`)
        return value
    }

    const slotsChanged = slotTypes.some((type) => (draft.slots[type] ?? 0) !== (baseline.slots[type] ?? 0))
    if (slotsChanged && status !== 'setup') {
        return { error: 'Lineup slots can only be changed during league setup.' }
    }

    const updates: LeagueSettingsUpdate = {}
    const timezone = (draft.timezone ?? DEFAULT_LEAGUE_TIMEZONE).trim()
    if (resolveLeagueTimezone(timezone) !== timezone) return { error: 'Choose a valid IANA timezone, such as America/Los_Angeles.' }
    if (timezone !== (baseline.timezone ?? DEFAULT_LEAGUE_TIMEZONE)) updates.timezone = timezone
    if (draft.teamLimit !== baseline.teamLimit) {
        const count = parseStrictInteger(draft.teamLimit ?? '')
        if (count == null || count < 2) return { error: 'Team limit must be at least 2.' }
        updates.team_limit = count
    }
    if (draft.taxiMaxSeasons !== baseline.taxiMaxSeasons) {
        const cap = parseStrictInteger(draft.taxiMaxSeasons ?? '')
        if (cap == null || cap < 1 || cap > 2) return { error: 'Taxi tenure must be 1 or 2 seasons.' }
        updates.taxi_max_seasons = cap
    }
    if (draft.allowInactiveTrades !== baseline.allowInactiveTrades) updates.allow_inactive_trades = draft.allowInactiveTrades
    if (JSON.stringify(draft.skippedWeeks ?? []) !== JSON.stringify(baseline.skippedWeeks ?? [])) updates.skipped_weeks = draft.skippedWeeks ?? []
    if (status !== 'setup' && updates.team_limit != null) {
        return { error: 'Team count can only change during league setup.' }
    }
    if (scoringKeys.some((key) => draft.scoring[key] !== baseline.scoring[key])) {
        const scoringEntries: [string, number][] = []
        for (const key of scoringKeys) {
            const value = parseStrictDecimal(draft.scoring[key] ?? '')
            if (value == null) return { error: `Scoring value for ${key} must be a valid number.` }
            scoringEntries.push([key, value])
        }
        updates.scoring_settings = Object.fromEntries(scoringEntries)
    }
    if (draft.rosterSize !== baseline.rosterSize) updates.roster_size = integerValue('rosterSize')
    if (draft.irSlots !== baseline.irSlots) updates.ir_slots = integerValue('irSlots')
    if (draft.taxiSlots !== baseline.taxiSlots) updates.taxi_slots = integerValue('taxiSlots')
    if (draft.auctionBudget !== baseline.auctionBudget) updates.auction_budget = integerValue('auctionBudget')
    const playoffsChanged = draft.playoffWeek !== baseline.playoffWeek ||
        draft.playoffRoundWeeks.length !== baseline.playoffRoundWeeks.length ||
        draft.playoffRoundWeeks.some((value, index) => value !== baseline.playoffRoundWeeks[index])
    const flexibleChanged = draft.playoffEntrants !== baseline.playoffEntrants || draft.playoffRoundCount !== baseline.playoffRoundCount || playoffsChanged
    if (flexibleChanged) {
        const entrants = parseStrictInteger(draft.playoffEntrants)
        const count = parseStrictInteger(draft.playoffRoundCount ?? '')
        const lengths = draft.playoffRoundWeeks.map(parseStrictInteger)
        if (entrants == null || entrants < 2) return { error: 'Playoffs require at least 2 entrants.' }
        if (count !== Math.ceil(Math.log2(entrants)) || lengths.length !== count) return { error: `Playoffs with ${entrants} entrants need ${Math.ceil(Math.log2(entrants))} rounds.` }
        if (lengths.some((length) => length == null || length < 1)) return { error: 'Enter positive whole weeks for each playoff round.' }
        updates.playoff_entrants = entrants
        updates.playoff_round_lengths = lengths.filter((length): length is number => length != null)
        if (draft.playoffWeek !== baseline.playoffWeek) updates.playoff_start_week = integerValue('playoffWeek')
    }
    if (draft.weeklyAddLimit !== baseline.weeklyAddLimit) {
        const weeklyAddLimit = integerValue('weeklyAddLimit')
        updates.weekly_add_unlimited = weeklyAddLimit === 0
        if (weeklyAddLimit > 0) updates.weekly_add_limit = weeklyAddLimit
    }
    if (draft.rookiePickTimer !== undefined && draft.rookiePickTimer !== baseline.rookiePickTimer) {
        if (draft.rookiePickTimer === null) updates.rookie_pick_timer_unlimited = true
        else if (!Number.isInteger(draft.rookiePickTimer) || draft.rookiePickTimer < 60 || draft.rookiePickTimer > 1209600) {
            return { error: 'Rookie pick timer must be between 1 minute and 14 days.' }
        } else updates.rookie_pick_timer_seconds = draft.rookiePickTimer
    }
    if (draft.waiverMode !== baseline.waiverMode) updates.waiver_mode = draft.waiverMode
    if (draft.faabBudget !== baseline.faabBudget) updates.faab_starting_budget = integerValue('faabBudget')
    if (draft.tradeVetoMode !== baseline.tradeVetoMode) updates.trade_veto_mode = draft.tradeVetoMode
    if (draft.tradeVetoWindowHours !== baseline.tradeVetoWindowHours) {
        updates.trade_veto_window_hours = integerValue('tradeVetoWindowHours')
    }
    if (draft.tradeVetoThresholdPercent !== baseline.tradeVetoThresholdPercent) {
        updates.trade_veto_threshold_percent = integerValue('tradeVetoThresholdPercent')
    }
    if (draft.tradeDeadline.trim() !== baseline.tradeDeadline.trim()) {
        if (draft.tradeDeadline.trim() === '') {
            updates.trade_deadline = null
        } else {
            const tradeDeadline = parseTradeDeadline(draft.tradeDeadline)
            if (tradeDeadline == null) return { error: 'Trade deadline must be a month and day, like 2/11.' }
            updates.trade_deadline = tradeDeadline
        }
    }
    return {
        updates,
        slotsChanged,
        slotUpdates: slotsChanged
            ? slotTypes.map((type) => ({ slot_type: type, slot_count: draft.slots[type] ?? 0 }))
            : null,
    }
}

export { playoffFit } from '@/core/src/season/schedule'
