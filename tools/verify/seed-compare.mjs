#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2] ?? '')
const flag = (name, fallback) => {
    const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : fallback
}
const nameA = flag('a', 'E2E Player010')
const nameB = flag('b', 'E2E Player011')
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
  'today', to_char(now() AT TIME ZONE league.timezone, 'YYYY-MM-DD'))
FROM public.leagues league
JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
WHERE league.id = ${q(fixture.leagueId)};`)
assert.ok(ctx, 'Fixture league and current season must exist')

const players = json(`
SELECT coalesce(json_agg(json_build_object(
  'playerId', player.id,
  'playerName', player.display_name,
  'dynastyRank', player.dynasty_rank)), '[]'::json)
FROM public.players player
WHERE player.display_name IN (${q(nameA)}, ${q(nameB)});`)
assert.equal(players.length, 2, `Players ${nameA} and ${nameB} must exist`)
const playerA = players.find((player) => player.playerName === nameA)
const playerB = players.find((player) => player.playerName === nameB)
assert.ok(playerA && playerB, `Players ${nameA} and ${nameB} must resolve`)
const noStatsName = fixture.noStatsPlayerName
assert.ok(noStatsName, 'fixture.json must record noStatsPlayerName')
assert.ok(![nameA, nameB].includes(noStatsName), 'No-stats player must differ from compare players')

const weeks = json(`
SELECT json_agg(json_build_object(
  'weekNumber', week.week_number,
  'gameDate', to_char(week.week_start, 'YYYY-MM-DD')) ORDER BY week.week_number)
FROM (
  SELECT week_number, week_start FROM public.season_weeks
  WHERE season_year = ${ctx.seasonYear}
  ORDER BY week_number
  LIMIT 3
) week;`)
assert.ok(weeks?.length >= 3, `Season ${ctx.seasonYear} needs three season_weeks`)

const extra = json(`
SELECT json_build_object(
  'a', (SELECT count(*) FROM public.player_game_stats stat
    JOIN public.nba_games game ON game.id = stat.game_id
    WHERE stat.player_id = ${q(playerA.playerId)} AND stat.season_year = ${ctx.seasonYear}
      AND game.nba_game_id NOT LIKE 'verify-compare-%'),
  'b', (SELECT count(*) FROM public.player_game_stats stat
    JOIN public.nba_games game ON game.id = stat.game_id
    WHERE stat.player_id = ${q(playerB.playerId)} AND stat.season_year = ${ctx.seasonYear}
      AND game.nba_game_id NOT LIKE 'verify-compare-%'));`)
assert.equal(Number(extra.a), 0, `${nameA} must not have other ${ctx.seasonYear} game stats`)
assert.equal(Number(extra.b), 0, `${nameB} must not have other ${ctx.seasonYear} game stats`)

const noStats = json(`
SELECT json_build_object(
  'playerId', player.id,
  'playerName', player.display_name,
  'dynastyRank', player.dynasty_rank,
  'games', (SELECT count(*) FROM public.player_game_stats stat WHERE stat.player_id = player.id))
FROM public.players player
WHERE player.display_name = ${q(noStatsName)};`)
assert.ok(noStats, `${noStatsName} must exist as fixture noStatsPlayerName`)
assert.equal(Number(noStats.games), 0, `${noStatsName} must have no game stats`)

const shapes = [
    {
        key: 'a',
        player: playerA,
        dynastyRank: 12,
        games: [
            {
                points: 25,
                rebounds: 7,
                assists: 5,
                steals: 2,
                blocks: 0,
                turnovers: 3,
                threePointersMade: 3,
                minutes: 34,
                fieldGoalsMade: 9,
                fieldGoalsAttempted: 16,
                threePointersAttempted: 8,
                freeThrowsMade: 4,
                freeThrowsAttempted: 5,
            },
            {
                points: 18,
                rebounds: 9,
                assists: 3,
                steals: 0,
                blocks: 0,
                turnovers: 2,
                threePointersMade: 1,
                minutes: 31,
                fieldGoalsMade: 7,
                fieldGoalsAttempted: 13,
                threePointersAttempted: 4,
                freeThrowsMade: 3,
                freeThrowsAttempted: 4,
            },
            {
                points: 30,
                rebounds: 4,
                assists: 8,
                steals: 1,
                blocks: 0,
                turnovers: 4,
                threePointersMade: 4,
                minutes: 36.5,
                fieldGoalsMade: 11,
                fieldGoalsAttempted: 18,
                threePointersAttempted: 9,
                freeThrowsMade: 4,
                freeThrowsAttempted: 5,
            },
        ],
    },
    {
        key: 'b',
        player: playerB,
        dynastyRank: 27,
        games: [
            {
                points: 14,
                rebounds: 11,
                assists: 2,
                steals: 1,
                blocks: 2,
                turnovers: 1,
                threePointersMade: 0,
                minutes: 28,
                fieldGoalsMade: 5,
                fieldGoalsAttempted: 11,
                threePointersAttempted: 0,
                freeThrowsMade: 4,
                freeThrowsAttempted: 4,
            },
            {
                points: 21,
                rebounds: 12,
                assists: 1,
                steals: 1,
                blocks: 3,
                turnovers: 2,
                threePointersMade: 0,
                minutes: 30,
                fieldGoalsMade: 9,
                fieldGoalsAttempted: 17,
                threePointersAttempted: 0,
                freeThrowsMade: 3,
                freeThrowsAttempted: 4,
            },
        ],
    },
]
for (const line of shapes.flatMap((shape) => shape.games)) {
    assert.equal(
        2 * line.fieldGoalsMade + line.threePointersMade + line.freeThrowsMade,
        line.points,
        'Field goals and free throws must match points',
    )
    assert.ok(
        line.fieldGoalsAttempted >= line.fieldGoalsMade &&
            line.threePointersAttempted >= line.threePointersMade &&
            line.freeThrowsAttempted >= line.freeThrowsMade,
        'Attempts must cover makes',
    )
}

const gameRows = []
const statRows = []
for (const shape of shapes) {
    shape.games.forEach((line, index) => {
        const week = weeks[index]
        const gameId = `verify-compare-${shape.key}-${index + 1}`
        gameRows.push(
            `(${q(gameId)}, ${ctx.seasonYear}, ${week.weekNumber}, ${q(week.gameDate)}::date, 'ATL', 'DAL', 'Final', 112, 108)`,
        )
        statRows.push(
            `(${q(shape.player.playerId)}, (SELECT id FROM public.nba_games WHERE nba_game_id = ${q(gameId)}), ${q(week.gameDate)}::date, ${ctx.seasonYear}, ${week.weekNumber}, ${line.minutes}, ${line.points}, ${line.rebounds}, ${line.assists}, ${line.steals}, ${line.blocks}, ${line.turnovers}, ${line.fieldGoalsMade}, ${line.fieldGoalsAttempted}, ${line.threePointersMade}, ${line.threePointersAttempted}, ${line.freeThrowsMade}, ${line.freeThrowsAttempted}, false)`,
        )
    })
}

sql(`BEGIN;
DELETE FROM public.player_game_stats WHERE game_id IN (SELECT id FROM public.nba_games WHERE nba_game_id LIKE 'verify-compare-%');
DELETE FROM public.nba_games WHERE nba_game_id LIKE 'verify-compare-%';
INSERT INTO public.nba_games(nba_game_id, season_year, week_number, game_date, home_team, away_team, status, home_score, away_score)
  VALUES ${gameRows.join(',\n    ')};
