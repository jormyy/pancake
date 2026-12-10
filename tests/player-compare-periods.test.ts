import { describe, expect, it } from 'vitest'
import {
    addDays,
    decodePeriod,
    encodePeriod,
    formatShortDate,
    isIsoDate,
    periodChoiceLabel,
    resolvePeriod,
    rookieSeasonYear,
    seasonLabel,
    seasonYearsBetween,
    seasonsForPeriod,
    spanDescription,
    spanText,
    type ComparePeriod,
    type PeriodContext,
} from '@/lib/player-compare-periods'
import type { SeasonCoverage } from '@/lib/player-compare-types'

const coverage: Record<number, SeasonCoverage> = {
    2025: {
        seasonYear: 2025,
        firstRecorded: '2024-10-22',
        lastRecorded: '2025-04-13',
        recordedGames: 80,
        scheduledGames: 82,
    },
    2024: {
        seasonYear: 2024,
        firstRecorded: '2023-10-24',
        lastRecorded: '2024-04-14',
        recordedGames: 82,
        scheduledGames: 82,
    },
    2023: {
        seasonYear: 2023,
        firstRecorded: null,
        lastRecorded: null,
        recordedGames: 0,
        scheduledGames: 82,
    },
}

function context(overrides: Partial<PeriodContext> = {}): PeriodContext {
    return {
        today: '2025-01-15',
        currentSeasonYear: 2025,
        seasonsWithRecords: [2024, 2025],
        coverage,
        historyStart: '2023-10-24',
        historyEnd: '2025-01-10',
        bio: { draftStatus: 'drafted', draftYear: 2023, yearsExp: 1 },
        ...overrides,
    }
}

describe('period helpers', () => {
    it('names seasons by their ending year', () => {
        expect(seasonLabel(2025)).toBe('2024-25')
        expect(seasonLabel(2000)).toBe('1999-00')
    })

    it('adds days across months and years', () => {
        expect(addDays('2025-01-15', -6)).toBe('2025-01-09')
        expect(addDays('2024-12-31', 1)).toBe('2025-01-01')
        expect(addDays('2024-03-01', -1)).toBe('2024-02-29')
    })

    it('validates real inclusive dates', () => {
        expect(isIsoDate('2024-02-29')).toBe(true)
        expect(isIsoDate('2023-02-29')).toBe(false)
        expect(isIsoDate('2024-13-01')).toBe(false)
        expect(isIsoDate('2024-1-01')).toBe(false)
    })

    it('maps dates to the season that contains them', () => {
        expect(seasonYearsBetween('2024-12-15', '2025-11-15')).toEqual([2025, 2026])
        expect(seasonYearsBetween('2024-01-10', '2024-03-01')).toEqual([2024])
        expect(seasonYearsBetween('2024-03-01', '2024-12-01')).toEqual([2024, 2025])
    })

    it('formats short dates with optional years', () => {
        expect(formatShortDate('2024-10-22')).toBe('Oct 22')
        expect(formatShortDate('2024-10-22', true)).toBe('Oct 22, 2024')
    })
})

describe('period URL codec', () => {
    const periods: ComparePeriod[] = [
        { kind: 'current' },
        { kind: 'season', seasonYear: 2024 },
        { kind: 'recent', days: 7 },
        { kind: 'recent', days: 15 },
        { kind: 'recent', days: 30 },
        { kind: 'rookie' },
        { kind: 'all' },
        { kind: 'custom', from: '2023-12-15', to: '2024-11-15' },
    ]

    it('round trips every period shape', () => {
        for (const period of periods) {
            expect(decodePeriod(encodePeriod(period))).toEqual(period)
        }
    })

    it('rejects malformed or reversed values', () => {
        expect(decodePeriod('')).toBeNull()
        expect(decodePeriod('season')).toBeNull()
        expect(decodePeriod('s202')).toBeNull()
        expect(decodePeriod('r14')).toBeNull()
        expect(decodePeriod('c2024-02-30:2024-03-01')).toBeNull()
        expect(decodePeriod('c2024-03-01:2024-02-01')).toBeNull()
    })

    it('labels choices before resolution', () => {
        expect(periodChoiceLabel({ kind: 'current' })).toBe('This season')
        expect(periodChoiceLabel({ kind: 'season', seasonYear: 2024 })).toBe('2023-24')
        expect(periodChoiceLabel({ kind: 'recent', days: 30 })).toBe('Past 30 days')
        expect(periodChoiceLabel({ kind: 'custom', from: '2024-01-02', to: '2024-02-03' })).toBe(
            'Jan 2, 2024 – Feb 3, 2024',
        )
    })
})

