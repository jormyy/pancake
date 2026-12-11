import { describe, expect, it } from 'vitest'
import {
    buildBioRows,
    buildCompareColumn,
    buildCompareGroups,
    buildCurrentRows,
    buildPeriodSummary,
    compareCoverage,
    compareRowLeader,
    summarizeLeaders,
    type CompareColumn,
    type CompareCurrent,
    type CompareGroup,
    type PeriodSummary,
} from '@/lib/player-compare-stats'
import type { PeriodContext } from '@/lib/player-compare-periods'
import type { CompareBio, CompareGame, SeasonCoverage } from '@/lib/player-compare-types'

function game(overrides: Partial<CompareGame> = {}): CompareGame {
    return {
        id: 'g1',
        gameDate: '2024-11-01',
        statsDate: '2024-11-01',
        seasonYear: 2025,
        didNotPlay: false,
        gameFinal: true,
        started: false,
        isHome: true,
        homeTeam: 'ATL',
        awayTeam: 'BOS',
        minutesPlayed: 30,
        points: 20,
        rebounds: 5,
        offensiveRebounds: 1,
        defensiveRebounds: 4,
        assists: 4,
        steals: 1,
        blocks: 1,
        turnovers: 2,
        personalFouls: 2,
        fieldGoalsMade: 7,
        fieldGoalsAttempted: 14,
        threePointersMade: 2,
        threePointersAttempted: 5,
        freeThrowsMade: 4,
        freeThrowsAttempted: 5,
        plusMinus: 3,
        doubleDouble: false,
        tripleDouble: false,
        ...overrides,
    }
}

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

function context(overrides: Partial<PeriodContext & { games: CompareGame[]; scoring: unknown }> = {}) {
    return {
        today: '2025-01-15',
        currentSeasonYear: 2025,
        seasonsWithRecords: [2024, 2025],
        coverage,
        historyStart: '2023-10-24',
        historyEnd: '2025-01-10',
        bio: { draftStatus: 'drafted', draftYear: 2023, yearsExp: 1 },
        games: [game()],
        scoring: null,
        ...overrides,
    }
}

function row(groups: CompareGroup[], key: string) {
    for (const group of groups) {
        const found = group.rows.find((item) => item.key === key)
        if (found) return found
    }
    throw new Error(`Missing row ${key}`)
}

