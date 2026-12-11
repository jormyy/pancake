import { calculateFantasyPoints, snakeToStatLine, type ScoringSettings } from '@pancake/core'
import { formatStat } from '@/lib/format-points'
import {
    formatShortDate,
    resolvePeriod,
    spanDescription,
    spanText,
    type ComparePeriod,
    type PeriodContext,
    type ResolvedPeriod,
    type SpanDescription,
} from './player-compare-periods'
import type { CompareBio, CompareGame } from './player-compare-types'

type CompareColumnState =
    | 'ok'
    | 'partial'
    | 'no-games'
    | 'no-records'
    | 'unknown-rookie'
    | 'invalid'

type NumericAggregate = {
    total: number
    games: number
    average: number | null
}

type PercentageAggregate = {
    made: number
    attempts: number
    games: number
    value: number | null
}

export type PeriodSummary = {
    hasScoring: boolean
    gamesPlayed: number
    gamesStarted: number
    gamesInSpan: number
    dnpGames: number
    teams: string[]
    minutes: NumericAggregate
    points: NumericAggregate
    rebounds: NumericAggregate
    offensiveRebounds: NumericAggregate
    defensiveRebounds: NumericAggregate
    assists: NumericAggregate
    steals: NumericAggregate
    blocks: NumericAggregate
    turnovers: NumericAggregate
    personalFouls: NumericAggregate
    fieldGoalsMade: NumericAggregate
    fieldGoalsAttempted: NumericAggregate
    threePointersMade: NumericAggregate
    threePointersAttempted: NumericAggregate
    freeThrowsMade: NumericAggregate
    freeThrowsAttempted: NumericAggregate
    plusMinus: NumericAggregate
    fantasyPoints: NumericAggregate
    twoPointersMade: NumericAggregate
    twoPointersAttempted: NumericAggregate
    doubleDoubles: number
    tripleDoubles: number
    fg: PercentageAggregate
    twoPoint: PercentageAggregate
    threePoint: PercentageAggregate
    freeThrow: PercentageAggregate
    efg: PercentageAggregate
    ts: PercentageAggregate
}

export type CompareColumn = {
    resolved: ResolvedPeriod
    state: CompareColumnState
    note: string | null
    detail: string | null
    gamesPlayed: number
    gamesInSpan: number
    firstGameDate: string | null
    lastGameDate: string | null
    span: SpanDescription
    summary: PeriodSummary | null
}

type CompareFormat = 'decimal' | 'percent' | 'integer' | 'text'

type CompareCell = {
    display: string
    raw: number | null
    partial: boolean
    detail: string | null
}

export type CompareRow = {
    key: string
    label: string
    title: string
    better: 'higher' | 'lower' | null
    format: CompareFormat
    a: CompareCell
    b: CompareCell
}

export type CompareGroup = {
    key: 'perGame' | 'bio' | 'current' | 'shooting' | 'more' | 'totals'
    label: string
    detail: string | null
    rows: CompareRow[]
}

export type CompareCurrent = {
    status: string | null
    jerseyNumber: string | null
    team: string | null
    position: string | null
    eligiblePositions: string[]
    injuryStatus: string | null
    injuryReason: string | null
    injuryExpectedReturn: string | null
    dynastyRank: number | null
    projectionFantasyPoints: number | null
    projectionOpponent: string | null
    projectionDate: string | null
}

const MISSING_CELL: CompareCell = { display: '—', raw: null, partial: false, detail: null }

function missingStatCell(gamesPlayed: number): CompareCell {
    return gamesPlayed > 0
        ? { display: '—', raw: null, partial: true, detail: `in 0 of ${gamesPlayed} games` }
        : MISSING_CELL
}

function fantasyCell(summary: PeriodSummary, gamesPlayed: number): CompareCell {
    if (!summary.hasScoring) {
        return { display: '—', raw: null, partial: false, detail: 'No league scoring' }
    }
    if (summary.fantasyPoints.games === 0) {
        return gamesPlayed > 0
            ? {
                  display: '—',
                  raw: null,
                  partial: true,
                  detail: `missing stats in ${gamesPlayed} of ${gamesPlayed} games`,
              }
            : MISSING_CELL
    }
    const missing = gamesPlayed - summary.fantasyPoints.games
    return {
        display: formatStat(summary.fantasyPoints.average),
        raw: summary.fantasyPoints.average,
        partial: missing > 0,
        detail: missing > 0 ? `missing stats in ${missing} of ${gamesPlayed} games` : null,
    }
}

function normalizeScoring(value: unknown): ScoringSettings | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return Object.fromEntries(
        Object.entries(value).filter(
            (entry): entry is [string, number] =>
                typeof entry[1] === 'number' && Number.isFinite(entry[1]),
        ),
    )
}

