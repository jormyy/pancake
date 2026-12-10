import type { CompareBio, SeasonCoverage } from './player-compare-types'

export type ComparePeriod =
    | { kind: 'current' }
    | { kind: 'season'; seasonYear: number }
    | { kind: 'recent'; days: 7 | 15 | 30 }
    | { kind: 'rookie' }
    | { kind: 'all' }
    | { kind: 'custom'; from: string; to: string }

type PeriodState = 'ok' | 'no-records' | 'unknown-rookie' | 'invalid'

export type ResolvedPeriod = {
    period: ComparePeriod
    label: string
    start: string | null
    end: string | null
    seasonYear: number | null
    seasons: number[]
    state: PeriodState
    message: string | null
    coverageNote: string | null
    detail: string | null
    rookieRule: 'drafted' | 'experience' | null
}

export type PeriodContext = {
    today: string
    currentSeasonYear: number
    seasonsWithRecords: number[]
    coverage: Record<number, SeasonCoverage>
    historyStart: string | null
    historyEnd: string | null
    bio: Pick<CompareBio, 'draftStatus' | 'draftYear' | 'yearsExp'> | null
}

const MONTHS = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
] as const

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function pad(value: number): string {
    return String(value).padStart(2, '0')
}

export function isIsoDate(value: string): boolean {
    const match = ISO_DATE.exec(value)
    if (!match) return false
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) return false
    const date = new Date(Date.UTC(year, month - 1, day))
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    )
}