describe('period summary', () => {
    it('sums totals and divides per-game values by games where the stat is recorded', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', points: 10, rebounds: 2 }),
                game({ id: '2', points: 20, rebounds: 4 }),
                game({ id: '3', points: 30, rebounds: 6 }),
            ],
            null,
        )
        expect(summary.gamesPlayed).toBe(3)
        expect(summary.points).toEqual({ total: 60, games: 3, average: 20 })
        expect(summary.rebounds.average).toBe(4)
    })

    it('excludes did-not-play rows and non-final games from games played', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', points: 10 }),
                game({ id: '2', didNotPlay: true, points: null }),
                game({ id: '3', gameFinal: false, points: 99, homeTeam: 'LAL', awayTeam: 'MIA' }),
            ],
            null,
        )
        expect(summary.gamesPlayed).toBe(1)
        expect(summary.gamesInSpan).toBe(2)
        expect(summary.dnpGames).toBe(1)
        expect(summary.teams).toEqual(['ATL'])
        expect(summary.points).toEqual({ total: 10, games: 1, average: 10 })
    })

    it('marks a stat recorded in fewer games than games played as partial', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', steals: 1 }),
                game({ id: '2', steals: 3 }),
                game({ id: '3', steals: null }),
            ],
            null,
        )
        expect(summary.steals).toEqual({ total: 4, games: 2, average: 2 })
    })

    it('computes percentages from summed makes and attempts', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', fieldGoalsMade: 3, fieldGoalsAttempted: 6 }),
                game({ id: '2', fieldGoalsMade: 3, fieldGoalsAttempted: 10 }),
                game({ id: '3', fieldGoalsMade: 6, fieldGoalsAttempted: 9 }),
            ],
            null,
        )
        expect(summary.fg).toMatchObject({ made: 12, attempts: 25, games: 3 })
        expect(summary.fg.value).toBeCloseTo(0.48, 10)
        expect(summary.twoPoint).toMatchObject({ made: 6, attempts: 10 })
    })

    it('derives second-chance, effective and true shooting from the summed line', () => {
        const summary = buildPeriodSummary(
            [
                game({
                    fieldGoalsMade: 10,
                    fieldGoalsAttempted: 20,
                    threePointersMade: 4,
                    threePointersAttempted: 10,
                    freeThrowsMade: 4,
                    freeThrowsAttempted: 5,
                    points: 28,
                }),
            ],
            null,
        )
        expect(summary.twoPointersMade.average).toBe(6)
        expect(summary.twoPointersAttempted.average).toBe(10)
        expect(summary.twoPoint.value).toBeCloseTo(0.6, 10)
        expect(summary.efg.value).toBeCloseTo(0.6, 10)
        expect(summary.ts.value).toBeCloseTo(28 / (2 * (20 + 0.44 * 5)), 10)
    })

    it('keeps zero attempts as a missing percentage, not zero percent', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', threePointersMade: 0, threePointersAttempted: 0 }),
                game({ id: '2', threePointersMade: 0, threePointersAttempted: 0 }),
            ],
            null,
        )
        expect(summary.threePoint).toMatchObject({ made: 0, attempts: 0, games: 2, value: null })
    })

    it('averages fantasy points over games played with league scoring', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', points: 10, rebounds: 5, assists: 0, steals: 0, blocks: 0, turnovers: 0, threePointersMade: 0, fieldGoalsMade: 0, fieldGoalsAttempted: 0, freeThrowsMade: 0, freeThrowsAttempted: 0 }),
                game({ id: '2', points: 20, rebounds: 5, assists: 0, steals: 0, blocks: 0, turnovers: 0, threePointersMade: 0, fieldGoalsMade: 0, fieldGoalsAttempted: 0, freeThrowsMade: 0, freeThrowsAttempted: 0 }),
            ],
            { points: 1, rebounds: 2 },
        )
        expect(summary.fantasyPoints.total).toBe(50)
        expect(summary.fantasyPoints.average).toBe(25)
    })

    it('shows no league scoring instead of a partial fantasy row', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games: [game()], scoring: null }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'FP').a).toMatchObject({
            display: '—',
            partial: false,
            detail: 'No league scoring',
        })
    })

    it('marks fantasy points partial when a scoring stat is missing', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({
                games: [
                    game({ id: '1', steals: null }),
                    game({ id: '2', steals: 1 }),
                    game({ id: '3', steals: 2 }),
                ],
                scoring: { steals: 1 },
            }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'FP').a).toMatchObject({
            display: '1.5',
            partial: true,
            detail: 'missing stats in 1 of 3 games',
        })
    })

    it('counts starts only in played final games and ignores bench, IR and DNP entries', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({
                games: [
                    game({ id: '1', started: true }),
                    game({ id: '2', started: false }),
                    game({ id: '3', started: true, didNotPlay: true }),
                    game({ id: '4', started: true, gameFinal: false }),
                ],
            }),
        )
        expect(column.summary?.gamesStarted).toBe(1)
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'GS').a).toMatchObject({ display: '1', raw: 1, partial: false })
        const keys = groups.find((group) => group.key === 'perGame')!.rows.map((item) => item.key)
        expect(keys.indexOf('GS')).toBe(keys.indexOf('GP') + 1)
    })

    it('shows zero games started for a player with games but no starts', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games: [game({ id: '1' }), game({ id: '2' })] }),
        )
        expect(column.summary?.gamesStarted).toBe(0)
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'GS').a).toMatchObject({ display: '0', raw: 0, partial: false })
        expect(row(groups, 'GP').a.display).toBe('2')
    })

    it('uses each column period for its own games started count', () => {
        const games = [
            game({ id: '1', seasonYear: 2025, gameDate: '2024-11-01', started: true }),
            game({ id: '2', seasonYear: 2025, gameDate: '2024-11-02', started: true }),
            game({ id: '3', seasonYear: 2024, gameDate: '2023-11-01', started: true }),
            game({ id: '4', seasonYear: 2024, gameDate: '2023-11-02', started: false }),
        ]
        const current = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games }),
        )
        const previous = buildCompareColumn(
            { kind: 'season', seasonYear: 2024 },
            context({ games }),
        )
        const groups = buildCompareGroups(
            current,
            previous,
            null,
            null,
            null,
            null,
            '2025-01-15',
        )
        expect(row(groups, 'GS').a).toMatchObject({ display: '2', raw: 2 })
        expect(row(groups, 'GS').b).toMatchObject({ display: '1', raw: 1 })
    })
})