function isNumber(value: number | null | undefined): value is number {
    return value != null && Number.isFinite(value)
}

function numeric(
    games: CompareGame[],
    pick: (game: CompareGame) => number | null | undefined,
): NumericAggregate {
    let total = 0
    let count = 0
    for (const game of games) {
        const value = pick(game)
        if (isNumber(value)) {
            total += value
            count += 1
        }
    }
    return { total, games: count, average: count > 0 ? total / count : null }
}

function percentage(
    games: CompareGame[],
    pick: (game: CompareGame) => { made: number; attempts: number } | null,
): PercentageAggregate {
    let made = 0
    let attempts = 0
    let count = 0
    for (const game of games) {
        const row = pick(game)
        if (!row) continue
        made += row.made
        attempts += row.attempts
        count += 1
    }
    return { made, attempts, games: count, value: attempts > 0 ? made / attempts : null }
}

function teamFor(game: CompareGame): string | null {
    if (game.isHome === true) return game.homeTeam
    if (game.isHome === false) return game.awayTeam
    return null
}

function fantasyPointValue(game: CompareGame, scoring: ScoringSettings | null): number | null {
    if (!scoring) return null
    const used = [
        [scoring.points, game.points],
        [scoring.rebounds, game.rebounds],
        [scoring.assists, game.assists],
        [scoring.steals, game.steals],
        [scoring.blocks, game.blocks],
        [scoring.turnovers, game.turnovers],
        [scoring.three_pointers_made, game.threePointersMade],
        [scoring.field_goals_made, game.fieldGoalsMade],
        [scoring.field_goals_attempted, game.fieldGoalsAttempted],
        [scoring.free_throws_made, game.freeThrowsMade],
        [scoring.free_throws_attempted, game.freeThrowsAttempted],
    ]
    if (used.some(([weight, value]) => (weight ?? 0) !== 0 && value == null)) return null
    const value = calculateFantasyPoints(
        snakeToStatLine({
            points: game.points,
            rebounds: game.rebounds,
            assists: game.assists,
            steals: game.steals,
            blocks: game.blocks,
            turnovers: game.turnovers,
            three_pointers_made: game.threePointersMade,
            field_goals_made: game.fieldGoalsMade,
            field_goals_attempted: game.fieldGoalsAttempted,
            free_throws_made: game.freeThrowsMade,
            free_throws_attempted: game.freeThrowsAttempted,
            double_double: game.doubleDouble,
            triple_double: game.tripleDouble,
            did_not_play: game.didNotPlay,
        }),
        scoring,
    )
    return Number.isFinite(value) ? value : null
}