export function addDays(date: string, days: number): string {
    const [year, month, day] = date.split('-').map(Number)
    const value = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000)
    return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`
}

function seasonYearForDate(date: string): number {
    const [year, month] = date.split('-').map(Number)
    return month >= 10 ? year + 1 : year
}

export function seasonLabel(seasonYear: number): string {
    return `${seasonYear - 1}-${pad(seasonYear % 100)}`
}

export function seasonYearsBetween(start: string, end: string): number[] {
    const first = seasonYearForDate(start)
    const last = seasonYearForDate(end)
    const years: number[] = []
    for (let year = first; year <= last; year += 1) years.push(year)
    return years
}

export function formatShortDate(date: string, withYear = false): string {
    const [year, month, day] = date.split('-').map(Number)
    return `${MONTHS[month - 1]} ${day}${withYear ? `, ${year}` : ''}`
}

export function encodePeriod(period: ComparePeriod): string {
    switch (period.kind) {
        case 'current':
            return 'cur'
        case 'season':
            return `s${period.seasonYear}`
        case 'recent':
            return `r${period.days}`
        case 'rookie':
            return 'rook'
        case 'all':
            return 'all'
        case 'custom':
            return `c${period.from}:${period.to}`
    }
}

export function decodePeriod(value: string | null | undefined): ComparePeriod | null {
    if (!value) return null
    if (value === 'cur') return { kind: 'current' }
    if (value === 'rook') return { kind: 'rookie' }
    if (value === 'all') return { kind: 'all' }
    const season = /^s(\d{4})$/.exec(value)
    if (season) return { kind: 'season', seasonYear: Number(season[1]) }
    const recent = /^r(7|15|30)$/.exec(value)
    if (recent) return { kind: 'recent', days: Number(recent[1]) as 7 | 15 | 30 }
    const custom = /^c(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(value)
    if (custom && isIsoDate(custom[1]) && isIsoDate(custom[2]) && custom[1] <= custom[2]) {
        return { kind: 'custom', from: custom[1], to: custom[2] }
    }
    return null
}

export function periodChoiceLabel(period: ComparePeriod): string {
    switch (period.kind) {
        case 'current':
            return 'This season'
        case 'season':
            return seasonLabel(period.seasonYear)
        case 'recent':
            return `Past ${period.days} days`
        case 'rookie':
            return 'Rookie season'
        case 'all':
            return 'All records'
        case 'custom':
            return `${formatShortDate(period.from, true)} – ${formatShortDate(period.to, true)}`
    }
}

export function rookieSeasonYear(
    bio: Pick<CompareBio, 'draftStatus' | 'draftYear' | 'yearsExp'> | null,
    currentSeasonYear: number,
): { seasonYear: number | null; rule: 'drafted' | 'experience' | null; detail: string | null } {
    if (!bio) return { seasonYear: null, rule: null, detail: null }
    if (bio.draftStatus === 'drafted' && bio.draftYear != null) {
        return {
            seasonYear: bio.draftYear + 1,
            rule: 'drafted',
            detail: `Rookie season ${seasonLabel(bio.draftYear + 1)} (drafted ${bio.draftYear})`,
        }
    }
    if (bio.yearsExp != null) {
        return {
            seasonYear: currentSeasonYear - bio.yearsExp,
            rule: 'experience',
            detail: `Rookie season ${seasonLabel(currentSeasonYear - bio.yearsExp)} (${seasonLabel(currentSeasonYear)} season minus ${bio.yearsExp} ${bio.yearsExp === 1 ? 'year' : 'years'} of experience)`,
        }
    }
    return { seasonYear: null, rule: null, detail: null }
}

function coverageBounds(coverage: Record<number, SeasonCoverage>) {
    const values = Object.values(coverage).filter((item) => item.recordedGames > 0)
    if (values.length === 0) return null
    const first = values.map((item) => item.firstRecorded).filter((date): date is string => Boolean(date)).sort()[0]
    const last = values
        .map((item) => item.lastRecorded)
        .filter((date): date is string => Boolean(date))
        .sort()
        .at(-1)
    return first && last ? { first, last } : null
}

function recordedInSpan(
    start: string,
    end: string,
    coverage: Record<number, SeasonCoverage>,
): boolean {
    return Object.values(coverage).some(
        (season) =>
            season.recordedGames > 0 &&
            Boolean(season.firstRecorded && season.lastRecorded) &&
            season.firstRecorded! <= end &&
            season.lastRecorded! >= start,
    )
}

function incompleteSeasonNote(
    start: string,
    end: string,
    coverage: Record<number, SeasonCoverage>,
): string | null {
    const incomplete = Object.values(coverage).filter(
        (season) =>
            season.recordedGames > 0 &&
            season.recordedGames < season.scheduledGames &&
            Boolean(season.firstRecorded && season.lastRecorded) &&
            season.firstRecorded! <= end &&
            season.lastRecorded! >= start,
    )
    if (incomplete.length === 0) return null
    const current = incomplete.at(-1)!
    return `${current.recordedGames} of ${current.scheduledGames} scheduled games recorded`
}

function spanNote(
    start: string,
    end: string,
    coverage: Record<number, SeasonCoverage>,
    currentLatest: string | null,
): string | null {
    const bounds = coverageBounds(coverage)
    if (!bounds) return null
    const notes: string[] = []
    if (start < bounds.first) notes.push(`Records start ${formatShortDate(bounds.first, true)}`)
    const incomplete = incompleteSeasonNote(start, end, coverage)
    if (incomplete) notes.push(incomplete)
    if (currentLatest && end > currentLatest) {
        notes.push(`through ${formatShortDate(currentLatest)}, latest saved game`)
    }
    return notes.length > 0 ? notes.join(' · ') : null
}

function currentLatestRecorded(ctx: PeriodContext): string | null {
    const coverage = ctx.coverage[ctx.currentSeasonYear]
    return coverage && coverage.recordedGames > 0 ? coverage.lastRecorded : null
}

function throughCurrentNote(end: string | null, ctx: PeriodContext): string | null {
    const latest = currentLatestRecorded(ctx)
    return end && latest && end > latest
        ? `through ${formatShortDate(latest)}, latest saved game`
        : null
}

function seasonResolution(
    period: ComparePeriod,
    seasonYear: number,
    ctx: PeriodContext,
    label: string,
    detail: string | null,
    rookieRule: 'drafted' | 'experience' | null,
): ResolvedPeriod {
    const base = {
        period,
        label,
        seasonYear,
        seasons: [seasonYear],
        detail,
        rookieRule,
        start: null,
        end: null,
        message: null,
        coverageNote: null,
    }
    const coverage = ctx.coverage[seasonYear]
    if (!coverage) {
        if (ctx.seasonsWithRecords.includes(seasonYear)) return { ...base, state: 'ok' }
        return {
            ...base,
            state: 'no-records',
            message: `Pancake has no records for ${seasonLabel(seasonYear)}`,
        }
    }
    if (coverage.recordedGames === 0) {
        return {
            ...base,
            state: 'no-records',
            message: `Pancake has no records for ${seasonLabel(seasonYear)}`,
        }
    }
    const notes: string[] = []
    if (coverage.recordedGames < coverage.scheduledGames) {
        notes.push(`${coverage.recordedGames} of ${coverage.scheduledGames} scheduled games recorded`)
    }
    if (seasonYear === ctx.currentSeasonYear) {
        const through = throughCurrentNote(ctx.today, ctx)
        if (through && notes.length > 0) notes.push(through)
    }
    const coverageNote = notes.length > 0 ? notes.join(' · ') : null
    return {
        ...base,
        state: 'ok',
        start: coverage.firstRecorded,
        end: coverage.lastRecorded,
        coverageNote,
    }
}

export function resolvePeriod(period: ComparePeriod, ctx: PeriodContext): ResolvedPeriod {
    switch (period.kind) {
        case 'current':
            return seasonResolution(
                period,
                ctx.currentSeasonYear,
                ctx,
                'This season',
                null,
                null,
            )
        case 'season':
            return seasonResolution(
                period,
                period.seasonYear,
                ctx,
                seasonLabel(period.seasonYear),
                null,
                null,
            )
        case 'rookie': {
            const rookie = rookieSeasonYear(ctx.bio, ctx.currentSeasonYear)
            if (rookie.seasonYear == null) {
                return {
                    period,
                    label: 'Rookie season',
                    start: null,
                    end: null,
                    seasonYear: null,
                    seasons: [],
                    state: 'unknown-rookie',
                    message: 'Rookie season is unknown for this player.',
                    coverageNote: null,
                    detail: null,
                    rookieRule: null,
                }
            }
            return seasonResolution(
                period,
                rookie.seasonYear,
                ctx,
                `Rookie ${seasonLabel(rookie.seasonYear)}`,
                rookie.detail,
                rookie.rule,
            )
        }
        case 'recent': {
            const start = addDays(ctx.today, -(period.days - 1))
            const end = ctx.today
            const seasons = seasonYearsBetween(start, end)
            const base = {
                period,
                label: `Past ${period.days} days`,
                start,
                end,
                seasonYear: null,
                seasons,
                detail: null,
                rookieRule: null,
                coverageNote: null,
                message: null,
            }
            if (!recordedInSpan(start, end, ctx.coverage)) {
                const bounds = coverageBounds(ctx.coverage)
                const message =
                    bounds && end < bounds.first
                        ? `Records start ${formatShortDate(bounds.first, true)}`
                        : bounds && start > bounds.last
                          ? `Records end ${formatShortDate(bounds.last, true)}`
                          : 'Pancake has no records for this span'
                return { ...base, state: 'no-records', message }
            }
            return {
                ...base,
                state: 'ok',
                coverageNote: spanNote(start, end, ctx.coverage, currentLatestRecorded(ctx)),
            }
        }
        case 'all': {
            if (!ctx.historyStart || !ctx.historyEnd) {
                return {
                    period,
                    label: 'All records',
                    start: null,
                    end: null,
                    seasonYear: null,
                    seasons: [],
                    state: 'no-records',
                    message: 'Pancake has no game records for this player.',
                    coverageNote: null,
                    detail: null,
                    rookieRule: null,
                }
            }
            return {
                period,
                label: 'All records',
                start: ctx.historyStart,
                end: ctx.historyEnd,
                seasonYear: null,
                seasons: [...ctx.seasonsWithRecords].sort((a, b) => a - b),
                state: 'ok',
                message: null,
                coverageNote: spanNote(
                    ctx.historyStart,
                    ctx.historyEnd,
                    ctx.coverage,
                    currentLatestRecorded(ctx),
                ),
                detail: null,
                rookieRule: null,
            }
        }
        case 'custom': {
            const label = `${formatShortDate(period.from, true)} – ${formatShortDate(period.to, true)}`
            const base = {
                period,
                label,
                start: period.from,
                end: period.to,
                seasonYear: null,
                seasons: seasonYearsBetween(period.from, period.to),
                detail: null,
                rookieRule: null,
                coverageNote: null,
                message: null,
            }
            if (!isIsoDate(period.from) || !isIsoDate(period.to) || period.from > period.to) {
                return {
                    ...base,
                    state: 'invalid',
                    message: 'Choose two valid dates with the start on or before the end.',
                }
            }
            if (!recordedInSpan(period.from, period.to, ctx.coverage)) {
                const bounds = coverageBounds(ctx.coverage)
                const message =
                    bounds && period.to < bounds.first
                        ? `Records start ${formatShortDate(bounds.first, true)}`
                        : bounds && period.from > bounds.last
                          ? `Records end ${formatShortDate(bounds.last, true)}`
                          : 'Pancake has no records for this span'
                return { ...base, state: 'no-records', message }
            }
            return {
                ...base,
                state: 'ok',
                coverageNote: spanNote(
                    period.from,
                    period.to,
                    ctx.coverage,
                    currentLatestRecorded(ctx),
                ),
            }
        }
    }
}

export function seasonsForPeriod(period: ComparePeriod, ctx: PeriodContext): number[] {
    switch (period.kind) {
        case 'current':
            return [ctx.currentSeasonYear]
        case 'season':
            return [period.seasonYear]
        case 'recent':
            return seasonYearsBetween(
                addDays(ctx.today, -(period.days - 1)),
                ctx.today,
            )
        case 'rookie': {
            const year = rookieSeasonYear(ctx.bio, ctx.currentSeasonYear).seasonYear
            return year == null ? [] : [year]
        }
        case 'all':
            return [...ctx.seasonsWithRecords]
        case 'custom':
            return isIsoDate(period.from) && isIsoDate(period.to) && period.from <= period.to
                ? seasonYearsBetween(period.from, period.to)
                : []
    }
}

export type SpanDescription = { label: string | null; facts: string }

export function spanText(span: SpanDescription): string {
    return span.label ? `${span.label} · ${span.facts}` : span.facts
}

export function spanDescription(
    resolved: ResolvedPeriod,
    firstGameDate: string | null,
    lastGameDate: string | null,
    gamesPlayed: number,
    currentSeasonYear: number | null = null,
    state: string = resolved.state,
): SpanDescription {
    const label =
        resolved.period.kind === 'current' && resolved.seasonYear != null
            ? seasonLabel(resolved.seasonYear)
            : resolved.label
    if (gamesPlayed === 0 || !firstGameDate || !lastGameDate) {
        if (state === 'no-records' || state === 'unknown-rookie') {
            if (resolved.period.kind === 'all') return { label: null, facts: 'No records' }
            const subject =
                resolved.seasonYear != null ? seasonLabel(resolved.seasonYear) : resolved.label
            return { label: subject, facts: 'No records' }
        }
        return { label, facts: 'No games' }
    }
    if (resolved.period.kind === 'custom') {
        return { label, facts: `${gamesPlayed} G` }
    }
    const spansCalendarYears = firstGameDate.slice(0, 4) !== lastGameDate.slice(0, 4)
    const outsideCurrentSeason =
        currentSeasonYear != null &&
        (seasonYearForDate(firstGameDate) !== currentSeasonYear ||
            seasonYearForDate(lastGameDate) !== currentSeasonYear)
    const withYear = spansCalendarYears || outsideCurrentSeason
    return {
        label,
        facts: `${gamesPlayed} G · ${formatShortDate(firstGameDate, withYear)} – ${formatShortDate(lastGameDate, withYear)}`,
    }
}