describe('compare columns', () => {
    it('returns the four distinct states without conflating them', () => {
        const ok = buildCompareColumn(
            { kind: 'season', seasonYear: 2024 },
            context({ games: [game({ seasonYear: 2024, gameDate: '2023-11-01' })] }),
        )
        expect(ok.state).toBe('ok')
        expect(ok.gamesPlayed).toBe(1)

        const noRecords = buildCompareColumn(
            { kind: 'season', seasonYear: 2023 },
            context({ games: [] }),
        )
        expect(noRecords.state).toBe('no-records')
        expect(noRecords.note).toBe('Pancake has no records for 2022-23')
        expect(noRecords.span).toEqual({ label: '2022-23', facts: 'No records' })
        const noRecordGroups = buildCompareGroups(noRecords, noRecords, null, null, null, null, '2025-01-15')
        expect(row(noRecordGroups, 'GP').a.display).toBe('—')
        expect(row(noRecordGroups, 'TOTAL:GP').a.display).toBe('—')

        const noGames = buildCompareColumn({ kind: 'current' }, context({ games: [] }))
        expect(noGames.state).toBe('no-games')
        expect(noGames.note).toBe('No games in this span')
        expect(noGames.span).toEqual({ label: '2024-25', facts: 'No games' })
        const noGameGroups = buildCompareGroups(noGames, noGames, null, null, null, null, '2025-01-15')
        expect(row(noGameGroups, 'GP').a.display).toBe('0')

        const partial = buildCompareColumn(
            { kind: 'custom', from: '2024-10-01', to: '2024-11-30' },
            context({
                games: [game()],
                coverage: { 2025: coverage[2025] },
                seasonsWithRecords: [2025],
            }),
        )
        expect(partial.state).toBe('partial')
        expect(partial.note).toContain('Records start Oct 22, 2024')
        expect(partial.gamesPlayed).toBe(1)
    })

    it('reports unknown and invalid periods directly', () => {
        const unknown = buildCompareColumn(
            { kind: 'rookie' },
            context({ bio: { draftStatus: null, draftYear: null, yearsExp: null } }),
        )
        expect(unknown.state).toBe('unknown-rookie')
        const invalid = buildCompareColumn(
            { kind: 'custom', from: '2024-02-01', to: '2024-01-01' },
            context(),
        )
        expect(invalid.state).toBe('invalid')
    })

    it('keeps true zero distinct from missing', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games: [game({ points: 0, blocks: 0 })] }),
        )
        const empty = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games: [game({ points: null })] }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'PTS').a.display).toBe('0.0')
        expect(row(groups, 'PTS').a.raw).toBe(0)
        const emptyGroups = buildCompareGroups(empty, empty, null, null, null, null, '2025-01-15')
        expect(row(emptyGroups, 'PTS').a.display).toBe('—')
        expect(row(emptyGroups, 'PTS').a.raw).toBeNull()
    })
})