export function buildPeriodSummary(
    games: CompareGame[],
    scoringValue: unknown,
): PeriodSummary {
    const scoring = normalizeScoring(scoringValue)
    const hasScoring = scoring != null && Object.keys(scoring).length > 0
    const finalGames = games.filter((game) => game.gameFinal)
    const played = finalGames.filter((game) => !game.didNotPlay)
    const teams = [...new Set(finalGames.map(teamFor).filter((team): team is string => Boolean(team)))].sort()
    return {
        gamesPlayed: played.length,
        gamesStarted: played.filter((game) => game.started).length,
        gamesInSpan: finalGames.length,
        hasScoring,
        dnpGames: finalGames.filter((game) => game.didNotPlay).length,
        teams,
        minutes: numeric(played, (game) => game.minutesPlayed),
        points: numeric(played, (game) => game.points),
        rebounds: numeric(played, (game) => game.rebounds),
        offensiveRebounds: numeric(played, (game) => game.offensiveRebounds),
        defensiveRebounds: numeric(played, (game) => game.defensiveRebounds),
        assists: numeric(played, (game) => game.assists),
        steals: numeric(played, (game) => game.steals),
        blocks: numeric(played, (game) => game.blocks),
        turnovers: numeric(played, (game) => game.turnovers),
        personalFouls: numeric(played, (game) => game.personalFouls),
        fieldGoalsMade: numeric(played, (game) => game.fieldGoalsMade),
        fieldGoalsAttempted: numeric(played, (game) => game.fieldGoalsAttempted),
        threePointersMade: numeric(played, (game) => game.threePointersMade),
        threePointersAttempted: numeric(played, (game) => game.threePointersAttempted),
        freeThrowsMade: numeric(played, (game) => game.freeThrowsMade),
        freeThrowsAttempted: numeric(played, (game) => game.freeThrowsAttempted),
        plusMinus: numeric(played, (game) => game.plusMinus),
        fantasyPoints: numeric(played, (game) =>
            hasScoring ? fantasyPointValue(game, scoring) : null,
        ),
        twoPointersMade: numeric(played, (game) =>
            isNumber(game.fieldGoalsMade) && isNumber(game.threePointersMade)
                ? game.fieldGoalsMade - game.threePointersMade
                : null,
        ),
        twoPointersAttempted: numeric(played, (game) =>
            isNumber(game.fieldGoalsAttempted) && isNumber(game.threePointersAttempted)
                ? game.fieldGoalsAttempted - game.threePointersAttempted
                : null,
        ),
        doubleDoubles: played.filter((game) => game.doubleDouble).length,
        tripleDoubles: played.filter((game) => game.tripleDouble).length,
        fg: percentage(played, (game) =>
            isNumber(game.fieldGoalsMade) && isNumber(game.fieldGoalsAttempted)
                ? { made: game.fieldGoalsMade, attempts: game.fieldGoalsAttempted }
                : null,
        ),
        twoPoint: percentage(played, (game) =>
            isNumber(game.fieldGoalsMade) &&
            isNumber(game.fieldGoalsAttempted) &&
            isNumber(game.threePointersMade) &&
            isNumber(game.threePointersAttempted)
                ? {
                      made: game.fieldGoalsMade - game.threePointersMade,
                      attempts: game.fieldGoalsAttempted - game.threePointersAttempted,
                  }
                : null,
        ),
        threePoint: percentage(played, (game) =>
            isNumber(game.threePointersMade) && isNumber(game.threePointersAttempted)
                ? { made: game.threePointersMade, attempts: game.threePointersAttempted }
                : null,
        ),
        freeThrow: percentage(played, (game) =>
            isNumber(game.freeThrowsMade) && isNumber(game.freeThrowsAttempted)
                ? { made: game.freeThrowsMade, attempts: game.freeThrowsAttempted }
                : null,
        ),
        efg: percentage(played, (game) =>
            isNumber(game.fieldGoalsMade) &&
            isNumber(game.threePointersMade) &&
            isNumber(game.fieldGoalsAttempted)
                ? {
                      made: game.fieldGoalsMade + 0.5 * game.threePointersMade,
                      attempts: game.fieldGoalsAttempted,
                  }
                : null,
        ),
        ts: percentage(played, (game) =>
            isNumber(game.points) &&
            isNumber(game.fieldGoalsAttempted) &&
            isNumber(game.freeThrowsAttempted)
                ? {
                      made: game.points,
                      attempts: 2 * (game.fieldGoalsAttempted + 0.44 * game.freeThrowsAttempted),
                  }
                : null,
        ),
    }
}

function hasCoverageForSpan(resolved: ResolvedPeriod, ctx: PeriodContext): boolean {
    if (resolved.seasonYear != null) {
        const coverage = ctx.coverage[resolved.seasonYear]
        if (coverage) return coverage.recordedGames > 0
        return ctx.seasonsWithRecords.includes(resolved.seasonYear)
    }
    if (!resolved.start || !resolved.end) return ctx.seasonsWithRecords.length > 0
    return Object.values(ctx.coverage).some(
        (season) =>
            season.recordedGames > 0 &&
            Boolean(season.firstRecorded && season.lastRecorded) &&
            season.firstRecorded! <= resolved.end! &&
            season.lastRecorded! >= resolved.start!,
    )
}

function gamesInPeriod(games: CompareGame[], resolved: ResolvedPeriod): CompareGame[] {
    if (resolved.seasonYear != null) {
        return games.filter((game) => game.seasonYear === resolved.seasonYear)
    }
    if (resolved.start && resolved.end) {
        return games.filter(
            (game) => game.gameDate >= resolved.start! && game.gameDate <= resolved.end!,
        )
    }
    return games
}

