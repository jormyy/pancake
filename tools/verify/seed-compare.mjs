#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { calculateFantasyPoints, snakeToStatLine } from '@pancake/core'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2] ?? '')
const flag = (name, fallback) => {
    const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : fallback
}
const nameA = flag('a', 'Shai Gilgeous-Alexander')
const nameB = flag('b', 'Nickeil Alexander-Walker')
assert.notEqual(nameA, nameB, '--a and --b must name different players')

const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt, 'Seed a ready run before cleanup')
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_DB_URL).hostname))
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))

const q = (value) => `'${String(value).replaceAll("'", "''")}'`
const sql = (statement) =>
    execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], {
        input: statement,
        encoding: 'utf8',
    }).trim()
const json = (statement) => JSON.parse(sql(statement))

const ctx = json(`
SELECT json_build_object(
  'leagueId', league.id,
  'seasonId', season.id,
  'seasonYear', season.season_year,
  'today', to_char(now() AT TIME ZONE league.timezone, 'YYYY-MM-DD'),
  'scoring', league.scoring_settings)
FROM public.leagues league
JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
WHERE league.id = ${q(fixture.leagueId)};`)
assert.ok(ctx, 'Fixture league and current season must exist')
const seasonYear = Number(ctx.seasonYear)
const previousSeasonYear = seasonYear - 1
const noRecordsSeasonYear = seasonYear - 2
const leagueMember = json(`
SELECT json_build_object('memberId', member.id)
FROM public.league_members member
WHERE member.id = ${q(fixture.memberId)} AND member.league_id = ${q(ctx.leagueId)};`)
assert.ok(leagueMember, 'Fixture member must belong to the fixture league')
const previousSeason = json(`
SELECT json_build_object('seasonId', season.id)
FROM public.league_seasons season
WHERE season.league_id = ${q(ctx.leagueId)} AND season.season_year = ${previousSeasonYear};`)
assert.ok(previousSeason, 'Previous fixture league season must exist')

const splitName = (name) => {
    const parts = name.trim().split(/\s+/)
    return [parts[0] ?? name, parts.slice(1).join(' ') || 'Player']
}
const upsertSeedPlayer = (sportsdataId, name, fields) => {
    const [firstName, lastName] = splitName(name)
    const columns = Object.keys(fields)
    const values = columns.map((column) => fields[column])
    const updates = columns.map((column) => `${column} = EXCLUDED.${column}`)
    return json(`INSERT INTO public.players(sportsdata_id, first_name, last_name${columns.length ? `, ${columns.join(', ')}` : ''})
      VALUES (${q(sportsdataId)}, ${q(firstName)}, ${q(lastName)}${values.length ? `, ${values.join(', ')}` : ''})
      ON CONFLICT (sportsdata_id) DO UPDATE SET first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name${updates.length ? `, ${updates.join(', ')}` : ''}
      RETURNING json_build_object('playerId', id, 'playerName', display_name);`)
}
const playerA = {
    sportsdataId: 'verify-compare-a',
    ...upsertSeedPlayer('verify-compare-a', nameA, {
        status: q('Active'),
        birthdate: q('1998-07-12'),
        height_inches: 78,
        weight_lb: 195,
        draft_status: q('drafted'),
        draft_year: seasonYear - 3,
        draft_round: 1,
        draft_overall_pick: 3,
        years_exp: 2,
        career_regular_season_games: 120,
        nba_team: q('ATL'),
        position: q('SG'),
        eligible_positions: `ARRAY['SG','SF']`,
        jersey_number: q('11'),
        injury_status: q('Healthy'),
        injury_reason: q(''),
        injury_expected_return: q(''),
        dynasty_rank: 12,
        dynasty_rank_source: q('hashtagbasketball.com'),
        dynasty_rank_fetched_at: 'now()',
    }),
}
const playerB = {
    sportsdataId: 'verify-compare-b',
    ...upsertSeedPlayer('verify-compare-b', nameB, {
        status: q('Active'),
        birthdate: q('1999-09-02'),
        height_inches: 79,
        weight_lb: 205,
        draft_status: q('undrafted'),
        draft_year: 'NULL',
        draft_round: 'NULL',
        draft_overall_pick: 'NULL',
        years_exp: 2,
        career_regular_season_games: 88,
        nba_team: q('DAL'),
        position: q('PF'),
        eligible_positions: `ARRAY['PF','C']`,
        jersey_number: q('23'),
        injury_status: q('Out'),
        injury_reason: q('Ankle'),
        injury_expected_return: q('Dec 20'),
        dynasty_rank: 27,
        dynasty_rank_source: q('hashtagbasketball.com'),
        dynasty_rank_fetched_at: 'now()',
    }),
}
const noStatsName = fixture.noStatsPlayerName
assert.ok(noStatsName, 'fixture.json must record noStatsPlayerName')
assert.ok(![playerA.playerId, playerB.playerId].includes(fixture.noStatsPlayerId), 'No-stats player must differ')