describe('coverage', () => {
    it('shows a shared season and coverage once and keeps each span distinct', () => {
        const a = buildCompareColumn({ kind: 'current' }, context())
        const b = buildCompareColumn(
            { kind: 'current' },
            context({ games: [game({ id: 'g1' }), game({ id: 'g2', gameDate: '2024-12-03' })] }),
        )
        expect(compareCoverage(a, b)).toEqual({
            shared: { span: '2024-25', detail: null, note: '80 of 82 scheduled games recorded' },
            a: { span: '1 G · Nov 1 – Nov 1', detail: null, note: null },
            b: { span: '2 G · Nov 1 – Dec 3', detail: null, note: null },
        })
    })

    it('keeps a real zero, independent periods and missing history per player', () => {
        const played = buildCompareColumn({ kind: 'current' }, context())
        const zero = buildCompareColumn({ kind: 'current' }, context({ games: [] }))
        expect(compareCoverage(played, zero)).toMatchObject({
            shared: { span: '2024-25', note: null },
            a: { span: '1 G · Nov 1 – Nov 1', note: '80 of 82 scheduled games recorded' },
            b: { span: 'No games', note: 'No games in this span' },
        })

        const earlier = buildCompareColumn(
            { kind: 'season', seasonYear: 2024 },
            context({ games: [game({ seasonYear: 2024, gameDate: '2024-01-10' })] }),
        )
        expect(compareCoverage(earlier, played)).toMatchObject({
            shared: { span: null },
            a: { span: '2023-24 · 1 G · Jan 10, 2024 – Jan 10, 2024', note: null },
            b: { span: '2024-25 · 1 G · Nov 1 – Nov 1', note: '80 of 82 scheduled games recorded' },
        })

        const missing = buildCompareColumn({ kind: 'season', seasonYear: 2023 }, context({ games: [] }))
        expect(compareCoverage(missing, missing)).toEqual({
            shared: { span: '2022-23', detail: null, note: 'Pancake has no records for 2022-23' },
            a: { span: 'No records', detail: null, note: null },
            b: { span: 'No records', detail: null, note: null },
        })
    })

    it('shares a rookie rule only when both players use the same one', () => {
        const drafted = buildCompareColumn({ kind: 'rookie' }, context())
        const alsoDrafted = buildCompareColumn({ kind: 'rookie' }, context())
        const veteran = buildCompareColumn(
            { kind: 'rookie' },
            context({ bio: { draftStatus: 'undrafted', draftYear: null, yearsExp: 1 } }),
        )
        const same = compareCoverage(drafted, alsoDrafted)
        expect(same.shared.detail).toBe(drafted.detail)
        expect(same.a.detail).toBeNull()
        const different = compareCoverage(drafted, veteran)
        expect(different.shared.detail).toBeNull()
        expect(different.a.detail).toBe(drafted.detail)
        expect(different.b.detail).toBe(veteran.detail)
        expect(drafted.detail).not.toBe(veteran.detail)
    })

    it('keeps player-specific notes and different coverage on each side', () => {
        const unrecorded = buildCompareColumn(
            { kind: 'all' },
            context({ historyStart: null, historyEnd: null, games: [] }),
        )
        const recorded = buildCompareColumn({ kind: 'all' }, context())
        expect(compareCoverage(unrecorded, recorded)).toMatchObject({
            shared: { note: null },
            a: { span: 'No records', note: 'Pancake has no game records for this player.' },
            b: { note: recorded.note },
        })
        expect(compareCoverage(unrecorded, unrecorded)).toMatchObject({
            shared: { note: null },
            a: { note: 'Pancake has no game records for this player.' },
            b: { note: 'Pancake has no game records for this player.' },
        })

        const unknown = context({ bio: { draftStatus: null, draftYear: null, yearsExp: null } })
        const rookieA = buildCompareColumn({ kind: 'rookie' }, unknown)
        expect(compareCoverage(rookieA, rookieA)).toMatchObject({
            shared: { note: null },
            a: { note: 'Rookie season is unknown for this player.' },
            b: { note: 'Rookie season is unknown for this player.' },
        })

        const partial = buildCompareColumn({ kind: 'current' }, context())
        const full = buildCompareColumn(
            { kind: 'current' },
            context({ coverage: { ...coverage, 2025: { ...coverage[2025], recordedGames: 82 } } }),
        )
        expect(compareCoverage(partial, full)).toMatchObject({
            shared: { span: '2024-25', note: null },
            a: { note: '80 of 82 scheduled games recorded' },
            b: { note: full.note },
        })
        expect(full.note).not.toBe(partial.note)
    })
})