export function buildCompareColumn(
    period: ComparePeriod,
    ctx: PeriodContext & { games: CompareGame[]; scoring: unknown },
): CompareColumn {
    const resolved = resolvePeriod(period, ctx)
    if (resolved.state !== 'ok') {
        return {
            resolved,
            state: resolved.state,
            note: resolved.message,
            detail: resolved.detail,
            gamesPlayed: 0,
            gamesInSpan: 0,
            firstGameDate: null,
            lastGameDate: null,
            span: spanDescription(
                resolved,
                null,
                null,
                0,
                ctx.currentSeasonYear,
                resolved.state,
            ),
            summary: null,
        }
    }
    const selected = gamesInPeriod(ctx.games, resolved)
    const summary = buildPeriodSummary(selected, ctx.scoring)
    const played = selected.filter((game) => !game.didNotPlay && game.gameFinal)
    const firstGameDate =
        played.length > 0 ? played.map((game) => game.gameDate).sort()[0] : null
    const lastGameDate =
        played.length > 0 ? played.map((game) => game.gameDate).sort().at(-1) ?? null : null
    if (played.length === 0) {
        const hasRecords = hasCoverageForSpan(resolved, ctx)
        const state = hasRecords ? 'no-games' : 'no-records'
        return {
            resolved,
            state,
            note: hasRecords
                ? 'No games in this span'
                : (resolved.message ?? `Pancake has no records for ${resolved.label}`),
            detail: resolved.detail,
            gamesPlayed: 0,
            gamesInSpan: selected.filter((game) => game.gameFinal).length,
            firstGameDate: null,
            lastGameDate: null,
            span: spanDescription(
                resolved,
                null,
                null,
                0,
                ctx.currentSeasonYear,
                state,
            ),
            summary,
        }
    }
    return {
        resolved,
        state: resolved.coverageNote ? 'partial' : 'ok',
        note: resolved.coverageNote,
        detail: resolved.detail,
        gamesPlayed: played.length,
        gamesInSpan: selected.filter((game) => game.gameFinal).length,
        firstGameDate,
        lastGameDate,
        span: spanDescription(
            resolved,
            firstGameDate,
            lastGameDate,
            played.length,
            ctx.currentSeasonYear,
            resolved.coverageNote ? 'partial' : 'ok',
        ),
        summary,
    }
}

function decimalCell(
    value: NumericAggregate,
    gamesPlayed: number,
    format: 'decimal' | 'integer' = 'decimal',
): CompareCell {
    if (value.games === 0 || value.average == null) return missingStatCell(gamesPlayed)
    const partial = value.games < gamesPlayed
    return {
        display: format === 'integer' ? String(Math.round(value.average)) : formatStat(value.average),
        raw: value.average,
        partial,
        detail: partial ? `in ${value.games} of ${gamesPlayed} games` : null,
    }
}

function totalCell(value: NumericAggregate, gamesPlayed: number): CompareCell {
    if (value.games === 0) return missingStatCell(gamesPlayed)
    const partial = value.games < gamesPlayed
    return {
        display: String(Math.round(value.total)),
        raw: value.total,
        partial,
        detail: partial ? `in ${value.games} of ${gamesPlayed} games` : null,
    }
}

function percentCell(value: PercentageAggregate, gamesPlayed: number): CompareCell {
    if (value.games === 0) return missingStatCell(gamesPlayed)
    const partial = value.games < gamesPlayed
    if (value.attempts === 0) {
        return {
            display: '—',
            raw: null,
            partial,
            detail: partial ? `0 attempts, in ${value.games} of ${gamesPlayed} games` : '0 attempts',
        }
    }
    return {
        display: `${formatStat((value.value ?? 0) * 100)}%`,
        raw: value.value,
        partial,
        detail: partial ? `in ${value.games} of ${gamesPlayed} games` : null,
    }
}

function madeAttemptedCell(value: PercentageAggregate, gamesPlayed: number): CompareCell {
    if (value.games === 0) return missingStatCell(gamesPlayed)
    const partial = value.games < gamesPlayed
    return {
        display: `${formatStat(value.made / value.games)}-${formatStat(value.attempts / value.games)}`,
        raw: value.made / value.games,
        partial,
        detail: partial ? `in ${value.games} of ${gamesPlayed} games` : null,
    }
}