const noStats = json(`
SELECT json_build_object(
  'playerId', player.id,
  'playerName', player.display_name,
  'games', (SELECT count(*) FROM public.player_game_stats stat WHERE stat.player_id = player.id))
FROM public.players player
WHERE player.id = ${q(fixture.noStatsPlayerId)};`)
assert.ok(noStats, `${noStatsName} must exist`)
assert.equal(Number(noStats.games), 0, `${noStatsName} must have no game stats`)

const addDays = (date, days) => {
    const [year, month, day] = date.split('-').map(Number)
    const value = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000)
    return value.toISOString().slice(0, 10)
}

const currentGames = [
    { date: addDays(ctx.today, -14), opponent: 'BOS', isHome: true, minutes: 34, points: 25, rebounds: 7, offensiveRebounds: 2, defensiveRebounds: 5, assists: 5, steals: 2, blocks: 0, turnovers: 3, personalFouls: 2, fieldGoalsMade: 9, fieldGoalsAttempted: 16, threePointersMade: 3, threePointersAttempted: 8, freeThrowsMade: 4, freeThrowsAttempted: 5, plusMinus: 8, doubleDouble: false, tripleDouble: false },
    { date: addDays(ctx.today, -7), opponent: 'NYK', isHome: false, minutes: 31, points: 18, rebounds: 9, offensiveRebounds: 1, defensiveRebounds: 8, assists: 3, steals: 0, blocks: 0, turnovers: 2, personalFouls: 3, fieldGoalsMade: 7, fieldGoalsAttempted: 13, threePointersMade: 1, threePointersAttempted: 4, freeThrowsMade: 3, freeThrowsAttempted: 4, plusMinus: 2, doubleDouble: false, tripleDouble: false },
    { date: addDays(ctx.today, -1), opponent: 'MIA', isHome: true, minutes: 36.5, points: 0, rebounds: 4, offensiveRebounds: 0, defensiveRebounds: 4, assists: 8, steals: null, blocks: 0, turnovers: 4, personalFouls: 1, fieldGoalsMade: 0, fieldGoalsAttempted: 6, threePointersMade: 0, threePointersAttempted: 3, freeThrowsMade: 0, freeThrowsAttempted: 0, plusMinus: -5, doubleDouble: false, tripleDouble: false },
]
const previousGames = [
    { date: `${previousSeasonYear - 1}-11-15`, opponent: 'BOS', isHome: true, minutes: 33, points: 22, rebounds: 6, offensiveRebounds: 1, defensiveRebounds: 5, assists: 4, steals: 1, blocks: 1, turnovers: 2, personalFouls: 2, fieldGoalsMade: 8, fieldGoalsAttempted: 15, threePointersMade: 2, threePointersAttempted: 6, freeThrowsMade: 4, freeThrowsAttempted: 4, plusMinus: 6, doubleDouble: false, tripleDouble: false },
    { date: `${previousSeasonYear - 1}-12-15`, opponent: 'PHX', isHome: false, minutes: 35, points: 30, rebounds: 8, offensiveRebounds: 2, defensiveRebounds: 6, assists: 6, steals: 2, blocks: 0, turnovers: 3, personalFouls: 1, fieldGoalsMade: 11, fieldGoalsAttempted: 18, threePointersMade: 4, threePointersAttempted: 9, freeThrowsMade: 4, freeThrowsAttempted: 5, plusMinus: 10, doubleDouble: true, tripleDouble: false },
    { date: `${previousSeasonYear}-01-15`, opponent: 'LAL', isHome: true, minutes: 30, points: 14, rebounds: 5, offensiveRebounds: 0, defensiveRebounds: 5, assists: 3, steals: 1, blocks: 0, turnovers: 1, personalFouls: 4, fieldGoalsMade: 5, fieldGoalsAttempted: 12, threePointersMade: 1, threePointersAttempted: 5, freeThrowsMade: 3, freeThrowsAttempted: 4, plusMinus: -2, doubleDouble: false, tripleDouble: false },
]
const bCurrentGames = [
    { date: addDays(ctx.today, -12), opponent: 'DEN', isHome: true, minutes: 28, points: 14, rebounds: 11, offensiveRebounds: 3, defensiveRebounds: 8, assists: 2, steals: 1, blocks: 2, turnovers: 1, personalFouls: 3, fieldGoalsMade: 5, fieldGoalsAttempted: 11, threePointersMade: 0, threePointersAttempted: 0, freeThrowsMade: 4, freeThrowsAttempted: 4, plusMinus: 6, doubleDouble: true, tripleDouble: false },
    { date: addDays(ctx.today, -3), opponent: 'UTA', isHome: false, minutes: 30, points: 21, rebounds: 12, offensiveRebounds: 4, defensiveRebounds: 8, assists: 1, steals: 1, blocks: 3, turnovers: 2, personalFouls: 2, fieldGoalsMade: 9, fieldGoalsAttempted: 17, threePointersMade: 0, threePointersAttempted: 0, freeThrowsMade: 3, freeThrowsAttempted: 4, plusMinus: 4, doubleDouble: true, tripleDouble: false },
]
const bPreviousGames = [
    { date: `${previousSeasonYear - 1}-11-20`, opponent: 'SAC', isHome: true, minutes: 29, points: 16, rebounds: 10, offensiveRebounds: 3, defensiveRebounds: 7, assists: 2, steals: 0, blocks: 1, turnovers: 2, personalFouls: 3, fieldGoalsMade: 6, fieldGoalsAttempted: 12, threePointersMade: 1, threePointersAttempted: 3, freeThrowsMade: 3, freeThrowsAttempted: 4, plusMinus: 5, doubleDouble: true, tripleDouble: false },
    { date: `${previousSeasonYear - 1}-12-20`, opponent: 'MIN', isHome: false, minutes: 32, points: 26, rebounds: 13, offensiveRebounds: 4, defensiveRebounds: 9, assists: 3, steals: 1, blocks: 2, turnovers: 1, personalFouls: 2, fieldGoalsMade: 10, fieldGoalsAttempted: 19, threePointersMade: 3, threePointersAttempted: 6, freeThrowsMade: 3, freeThrowsAttempted: 4, plusMinus: 8, doubleDouble: true, tripleDouble: false },
    { date: `${previousSeasonYear}-02-10`, opponent: 'POR', isHome: true, minutes: 26, points: 12, rebounds: 8, offensiveRebounds: 2, defensiveRebounds: 6, assists: 2, steals: 1, blocks: 1, turnovers: 2, personalFouls: 4, fieldGoalsMade: 4, fieldGoalsAttempted: 10, threePointersMade: 0, threePointersAttempted: 2, freeThrowsMade: 4, freeThrowsAttempted: 4, plusMinus: 1, doubleDouble: false, tripleDouble: false },
]