describe('stat rows', () => {
    it('formats percentages and zero attempts with an accessible detail', () => {
        const summary = buildPeriodSummary(
            [
                game({ id: '1', threePointersMade: 0, threePointersAttempted: 0 }),
                game({ id: '2', threePointersMade: 0, threePointersAttempted: 0 }),
            ],
            null,
        )
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({ games: [game({ id: '1', threePointersMade: 0, threePointersAttempted: 0 }), game({ id: '2', threePointersMade: 0, threePointersAttempted: 0 })] }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        const percent = row(groups, '3P%').a
        expect(percent.display).toBe('—')
        expect(percent.detail).toBe('0 attempts')
        expect(summary.threePoint.value).toBeNull()
    })

    it('marks partially recorded stats in the visible value and accessible detail', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({
                games: [
                    game({ id: '1', gameDate: '2024-11-01', steals: 1 }),
                    game({ id: '2', gameDate: '2024-11-02', steals: 3 }),
                    game({ id: '3', gameDate: '2024-11-03', steals: null }),
                ],
            }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        const steals = row(groups, 'STL').a
        expect(steals.display).toBe('2.0')
        expect(steals.partial).toBe(true)
        expect(steals.detail).toBe('in 2 of 3 games')
    })

    it('shows period totals as whole numbers', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({
                games: [
                    game({ id: '1', points: 10 }),
                    game({ id: '2', points: 20, gameDate: '2024-11-02' }),
                    game({ id: '3', points: 30, gameDate: '2024-11-03' }),
                ],
            }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(groups.map((group) => [group.key, group.label])).toEqual([
            ['perGame', 'Per game'],
            ['shooting', 'Shooting'],
            ['more', 'Rebounds, fouls, +/− & games'],
            ['totals', 'Totals'],
            ['current', 'Current'],
            ['bio', 'Bio'],
        ])
        expect(groups[0].rows.slice(0, 2).map((item) => item.key)).toEqual(['FP', 'GP'])
        expect(groups.find((group) => group.key === 'totals')?.rows[0].key).toBe('TOTAL:GP')
        expect(row(groups, 'TOTAL:PTS').a.display).toBe('60')
        expect(row(groups, 'TOTAL:3PA').a.display).toBe('15')
        expect(row(groups, 'GP').a.display).toBe('3')
        expect(row(groups, 'TOTAL:GP').a.display).toBe('3')
    })

    it('lists the teams represented in the period', () => {
        const column = buildCompareColumn(
            { kind: 'season', seasonYear: 2025 },
            context({
                games: [
                    game({ id: '1', isHome: true, homeTeam: 'ATL', awayTeam: 'BOS' }),
                    game({ id: '2', isHome: false, homeTeam: 'LAL', awayTeam: 'DEN', gameDate: '2024-11-02' }),
                ],
            }),
        )
        const groups = buildCompareGroups(column, column, null, null, null, null, '2025-01-15')
        expect(row(groups, 'TEAMS').a.display).toBe('ATL, DEN')
    })

    it('leads use the lower value for turnovers and the displayed precision for ties', () => {
        const summaryA = buildPeriodSummary([game({ turnovers: 1 })], null)
        const summaryB = buildPeriodSummary([game({ turnovers: 2 })], null)
        const column = (summary: PeriodSummary): CompareColumn => ({
            resolved: {
                period: { kind: 'current' },
                label: 'This season',
                start: null,
                end: null,
                seasonYear: 2025,
                seasons: [2025],
                state: 'ok',
                message: null,
                coverageNote: null,
                detail: null,
                rookieRule: null,
            },
            state: 'ok',
            note: null,
            detail: null,
            gamesPlayed: 1,
            gamesInSpan: 1,
            firstGameDate: '2024-11-01',
            lastGameDate: '2024-11-01',
            span: { label: 'This season', facts: '1 G · Nov 1 – Nov 1' },
            summary,
        })
        const groups = buildCompareGroups(column(summaryA), column(summaryB), null, null, null, null, '2025-01-15')
        expect(compareRowLeader(row(groups, 'TO'))).toBe('a')
        expect(compareRowLeader(row(groups, 'DNP'))).toBeNull()
        expect(compareRowLeader(row(groups, 'TEAMS'))).toBeNull()
        expect(summarizeLeaders(groups[0].rows, 'A', 'B')).toContain('A leads')
    })
})

describe('bio and current rows', () => {
    const bio: CompareBio = {
        playerId: 'p1',
        displayName: 'Shai Gilgeous-Alexander',
        status: 'Active',
        nbaId: '1',
        team: 'OKC',
        position: 'PG',
        eligiblePositions: ['PG', 'SG'],
        jerseyNumber: '2',
        birthdate: '1998-07-12',
        heightInches: 78,
        weightLb: 195,
        draftStatus: 'drafted',
        draftYear: 2018,
        draftRound: 1,
        draftOverallPick: 11,
        yearsExp: 6,
        careerRegularSeasonGames: 386,
        injuryStatus: null,
        injuryReason: null,
        injuryExpectedReturn: null,
        dynastyRank: 4,
    }

    it('describes age, height, draft and experience as today', () => {
        const rows = buildBioRows(bio, null, '2025-01-15')
        expect(rows.find((item) => item.key === 'BIO:AGE')?.a).toMatchObject({
            display: '26',
            detail: 'Born Jul 12, 1998',
        })
        expect(rows.find((item) => item.key === 'BIO:HEIGHT')?.a.display).toBe('6\' 6"')
        expect(rows.find((item) => item.key === 'BIO:DRAFT')?.a.display).toBe('2018 · R1 · Pick 11')
        expect(rows.find((item) => item.key === 'BIO:EXP')?.a.display).toBe('6 seasons')
    })

    it('labels undrafted players and current-only values', () => {
        const undrafted: CompareBio = { ...bio, draftStatus: 'undrafted', draftYear: null, draftRound: null, draftOverallPick: null }
        expect(buildBioRows(undrafted, null, '2025-01-15').find((item) => item.key === 'BIO:DRAFT')?.a.display).toBe('Undrafted')
        const current: CompareCurrent = {
            status: 'Active',
            jerseyNumber: '2',
            team: 'OKC',
            position: 'PG',
            eligiblePositions: ['PG'],
            injuryStatus: 'Out',
            injuryReason: 'Knee',
            injuryExpectedReturn: 'Dec 20',
            dynastyRank: 4,
            projectionFantasyPoints: 52.3,
            projectionOpponent: 'vs BOS',
            projectionDate: '2025-01-16',
        }
        const rows = buildCurrentRows(bio, null, current, null)
        expect(rows.find((item) => item.key === 'CUR:INJURY')?.a).toMatchObject({
            display: 'Out',
            detail: 'Knee · Dec 20',
        })
        expect(rows.find((item) => item.key === 'CUR:JERSEY')?.a.display).toBe('2')
        expect(rows.find((item) => item.key === 'CUR:PROJ')?.a.display).toBe('52.3 FP')
    })

    it('never prints unknown injury text and treats active players as healthy', () => {
        const active = buildCurrentRows(
            bio,
            null,
            {
                status: 'Active',
                jerseyNumber: '2',
                team: 'OKC',
                position: 'PG',
                eligiblePositions: ['PG'],
                injuryStatus: null,
                injuryReason: 'unknown',
                injuryExpectedReturn: 'unknown',
                dynastyRank: 4,
                projectionFantasyPoints: null,
                projectionOpponent: null,
                projectionDate: null,
            },
            null,
        )
        expect(active.find((item) => item.key === 'CUR:INJURY')?.a).toMatchObject({
            display: 'Healthy',
            detail: null,
        })
        const inactive = buildCurrentRows(
            bio,
            null,
            {
                status: 'Inactive',
                jerseyNumber: '2',
                team: 'OKC',
                position: 'PG',
                eligiblePositions: ['PG'],
                injuryStatus: 'unknown',
                injuryReason: 'unknown',
                injuryExpectedReturn: 'unknown',
                dynastyRank: 4,
                projectionFantasyPoints: null,
                projectionOpponent: null,
                projectionDate: null,
            },
            null,
        )
        expect(inactive.find((item) => item.key === 'CUR:INJURY')?.a).toMatchObject({
            display: '—',
            detail: null,
        })
    })
})