function buildPeriodGroups(a: CompareColumn, b: CompareColumn): CompareGroup[] {
    const sa = a.summary
    const sb = b.summary
    const gpA = a.gamesPlayed
    const gpB = b.gamesPlayed
    const row = (
        key: string,
        label: string,
        title: string,
        better: 'higher' | 'lower' | null,
        format: CompareFormat,
        cell: (summary: PeriodSummary, games: number) => CompareCell,
    ): CompareRow => ({
        key,
        label,
        title,
        better,
        format,
        a: sa ? cell(sa, gpA) : MISSING_CELL,
        b: sb ? cell(sb, gpB) : MISSING_CELL,
    })
    const perGame: CompareRow[] = [
        row('FP', 'FP', 'Fantasy points', 'higher', 'decimal', (s, gp) => fantasyCell(s, gp)),
        row('GP', 'GP', 'Games played', 'higher', 'integer', (s, gp) => ({
            display: String(gp),
            raw: gp,
            partial: false,
            detail: null,
        })),
        row('GS', 'GS', 'Games started', 'higher', 'integer', (s) => ({
            display: String(s.gamesStarted),
            raw: s.gamesStarted,
            partial: false,
            detail: null,
        })),
        row('MIN', 'MIN', 'Minutes', 'higher', 'decimal', (s, gp) => decimalCell(s.minutes, gp)),
        row('PTS', 'PTS', 'Points', 'higher', 'decimal', (s, gp) => decimalCell(s.points, gp)),
        row('REB', 'REB', 'Rebounds', 'higher', 'decimal', (s, gp) => decimalCell(s.rebounds, gp)),
        row('AST', 'AST', 'Assists', 'higher', 'decimal', (s, gp) => decimalCell(s.assists, gp)),
        row('STL', 'STL', 'Steals', 'higher', 'decimal', (s, gp) => decimalCell(s.steals, gp)),
        row('BLK', 'BLK', 'Blocks', 'higher', 'decimal', (s, gp) => decimalCell(s.blocks, gp)),
        row('3PM', '3PM', 'Three-pointers made', 'higher', 'decimal', (s, gp) =>
            decimalCell(s.threePointersMade, gp),
        ),
        row('TO', 'TO', 'Turnovers', 'lower', 'decimal', (s, gp) => decimalCell(s.turnovers, gp)),
        row('FG%', 'FG%', 'Field goal percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.fg, gp),
        ),
        row('FT%', 'FT%', 'Free throw percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.freeThrow, gp),
        ),
    ]
    const shooting: CompareRow[] = [
        row('FGM-FGA', 'FGM-FGA', 'Field goals made-attempted', 'higher', 'decimal', (s, gp) =>
            madeAttemptedCell(s.fg, gp),
        ),
        row('SH-FG%', 'FG%', 'Field goal percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.fg, gp),
        ),
        row('2PM-2PA', '2PM-2PA', 'Two-pointers made-attempted', 'higher', 'decimal', (s, gp) =>
            madeAttemptedCell(s.twoPoint, gp),
        ),
        row('2P%', '2P%', 'Two-point percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.twoPoint, gp),
        ),
        row('3PM-3PA', '3PM-3PA', 'Three-pointers made-attempted', 'higher', 'decimal', (s, gp) =>
            madeAttemptedCell(s.threePoint, gp),
        ),
        row('3P%', '3P%', 'Three-point percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.threePoint, gp),
        ),
        row('FTM-FTA', 'FTM-FTA', 'Free throws made-attempted', 'higher', 'decimal', (s, gp) =>
            madeAttemptedCell(s.freeThrow, gp),
        ),
        row('SH-FT%', 'FT%', 'Free throw percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.freeThrow, gp),
        ),
        row('eFG%', 'eFG%', 'Effective field goal percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.efg, gp),
        ),
        row('TS%', 'TS%', 'True shooting percentage', 'higher', 'percent', (s, gp) =>
            percentCell(s.ts, gp),
        ),
    ]
    const more: CompareRow[] = [
        row('OREB', 'OREB', 'Offensive rebounds', 'higher', 'decimal', (s, gp) =>
            decimalCell(s.offensiveRebounds, gp),
        ),
        row('DREB', 'DREB', 'Defensive rebounds', 'higher', 'decimal', (s, gp) =>
            decimalCell(s.defensiveRebounds, gp),
        ),
        row('PF', 'PF', 'Personal fouls', 'lower', 'decimal', (s, gp) =>
            decimalCell(s.personalFouls, gp),
        ),
        row('+/-', '+/−', 'Plus-minus', 'higher', 'decimal', (s, gp) =>
            decimalCell(s.plusMinus, gp),
        ),
        row('DD', 'DD', 'Double-doubles', 'higher', 'integer', (s) => ({
            display: String(s.doubleDoubles),
            raw: s.doubleDoubles,
            partial: false,
            detail: null,
        })),
        row('TD', 'TD', 'Triple-doubles', 'higher', 'integer', (s) => ({
            display: String(s.tripleDoubles),
            raw: s.tripleDoubles,
            partial: false,
            detail: null,
        })),
        row('DNP', 'DNP', 'Did not play', null, 'integer', (s) => ({
            display: String(s.dnpGames),
            raw: s.dnpGames,
            partial: false,
            detail: null,
        })),
        {
            key: 'TEAMS',
            label: 'Teams',
            title: 'Teams in period',
            better: null,
            format: 'text',
            a: sa ? { display: sa.teams.join(', ') || '—', raw: null, partial: false, detail: null } : MISSING_CELL,
            b: sb ? { display: sb.teams.join(', ') || '—', raw: null, partial: false, detail: null } : MISSING_CELL,
        },
    ]
    const totals: CompareRow[] = [
        {
            key: 'TOTAL:GP',
            label: 'GP',
            title: 'Games played',
            better: 'higher',
            format: 'integer',
            a: sa ? { display: String(gpA), raw: gpA, partial: false, detail: null } : MISSING_CELL,
            b: sb ? { display: String(gpB), raw: gpB, partial: false, detail: null } : MISSING_CELL,
        },
        row('TOTAL:MIN', 'MIN', 'Minutes', 'higher', 'integer', (s, gp) => totalCell(s.minutes, gp)),
        row('TOTAL:PTS', 'PTS', 'Points', 'higher', 'integer', (s, gp) => totalCell(s.points, gp)),
        row('TOTAL:REB', 'REB', 'Rebounds', 'higher', 'integer', (s, gp) => totalCell(s.rebounds, gp)),
        row('TOTAL:OREB', 'OREB', 'Offensive rebounds', 'higher', 'integer', (s, gp) =>
            totalCell(s.offensiveRebounds, gp),
        ),
        row('TOTAL:DREB', 'DREB', 'Defensive rebounds', 'higher', 'integer', (s, gp) =>
            totalCell(s.defensiveRebounds, gp),
        ),
        row('TOTAL:AST', 'AST', 'Assists', 'higher', 'integer', (s, gp) => totalCell(s.assists, gp)),
        row('TOTAL:STL', 'STL', 'Steals', 'higher', 'integer', (s, gp) => totalCell(s.steals, gp)),
        row('TOTAL:BLK', 'BLK', 'Blocks', 'higher', 'integer', (s, gp) => totalCell(s.blocks, gp)),
        row('TOTAL:TO', 'TO', 'Turnovers', 'lower', 'integer', (s, gp) => totalCell(s.turnovers, gp)),
        row('TOTAL:PF', 'PF', 'Personal fouls', 'lower', 'integer', (s, gp) =>
            totalCell(s.personalFouls, gp),
        ),
        row('TOTAL:3PM', '3PM', 'Three-pointers made', 'higher', 'integer', (s, gp) =>
            totalCell(s.threePointersMade, gp),
        ),
        row('TOTAL:3PA', '3PA', 'Three-pointers attempted', 'higher', 'integer', (s, gp) =>
            totalCell(s.threePointersAttempted, gp),
        ),
        row('TOTAL:2PM', '2PM', 'Two-pointers made', 'higher', 'integer', (s, gp) =>
            totalCell(s.twoPointersMade, gp),
        ),
        row('TOTAL:2PA', '2PA', 'Two-pointers attempted', 'higher', 'integer', (s, gp) =>
            totalCell(s.twoPointersAttempted, gp),
        ),
        row('TOTAL:FGM', 'FGM', 'Field goals made', 'higher', 'integer', (s, gp) =>
            totalCell(s.fieldGoalsMade, gp),
        ),
        row('TOTAL:FGA', 'FGA', 'Field goals attempted', 'higher', 'integer', (s, gp) =>
            totalCell(s.fieldGoalsAttempted, gp),
        ),
        row('TOTAL:FTM', 'FTM', 'Free throws made', 'higher', 'integer', (s, gp) =>
            totalCell(s.freeThrowsMade, gp),
        ),
        row('TOTAL:FTA', 'FTA', 'Free throws attempted', 'higher', 'integer', (s, gp) =>
            totalCell(s.freeThrowsAttempted, gp),
        ),
        row('TOTAL:+/-', '+/−', 'Plus-minus', 'higher', 'integer', (s, gp) =>
            totalCell(s.plusMinus, gp),
        ),
        row('TOTAL:DD', 'DD', 'Double-doubles', 'higher', 'integer', (s) => ({
            display: String(s.doubleDoubles),
            raw: s.doubleDoubles,
            partial: false,
            detail: null,
        })),
        row('TOTAL:TD', 'TD', 'Triple-doubles', 'higher', 'integer', (s) => ({
            display: String(s.tripleDoubles),
            raw: s.tripleDoubles,
            partial: false,
            detail: null,
        })),
    ]
    return [
        { key: 'perGame', label: 'Per game', detail: null, rows: perGame },
        { key: 'shooting', label: 'Shooting', detail: null, rows: shooting },
        { key: 'more', label: 'Rebounds, fouls, +/− & games', detail: null, rows: more },
        { key: 'totals', label: 'Totals', detail: null, rows: totals },
    ]
}