for (const line of [...currentGames, ...previousGames, ...bCurrentGames, ...bPreviousGames]) {
    assert.equal(
        2 * line.fieldGoalsMade + line.threePointersMade + line.freeThrowsMade,
        line.points,
        'Field goals and free throws must match points',
    )
    assert.ok(line.fieldGoalsAttempted >= line.fieldGoalsMade, 'Field goal attempts must cover makes')
    assert.ok(line.threePointersAttempted >= line.threePointersMade, 'Three-point attempts must cover makes')
    assert.ok(line.freeThrowsAttempted >= line.freeThrowsMade, 'Free throw attempts must cover makes')
    assert.equal(line.rebounds, line.offensiveRebounds + line.defensiveRebounds, 'Rebounds must split')
}

let gameCounter = 0
const nextGameId = (year) => `002${String(year % 100).padStart(2, '0')}${String(++gameCounter).padStart(5, '0')}`

const teamGames = [
    ...currentGames.map((line, index) => ({ key: 's', index, seasonYear, team: 'ATL', line, gameId: nextGameId(seasonYear) })),
    ...previousGames.map((line, index) => ({ key: 'p', index, seasonYear: previousSeasonYear, team: 'ATL', line, gameId: nextGameId(previousSeasonYear) })),
    ...bCurrentGames.map((line, index) => ({ key: 'bs', index, seasonYear, team: 'DAL', line, gameId: nextGameId(seasonYear) })),
    ...bPreviousGames.map((line, index) => ({ key: 'bp', index, seasonYear: previousSeasonYear, team: 'DAL', line, gameId: nextGameId(previousSeasonYear) })),
]