describe('period resolution', () => {
    it('resolves this season and prior seasons to recorded coverage', () => {
        const current = resolvePeriod({ kind: 'current' }, context())
        expect(current).toMatchObject({
            label: 'This season',
            seasonYear: 2025,
            start: '2024-10-22',
            end: '2025-04-13',
            state: 'ok',
            seasons: [2025],
        })
        expect(current.coverageNote).toContain('80 of 82 scheduled games recorded')
        expect(current.coverageNote).not.toContain('through')
        const prior = resolvePeriod({ kind: 'season', seasonYear: 2024 }, context())
        expect(prior).toMatchObject({ label: '2023-24', state: 'ok', start: '2023-10-24' })
        expect(prior.coverageNote).toBeNull()
    })

    it('reports a season with no recorded games instead of inventing one', () => {
        const resolved = resolvePeriod({ kind: 'season', seasonYear: 2023 }, context())
        expect(resolved.state).toBe('no-records')
        expect(resolved.message).toBe('Pancake has no records for 2022-23')
    })

    it('describes a past season coverage gap by recorded and scheduled games', () => {
        const gapCoverage = {
            ...coverage,
            2024: {
                ...coverage[2024],
                recordedGames: 11,
                scheduledGames: 12,
                lastRecorded: '2024-04-08',
            },
        }
        const resolved = resolvePeriod(
            { kind: 'season', seasonYear: 2024 },
            context({ coverage: gapCoverage }),
        )
        expect(resolved.coverageNote).toBe('11 of 12 scheduled games recorded')
        expect(resolved.coverageNote).not.toContain('through')
    })

    it('adds the latest-saved-game phrase to the current season when today is later', () => {
        const currentCoverage = {
            ...coverage,
            2025: { ...coverage[2025], lastRecorded: '2025-01-05' },
        }
        const resolved = resolvePeriod({ kind: 'current' }, context({ coverage: currentCoverage }))
        expect(resolved.coverageNote).toBe(
            '80 of 82 scheduled games recorded · through Jan 5, latest saved game',
        )
    })

    it('resolves recent days inclusively from ET today', () => {
        const resolved = resolvePeriod({ kind: 'recent', days: 7 }, context())
        expect(resolved.start).toBe('2025-01-09')
        expect(resolved.end).toBe('2025-01-15')
        expect(resolved.state).toBe('ok')
    })

    it('flags a partial span that runs past the latest saved game', () => {
        const resolved = resolvePeriod(
            { kind: 'recent', days: 30 },
            context({ today: '2025-05-01' }),
        )
        expect(resolved.state).toBe('ok')
        expect(resolved.coverageNote).toContain('through Apr 13, latest saved game')
    })

    it('reports spans that start after the latest record', () => {
        const resolved = resolvePeriod(
            { kind: 'recent', days: 7 },
            context({ today: '2025-06-01' }),
        )
        expect(resolved.state).toBe('no-records')
        expect(resolved.message).toBe('Records end Apr 13, 2025')
    })

    it('uses draft year plus one for a drafted rookie', () => {
        expect(rookieSeasonYear({ draftStatus: 'drafted', draftYear: 2022, yearsExp: 9 }, 2025)).toEqual({
            seasonYear: 2023,
            rule: 'drafted',
            detail: 'Rookie season 2022-23 (drafted 2022)',
        })
        const resolved = resolvePeriod({ kind: 'rookie' }, context())
        expect(resolved).toMatchObject({
            label: 'Rookie 2023-24',
            seasonYear: 2024,
            state: 'ok',
            rookieRule: 'drafted',
            detail: 'Rookie season 2023-24 (drafted 2023)',
        })
    })

    it('falls back to current season minus experience for undrafted players', () => {
        expect(
            rookieSeasonYear({ draftStatus: 'undrafted', draftYear: null, yearsExp: 2 }, 2025),
        ).toEqual({
            seasonYear: 2023,
            rule: 'experience',
            detail: 'Rookie season 2022-23 (2024-25 season minus 2 years of experience)',
        })
        const resolved = resolvePeriod(
            { kind: 'rookie' },
            context({ bio: { draftStatus: 'undrafted', draftYear: null, yearsExp: 2 } }),
        )
        expect(resolved).toMatchObject({ label: 'Rookie 2022-23', state: 'no-records' })
        expect(resolved.message).toBe('Pancake has no records for 2022-23')
    })

    it('says exactly that a rookie season is unknown', () => {
        const resolved = resolvePeriod(
            { kind: 'rookie' },
            context({ bio: { draftStatus: null, draftYear: null, yearsExp: null } }),
        )
        expect(resolved.state).toBe('unknown-rookie')
        expect(resolved.message).toBe('Rookie season is unknown for this player.')
    })

    it('resolves all available records from the player history', () => {
        const resolved = resolvePeriod({ kind: 'all' }, context())
        expect(resolved).toMatchObject({
            label: 'All records',
            start: '2023-10-24',
            end: '2025-01-10',
            state: 'ok',
            seasons: [2024, 2025],
        })
    })

    it('keeps custom inclusive bounds across seasons', () => {
        const period = { kind: 'custom', from: '2024-12-15', to: '2025-11-15' } as const
        const resolved = resolvePeriod(period, context())
        expect(resolved.start).toBe('2024-12-15')
        expect(resolved.end).toBe('2025-11-15')
        expect(resolved.seasons).toEqual([2025, 2026])
        expect(resolved.state).toBe('ok')
        expect(resolved.coverageNote).toContain('through Apr 13, latest saved game')
        expect(seasonsForPeriod(period, context())).toEqual([2025, 2026])
    })

    it('reports records starting later than a custom range', () => {
        const resolved = resolvePeriod(
            { kind: 'custom', from: '2023-01-01', to: '2023-06-01' },
            context(),
        )
        expect(resolved.state).toBe('no-records')
        expect(resolved.message).toBe('Records start Oct 24, 2023')
    })

    it('rejects invalid custom dates', () => {
        const resolved = resolvePeriod(
            { kind: 'custom', from: '2024-03-01', to: '2024-02-01' },
            context(),
        )
        expect(resolved.state).toBe('invalid')
        expect(resolved.message).toBe('Choose two valid dates with the start on or before the end.')
    })

    it('describes the resolved span with games and dates', () => {
        const resolved = resolvePeriod({ kind: 'season', seasonYear: 2024 }, context())
        expect(spanDescription(resolved, '2023-10-24', '2024-04-14', 82, 2025)).toEqual({
            label: '2023-24',
            facts: '82 G · Oct 24, 2023 – Apr 14, 2024',
        })
        expect(spanText(spanDescription(resolved, null, null, 0, 2025))).toBe('2023-24 · No games')
        const all = resolvePeriod({ kind: 'all' }, context())
        expect(spanText(spanDescription(all, '2024-11-05', '2026-12-08', 14, 2027))).toBe(
            'All records · 14 G · Nov 5, 2024 – Dec 8, 2026',
        )
        expect(spanDescription(all, null, null, 0, 2027, 'no-records')).toEqual({
            label: null,
            facts: 'No records',
        })
    })
})