function ageOn(birthdate: string | null, today: string): number | null {
    if (!birthdate) return null
    const [birthYear, birthMonth, birthDay] = birthdate.split('-').map(Number)
    const [year, month, day] = today.split('-').map(Number)
    let age = year - birthYear
    if (month < birthMonth || (month === birthMonth && day < birthDay)) age -= 1
    return age
}

function formatHeight(inches: number | null): string {
    if (inches == null) return '—'
    const feet = Math.floor(inches / 12)
    return `${feet}' ${inches % 12}"`
}

function formatDraft(
    bio: Pick<CompareBio, 'draftStatus' | 'draftYear' | 'draftRound' | 'draftOverallPick'> | null,
): string {
    if (!bio) return '—'
    if (bio.draftStatus === 'undrafted') return 'Undrafted'
    if (bio.draftYear == null) return '—'
    const parts = [String(bio.draftYear)]
    if (bio.draftRound != null) parts.push(`R${bio.draftRound}`)
    if (bio.draftOverallPick != null) parts.push(`Pick ${bio.draftOverallPick}`)
    return parts.join(' · ')
}

function formatExperience(yearsExp: number | null): string {
    if (yearsExp == null) return '—'
    if (yearsExp === 0) return 'Rookie'
    return `${yearsExp} season${yearsExp === 1 ? '' : 's'}`
}