const gameRows = []
const statRows = []
const seededGameIds = []
for (const entry of teamGames) {
    const { line, team, seasonYear: year, key, index, gameId } = entry
    seededGameIds.push(gameId)
    const homeTeam = line.isHome ? team : line.opponent
    const awayTeam = line.isHome ? line.opponent : team
    gameRows.push(
        `(${q(`verify-compare-${gameId}`)}, ${q(gameId)}, ${year}, ${index + 1}, ${q(line.date)}::date, ${q(homeTeam)}, ${q(awayTeam)}, 'Final', 110, 105)`,
    )
    const playerId = key.startsWith('b') ? playerB.playerId : playerA.playerId
    const value = (item) => (item == null ? 'NULL' : item)
    statRows.push(
        `(${q(playerId)}, (SELECT id FROM public.nba_games WHERE nba_game_id = ${q(gameId)}), ${q(line.date)}::date, ${year}, ${index + 1}, ${value(line.minutes)}, ${value(line.points)}, ${value(line.rebounds)}, ${value(line.offensiveRebounds)}, ${value(line.defensiveRebounds)}, ${value(line.assists)}, ${value(line.steals)}, ${value(line.blocks)}, ${value(line.turnovers)}, ${value(line.personalFouls)}, ${value(line.fieldGoalsMade)}, ${value(line.fieldGoalsAttempted)}, ${value(line.threePointersMade)}, ${value(line.threePointersAttempted)}, ${value(line.freeThrowsMade)}, ${value(line.freeThrowsAttempted)}, ${value(line.plusMinus)}, ${line.doubleDouble}, ${line.tripleDouble}, ${line.isHome}, false)`,
    )
}

const scheduledRows = []
const scheduledDates = [5, 10, 15, 20].map((offset) => addDays(ctx.today, offset))
for (const [index, date] of scheduledDates.entries()) {
    const gameId = nextGameId(seasonYear)
    seededGameIds.push(gameId)
    scheduledRows.push(
        `(${q(`verify-compare-${gameId}`)}, ${q(gameId)}, ${seasonYear}, ${index + 1}, ${q(date)}::date, 'ATL', 'BOS', 'Scheduled', 0, 0)`,
    )
}
const noRecordDates = [`${noRecordsSeasonYear - 1}-11-10`, `${noRecordsSeasonYear - 1}-12-10`, `${noRecordsSeasonYear}-01-10`, `${noRecordsSeasonYear}-02-10`]
for (const [index, date] of noRecordDates.entries()) {
    const gameId = nextGameId(noRecordsSeasonYear)
    seededGameIds.push(gameId)
    scheduledRows.push(
        `(${q(`verify-compare-${gameId}`)}, ${q(gameId)}, ${noRecordsSeasonYear}, ${index + 1}, ${q(date)}::date, 'ATL', 'BOS', 'Scheduled', 0, 0)`,
    )
}

const startedDates = {
    [seasonYear]: new Set(),
    [previousSeasonYear]: new Set(),
}
const seasonWeeks = json(`
SELECT COALESCE(json_agg(json_build_object('seasonYear', season_year, 'weekStart', week_start, 'weekEnd', week_end)), '[]'::json)
FROM public.season_weeks
WHERE season_year IN (${seasonYear}, ${previousSeasonYear});`)
const inSeason = (year, date) =>
    seasonWeeks.some((week) => week.seasonYear === year && week.weekStart <= date && week.weekEnd >= date)