INSERT INTO public.player_game_stats(player_id, game_id, game_date, season_year, week_number, minutes_played, points, rebounds, assists, steals, blocks, turnovers, field_goals_made, field_goals_attempted, three_pointers_made, three_pointers_attempted, free_throws_made, free_throws_attempted, did_not_play)
  VALUES ${statRows.join(',\n    ')};
UPDATE public.players SET dynasty_rank = 12, dynasty_rank_source = 'hashtagbasketball.com', dynasty_rank_fetched_at = now() WHERE id = ${q(playerA.playerId)};
UPDATE public.players SET dynasty_rank = 27, dynasty_rank_source = 'hashtagbasketball.com', dynasty_rank_fetched_at = now() WHERE id = ${q(playerB.playerId)};
UPDATE public.players SET dynasty_rank = NULL, dynasty_rank_source = NULL, dynasty_rank_fetched_at = NULL WHERE id = ${q(noStats.playerId)};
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

const metrics = [
    'points',
    'rebounds',
    'assists',
    'steals',
    'blocks',
    'turnovers',
    'threePointersMade',
    'minutes',
]
const averageKeys = {
    points: 'avg_points',
    rebounds: 'avg_rebounds',
    assists: 'avg_assists',
    steals: 'avg_steals',
    blocks: 'avg_blocks',
    turnovers: 'avg_turnovers',
    threePointersMade: 'avg_three_pointers_made',
    minutes: 'avg_minutes_played',
}
const stored = json(`
SELECT json_agg(json_build_object(
  'playerId', average.player_id,
  'avg_fantasy_points', average.avg_fantasy_points,
  'averages', average.averages) ORDER BY average.player_id)
FROM public.player_season_averages average
WHERE average.league_id = ${q(ctx.leagueId)} AND average.season_year = ${ctx.seasonYear}
  AND average.player_id IN (${q(playerA.playerId)}, ${q(playerB.playerId)});`)
assert.equal(stored?.length, 2, 'Both compare players need stored season averages')

const result = {
    leagueId: ctx.leagueId,
    seasonId: ctx.seasonId,
    seasonYear: ctx.seasonYear,
    players: shapes.map((shape) => {
        const expectedAverages = { games: shape.games.length }
        for (const metric of metrics) {
            const total = shape.games.reduce((sum, game) => sum + game[metric], 0)
            expectedAverages[metric] = Math.round((total / shape.games.length) * 10) / 10
        }
        const row = stored.find((item) => item.playerId === shape.player.playerId)
        assert.ok(row, `${shape.player.playerName} must have a stored average row`)
        assert.equal(
            Number(row.averages.games_played),
            shape.games.length,
            `${shape.player.playerName} stored games must match seeded games`,
        )
        for (const metric of metrics) {
            const storedMetric = averageKeys[metric]
            assert.equal(
                Math.round(Number(row.averages[storedMetric]) * 10) / 10,
                expectedAverages[metric],
                `${shape.player.playerName} stored ${storedMetric} must match seeded games`,
            )
        }
        return {
            key: shape.key,
            playerId: shape.player.playerId,
            playerName: shape.player.playerName,
            games: shape.games.length,
            gameIds: shape.games.map((_, index) => `verify-compare-${shape.key}-${index + 1}`),
            dynastyRank: shape.dynastyRank,
            expectedAverages,
            stored: { avg_fantasy_points: row.avg_fantasy_points, averages: row.averages },
        }
    }),
    noStatsPlayer: {
        playerId: noStats.playerId,
        playerName: noStats.playerName,
        games: 0,
        dynastyRank: null,
    },
}
await writeFile(path.join(dir, 'compare-fixture.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