export function buildBioRows(
    bioA: CompareBio | null,
    bioB: CompareBio | null,
    today: string,
): CompareRow[] {
    const row = (
        key: string,
        label: string,
        title: string,
        a: CompareCell,
        b: CompareCell,
    ): CompareRow => ({ key, label, title, better: null, format: 'text', a, b })
    const ageCell = (bio: CompareBio | null): CompareCell => {
        const age = ageOn(bio?.birthdate ?? null, today)
        return {
            display: age == null ? '—' : String(age),
            raw: null,
            partial: false,
            detail: bio?.birthdate ? `Born ${formatShortDate(bio.birthdate, true)}` : null,
        }
    }
    const plain = (value: string | null): CompareCell => ({
        display: value ?? '—',
        raw: null,
        partial: false,
        detail: null,
    })
    return [
        row('BIO:AGE', 'Age', 'Age', ageCell(bioA), ageCell(bioB)),
        row(
            'BIO:HEIGHT',
            'Height',
            'Height',
            plain(formatHeight(bioA?.heightInches ?? null)),
            plain(formatHeight(bioB?.heightInches ?? null)),
        ),
        row(
            'BIO:WEIGHT',
            'Weight',
            'Weight',
            plain(bioA?.weightLb == null ? '—' : `${bioA.weightLb} lb`),
            plain(bioB?.weightLb == null ? '—' : `${bioB.weightLb} lb`),
        ),
        row('BIO:DRAFT', 'Draft', 'Draft', plain(formatDraft(bioA)), plain(formatDraft(bioB))),
        row(
            'BIO:EXP',
            'Experience',
            'Experience',
            plain(formatExperience(bioA?.yearsExp ?? null)),
            plain(formatExperience(bioB?.yearsExp ?? null)),
        ),
        row(
            'BIO:GP',
            'Career games',
            'NBA career games',
            plain(
                bioA?.careerRegularSeasonGames == null
                    ? '—'
                    : String(bioA.careerRegularSeasonGames),
            ),
            plain(
                bioB?.careerRegularSeasonGames == null
                    ? '—'
                    : String(bioB.careerRegularSeasonGames),
            ),
        ),
    ]
}

function currentSnapshot(bio: CompareBio | null, current: CompareCurrent | null): CompareCurrent {
    return {
        status: current?.status ?? bio?.status ?? null,
        jerseyNumber: current?.jerseyNumber ?? bio?.jerseyNumber ?? null,
        team: current?.team ?? bio?.team ?? null,
        position: current?.position ?? bio?.position ?? null,
        eligiblePositions: current?.eligiblePositions ?? bio?.eligiblePositions ?? [],
        injuryStatus: current?.injuryStatus ?? bio?.injuryStatus ?? null,
        injuryReason: current?.injuryReason ?? bio?.injuryReason ?? null,
        injuryExpectedReturn: current?.injuryExpectedReturn ?? bio?.injuryExpectedReturn ?? null,
        dynastyRank: current?.dynastyRank ?? bio?.dynastyRank ?? null,
        projectionFantasyPoints: current?.projectionFantasyPoints ?? null,
        projectionOpponent: current?.projectionOpponent ?? null,
        projectionDate: current?.projectionDate ?? null,
    }
}