const lineupRows = []
let benchRows = 0
for (const [key, seasonId] of [['s', ctx.seasonId], ['p', previousSeason.seasonId]]) {
    const eligible = teamGames.filter((entry) => entry.key === key && inSeason(entry.seasonYear, entry.line.date))
    const starters = eligible.slice(-(eligible.length >= 3 ? 2 : Math.max(1, eligible.length - 1)))
    const bench = eligible.length >= 2 ? eligible.find((entry) => !starters.includes(entry)) : null
    for (const entry of starters) {
        startedDates[entry.seasonYear].add(entry.line.date)
        lineupRows.push(
            `(${q(ctx.leagueId)}, ${q(seasonId)}, ${q(leagueMember.memberId)}, ${q(playerA.playerId)}, ${q(entry.line.date)}::date, 'SG')`,
        )
    }
    if (bench && !starters.includes(bench)) {
        benchRows += 1
        lineupRows.push(
            `(${q(ctx.leagueId)}, ${q(seasonId)}, ${q(leagueMember.memberId)}, ${q(playerA.playerId)}, ${q(bench.line.date)}::date, 'BE')`,
        )
    }
}
assert.ok(startedDates[seasonYear].size + startedDates[previousSeasonYear].size > 0, 'Player 1 must have a starter-slot lineup row')
assert.ok(benchRows > 0, 'Player 1 must have a bench lineup row')

const seededGameList = seededGameIds.map(q).join(', ')
sql(`BEGIN;
SELECT private.correct_lineup_history(true);
DELETE FROM public.weekly_lineups WHERE league_id = ${q(ctx.leagueId)}
   AND player_id IN (${q(playerA.playerId)}, ${q(playerB.playerId)});
DELETE FROM public.player_game_stats WHERE player_id IN (${q(playerA.playerId)}, ${q(playerB.playerId)})
   OR game_id IN (SELECT id FROM public.nba_games WHERE nba_game_id IN (${seededGameList}) OR sportsdata_game_id LIKE 'verify-compare-%' OR sportsdata_game_id LIKE 'vc-%');
DELETE FROM public.nba_games WHERE nba_game_id IN (${seededGameList}) OR sportsdata_game_id LIKE 'verify-compare-%' OR sportsdata_game_id LIKE 'vc-%';
INSERT INTO public.nba_games(sportsdata_game_id, nba_game_id, season_year, week_number, game_date, home_team, away_team, status, home_score, away_score)
  VALUES ${[...gameRows, ...scheduledRows].join(',\n    ')};
INSERT INTO public.player_game_stats(player_id, game_id, game_date, season_year, week_number, minutes_played, points, rebounds, offensive_rebounds, defensive_rebounds, assists, steals, blocks, turnovers, personal_fouls, field_goals_made, field_goals_attempted, three_pointers_made, three_pointers_attempted, free_throws_made, free_throws_attempted, plus_minus, double_double, triple_double, is_home, did_not_play)
  VALUES ${statRows.join(',\n    ')};
INSERT INTO public.weekly_lineups(league_id, league_season_id, member_id, player_id, game_date, slot_type)
  VALUES ${lineupRows.join(',\n    ')};
INSERT INTO private.screen_average_dirty(league_season_id, player_id)
  VALUES (${q(ctx.seasonId)}, ${q(playerA.playerId)}), (${q(ctx.seasonId)}, ${q(playerB.playerId)})
  ON CONFLICT DO NOTHING;
COMMIT;`)

const refreshed = execFileSync(
    'psql',
    [
        env.SUPABASE_DB_URL,
        '-XqAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `SELECT private.refresh_player_averages('${ctx.leagueId}', '${ctx.seasonId}', (SELECT version FROM private.screen_refresh_queue WHERE league_season_id = '${ctx.seasonId}'));`,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
).trim()
assert.equal(refreshed, 't', 'Player averages must refresh')

const fieldStats = [
    ['points', 'points'],
    ['rebounds', 'rebounds'],
    ['offensiveRebounds', 'offensive_rebounds'],
    ['defensiveRebounds', 'defensive_rebounds'],
    ['assists', 'assists'],
    ['steals', 'steals'],
    ['blocks', 'blocks'],
    ['turnovers', 'turnovers'],
    ['personalFouls', 'personal_fouls'],
    ['minutes', 'minutes_played'],
    ['threePointersMade', 'three_pointers_made'],
    ['fieldGoalsMade', 'field_goals_made'],
    ['fieldGoalsAttempted', 'field_goals_attempted'],
    ['freeThrowsMade', 'free_throws_made'],
    ['freeThrowsAttempted', 'free_throws_attempted'],
    ['plusMinus', 'plus_minus'],
]
const round = (value) => (value == null ? null : Math.round(value * 1000) / 1000)
const scoring = typeof ctx.scoring === 'object' && ctx.scoring ? ctx.scoring : {}
const hasScoring = Object.keys(scoring).length > 0

function summarize(games) {
    const played = games.filter((game) => !game.didNotPlay && game.gameFinal)
    const aggregates = {}
    for (const [name] of fieldStats) {
        const values = played.map((game) => game[name]).filter((value) => value != null)
        const total = values.reduce((sum, value) => sum + value, 0)
        aggregates[name] = {
            total,
            games: values.length,
            average: values.length ? round(total / values.length) : null,
        }
    }
    const percent = (madeName, attemptName) => {
        const rows = played.filter((game) => game[madeName] != null && game[attemptName] != null)
        const made = rows.reduce((sum, game) => sum + game[madeName], 0)
        const attempts = rows.reduce((sum, game) => sum + game[attemptName], 0)
        return { made, attempts, games: rows.length, value: attempts > 0 ? round(made / attempts) : null }
    }
    const twoMade = played.filter((game) => game.fieldGoalsMade != null && game.threePointersMade != null).map((game) => game.fieldGoalsMade - game.threePointersMade)
    const twoAttempts = played.filter((game) => game.fieldGoalsAttempted != null && game.threePointersAttempted != null).map((game) => game.fieldGoalsAttempted - game.threePointersAttempted)
    const fantasy = hasScoring ? played
        .map((game) => {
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
            return calculateFantasyPoints(snakeToStatLine({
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
            }), scoring)
        })
        .filter((value) => value != null) : []
    const fantasyTotal = fantasy.reduce((sum, value) => sum + value, 0)
    return {
        hasScoring,
        gamesPlayed: played.length,
        gamesStarted: played.filter((game) => game.started).length,
        gamesInSpan: games.length,
        totals: Object.fromEntries(fieldStats.map(([name]) => [name, aggregates[name].total])),
        averages: Object.fromEntries(fieldStats.map(([name]) => [name, aggregates[name].average])),
        gamesRecorded: Object.fromEntries(fieldStats.map(([name]) => [name, aggregates[name].games])),
        percentages: {
            fg: percent('fieldGoalsMade', 'fieldGoalsAttempted'),
            twoPoint: { made: twoMade.reduce((sum, value) => sum + value, 0), attempts: twoAttempts.reduce((sum, value) => sum + value, 0), games: Math.min(twoMade.length, twoAttempts.length), value: twoAttempts.reduce((sum, value) => sum + value, 0) > 0 ? round(twoMade.reduce((sum, value) => sum + value, 0) / twoAttempts.reduce((sum, value) => sum + value, 0)) : null },
            threePoint: percent('threePointersMade', 'threePointersAttempted'),
            freeThrow: percent('freeThrowsMade', 'freeThrowsAttempted'),
            efg: (() => {
                const rows = played.filter((game) => game.fieldGoalsMade != null && game.threePointersMade != null && game.fieldGoalsAttempted != null)
                const made = rows.reduce((sum, game) => sum + game.fieldGoalsMade + 0.5 * game.threePointersMade, 0)
                const attempts = rows.reduce((sum, game) => sum + game.fieldGoalsAttempted, 0)
                return { made: round(made), attempts, games: rows.length, value: attempts > 0 ? round(made / attempts) : null }
            })(),
            ts: (() => {
                const rows = played.filter((game) => game.points != null && game.fieldGoalsAttempted != null && game.freeThrowsAttempted != null)
                const made = rows.reduce((sum, game) => sum + game.points, 0)
                const attempts = rows.reduce((sum, game) => sum + 2 * (game.fieldGoalsAttempted + 0.44 * game.freeThrowsAttempted), 0)
                return { made: round(made), attempts: round(attempts), games: rows.length, value: attempts > 0 ? round(made / attempts) : null }
            })(),
        },
        fantasyPoints: {
            total: round(fantasyTotal),
            games: fantasy.length,
            average: fantasy.length ? round(fantasyTotal / fantasy.length) : null,
        },
        partial: Object.fromEntries(fieldStats.filter(([name]) => aggregates[name].games < played.length).map(([name]) => [name, `in ${aggregates[name].games} of ${played.length} games`])),
    }
}

const gameModel = (line, gameId, year, starts) => ({
    ...line,
    key: gameId,
    seasonYear: year,
    gameFinal: true,
    didNotPlay: false,
    started: starts.has(line.date),
})
const gamesA = {
    [seasonYear]: teamGames.filter((entry) => entry.key === 's').map((entry) => gameModel(entry.line, entry.gameId, entry.seasonYear, startedDates[seasonYear])),
    [previousSeasonYear]: teamGames.filter((entry) => entry.key === 'p').map((entry) => gameModel(entry.line, entry.gameId, entry.seasonYear, startedDates[previousSeasonYear])),
}
const gamesB = {
    [seasonYear]: teamGames.filter((entry) => entry.key === 'bs').map((entry) => gameModel(entry.line, entry.gameId, entry.seasonYear, new Set())),
    [previousSeasonYear]: teamGames.filter((entry) => entry.key === 'bp').map((entry) => gameModel(entry.line, entry.gameId, entry.seasonYear, new Set())),
}
const customFrom = `${previousSeasonYear - 1}-12-01`
const customTo = ctx.today
const inCustom = (games) => games.filter((game) => game.date >= customFrom && game.date <= customTo)

const result = {
    leagueId: ctx.leagueId,
    seasonId: ctx.seasonId,
    seasonYear,
    previousSeasonYear,
    noRecordsSeasonYear,
    today: ctx.today,
    players: [
        {
            key: 'a',
            playerId: playerA.playerId,
            playerName: playerA.playerName,
            team: 'ATL',
            position: 'SG',
            seasons: [
                { seasonYear, games: gamesA[seasonYear].map((game) => game.key), expected: summarize(gamesA[seasonYear]) },
                { seasonYear: previousSeasonYear, games: gamesA[previousSeasonYear].map((game) => game.key), expected: summarize(gamesA[previousSeasonYear]) },
            ],
            allRecords: summarize([...gamesA[seasonYear], ...gamesA[previousSeasonYear]]),
            rookie: { seasonYear: noRecordsSeasonYear, rule: `Draft year ${seasonYear - 3} + 1`, state: 'no-records', message: `Pancake has no records for ${noRecordsSeasonYear - 1}-${String(noRecordsSeasonYear % 100).padStart(2, '0')}` },
        },
        {
            key: 'b',
            playerId: playerB.playerId,
            playerName: playerB.playerName,
            team: 'DAL',
            position: 'PF',
            seasons: [
                { seasonYear, games: gamesB[seasonYear].map((game) => game.key), expected: summarize(gamesB[seasonYear]) },
                { seasonYear: previousSeasonYear, games: gamesB[previousSeasonYear].map((game) => game.key), expected: summarize(gamesB[previousSeasonYear]) },
            ],
            allRecords: summarize([...gamesB[seasonYear], ...gamesB[previousSeasonYear]]),
            rookie: { seasonYear: noRecordsSeasonYear, rule: `Current season ${seasonYear} − 2 years of experience`, state: 'no-records', message: `Pancake has no records for ${noRecordsSeasonYear - 1}-${String(noRecordsSeasonYear % 100).padStart(2, '0')}` },
        },
    ],
    customSpan: {
        from: customFrom,
        to: customTo,
        a: summarize(inCustom([...gamesA[seasonYear], ...gamesA[previousSeasonYear]])),
        b: summarize(inCustom([...gamesB[seasonYear], ...gamesB[previousSeasonYear]])),
    },
    noGamesPlayer: {
        playerId: noStats.playerId,
        playerName: noStats.playerName,
        state: 'no-games',
        message: 'No games in this span',
    },
    urls: {
        sharedCurrent: `/players?section=compare&a=${playerA.playerId}&b=${playerB.playerId}&p=cur`,
        separateRookie: `/players?section=compare&a=${playerA.playerId}&b=${playerB.playerId}&pa=rook&pb=rook`,
        customCrossSeason: `/players?section=compare&a=${playerA.playerId}&b=${playerB.playerId}&p=c${customFrom}:${customTo}`,
    },
}

await writeFile(path.join(dir, 'compare-fixture.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