export function buildCurrentRows(
    bioA: CompareBio | null,
    bioB: CompareBio | null,
    currentA: CompareCurrent | null,
    currentB: CompareCurrent | null,
): CompareRow[] {
    const a = currentSnapshot(bioA, currentA)
    const b = currentSnapshot(bioB, currentB)
    const row = (
        key: string,
        label: string,
        title: string,
        left: CompareCell,
        right: CompareCell,
    ): CompareRow => ({ key, label, title, better: null, format: 'text', a: left, b: right })
    const plain = (value: string | null): CompareCell => ({
        display: value ?? '—',
        raw: null,
        partial: false,
        detail: null,
    })
    const known = (value: string | null): string | null => {
        const text = value?.trim()
        if (!text || text.toLowerCase() === 'unknown') return null
        return text
    }
    const injury = (value: CompareCurrent): CompareCell => {
        const injuryStatus = known(value.injuryStatus)
        const active = (value.status ?? '').trim().toLowerCase() === 'active'
        const detail =
            [known(value.injuryReason), known(value.injuryExpectedReturn)]
                .filter(Boolean)
                .join(' · ') || null
        return {
            display: injuryStatus ?? (active ? 'Healthy' : '—'),
            raw: null,
            partial: false,
            detail,
        }
    }
    const projection = (value: CompareCurrent): CompareCell => ({
        display:
            value.projectionFantasyPoints == null
                ? '—'
                : `${formatStat(value.projectionFantasyPoints)} FP`,
        raw: value.projectionFantasyPoints,
        partial: false,
        detail:
            [value.projectionOpponent, value.projectionDate].filter(Boolean).join(' · ') || null,
    })
    return [
        row('CUR:TEAM', 'Team', 'Current team', plain(a.team), plain(b.team)),
        row(
            'CUR:POS',
            'Position',
            'Position',
            plain(a.position ?? a.eligiblePositions[0] ?? null),
            plain(b.position ?? b.eligiblePositions[0] ?? null),
        ),
        row('CUR:JERSEY', 'Jersey', 'Jersey number', plain(a.jerseyNumber), plain(b.jerseyNumber)),
        row('CUR:INJURY', 'Injury', 'Injury status', injury(a), injury(b)),
        row(
            'CUR:RANK',
            'Dynasty rank',
            'Dynasty rank',
            plain(a.dynastyRank == null ? '—' : `#${a.dynastyRank}`),
            plain(b.dynastyRank == null ? '—' : `#${b.dynastyRank}`),
        ),
        row(
            'CUR:PROJ',
            'Next projection',
            'Next-game projection',
            projection(a),
            projection(b),
        ),
    ]
}

export function buildCompareGroups(
    a: CompareColumn,
    b: CompareColumn,
    bioA: CompareBio | null,
    bioB: CompareBio | null,
    currentA: CompareCurrent | null,
    currentB: CompareCurrent | null,
    today: string,
): CompareGroup[] {
    return [
        ...buildPeriodGroups(a, b),
        {
            key: 'current',
            label: 'Current',
            detail: 'Today',
            rows: buildCurrentRows(bioA, bioB, currentA, currentB),
        },
        { key: 'bio', label: 'Bio', detail: 'Today', rows: buildBioRows(bioA, bioB, today) },
    ]
}

export type ColumnCoverage = { span: string; detail: string | null; note: string | null }

export type CompareCoverage = {
    shared: { span: string | null; detail: string | null; note: string | null }
    a: ColumnCoverage
    b: ColumnCoverage
}

function sameText(a: string | null, b: string | null): string | null {
    return a && a === b ? a : null
}

function playerNote(column: CompareColumn): boolean {
    return (
        column.state === 'unknown-rookie' ||
        (column.state === 'no-records' && column.resolved.period.kind === 'all')
    )
}

export function compareCoverage(a: CompareColumn, b: CompareColumn): CompareCoverage {
    const span = sameText(a.span.label, b.span.label)
    const detail = sameText(a.detail, b.detail)
    const note = playerNote(a) || playerNote(b) ? null : sameText(a.note, b.note)
    const column = (c: CompareColumn): ColumnCoverage => ({
        span: span ? c.span.facts : spanText(c.span),
        detail: detail ? null : c.detail,
        note: note ? null : c.note,
    })
    return { shared: { span, detail, note }, a: column(a), b: column(b) }
}

export function compareRowLeader(row: CompareRow): 'a' | 'b' | 'tie' | null {
    if (!row.better || row.a.raw == null || row.b.raw == null) return null
    const round = (value: number) =>
        row.format === 'integer'
            ? Math.round(value)
            : row.format === 'percent'
              ? Math.round(value * 1000) / 10
              : Math.round(value * 10) / 10
    const left = round(row.a.raw)
    const right = round(row.b.raw)
    if (left === right) return 'tie'
    const aLeads = row.better === 'higher' ? left > right : left < right
    return aLeads ? 'a' : 'b'
}

export function summarizeLeaders(
    rows: CompareRow[],
    nameA: string,
    nameB: string,
): string {
    let aLeads = 0
    let bLeads = 0
    let even = 0
    for (const row of rows) {
        const leader = compareRowLeader(row)
        if (leader === 'a') aLeads += 1
        else if (leader === 'b') bLeads += 1
        else if (leader === 'tie') even += 1
    }
    return `${nameA} leads ${aLeads} · ${nameB} leads ${bLeads} · ${even} even`
}
