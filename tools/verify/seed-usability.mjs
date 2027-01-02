#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2] ?? '')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt, 'Seed a ready run before cleanup')
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_DB_URL).hostname))
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))

const q = value => `'${String(value).replaceAll("'", "''")}'`
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8' }).trim()
const json = statement => JSON.parse(sql(statement))

const ctx = json(`
SELECT json_build_object(
  'leagueId', league.id,
  'seasonId', season.id,
  'seasonYear', season.season_year,
  'memberId', member.id,
  'teamName', member.team_name,
  'timezone', league.timezone,
  'today', to_char(now() AT TIME ZONE league.timezone, 'YYYY-MM-DD'),
  'laToday', to_char(now() AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM-DD'))
FROM public.leagues league
JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
JOIN public.league_members member ON member.league_id = league.id AND member.id = ${q(fixture.memberId)}
WHERE league.id = ${q(fixture.leagueId)};`)
assert.ok(ctx, 'Fixture league, current season, and signed-in member must exist')

const [laYear, laMonth, laDay] = ctx.laToday.split('-').map(Number)
let birthYear = laYear - 26
if (laMonth === 2 && laDay === 29) while (!((birthYear % 4 === 0 && birthYear % 100 !== 0) || birthYear % 400 === 0)) birthYear -= 1
const birthday = {
  today: ctx.laToday,
  monthDay: `${String(laMonth).padStart(2, '0')}-${String(laDay).padStart(2, '0')}`,
  age: laYear - birthYear,
  birthdate: `${birthYear}-${String(laMonth).padStart(2, '0')}-${String(laDay).padStart(2, '0')}`,
}

const rostered = json(`
SELECT json_build_object('playerId', player.id, 'playerName', player.display_name, 'nbaId', player.nba_id)
FROM public.roster_players roster
JOIN public.players player ON player.id = roster.player_id
WHERE roster.league_id = ${q(ctx.leagueId)} AND roster.league_season_id = ${q(ctx.seasonId)}
  AND roster.member_id = ${q(ctx.memberId)} AND NOT roster.is_on_ir AND NOT roster.is_on_taxi
ORDER BY player.id LIMIT 1;`)
assert.ok(rostered, 'Signed-in member needs an active roster player')

const nonRostered = json(`
WITH prior AS (
  SELECT id FROM public.players
  WHERE sportsdata_id LIKE 'verify-usability-news-%' OR sportsdata_id LIKE 'verify-usability-claim-%'
), eligible AS (
  SELECT player.id, player.display_name FROM public.players player
  WHERE NOT EXISTS (
    SELECT 1 FROM public.roster_players roster
    WHERE roster.league_id = ${q(ctx.leagueId)} AND roster.league_season_id = ${q(ctx.seasonId)}
      AND roster.player_id = player.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.waiver_claims claim
      WHERE claim.league_id = ${q(ctx.leagueId)} AND claim.status = 'pending' AND claim.player_id = player.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.trade_items item JOIN public.trades trade ON trade.id = item.trade_id
      WHERE trade.league_id = ${q(ctx.leagueId)} AND trade.status IN ('pending', 'accepted') AND item.player_id = player.id)
    AND player.id NOT IN (SELECT id FROM prior)
  ORDER BY player.id LIMIT 3
)
SELECT json_agg(json_build_object('playerId', id, 'playerName', display_name) ORDER BY id) FROM eligible;`)
assert.ok(nonRostered?.length >= 3, 'Signed-in league needs three unrostered players for news and claims')
const otherPlayer = nonRostered[0]
const succeededPlayer = nonRostered[1]
const failedPlayer = nonRostered[2]

const nbaTarget = '1628983'
const nba = json(`
WITH target AS (
  SELECT player.id,
    (player.nba_id IS NULL OR player.nba_id !~ '^[0-9]{3,10}$' OR player.nba_id = '999000001') AS needs_real_id
  FROM public.players player
  WHERE player.id = ${q(rostered.playerId)}
), free AS (
  SELECT NOT EXISTS (
    SELECT 1 FROM public.players other
    WHERE other.id <> ${q(rostered.playerId)} AND other.nba_id = ${q(nbaTarget)}) AS available
)
SELECT json_build_object('update', target.needs_real_id AND free.available)
FROM target, free;`)
if (nba.update) {
  sql(`UPDATE public.players SET nba_id = ${q(nbaTarget)} WHERE id = ${q(rostered.playerId)};`)
  rostered.nbaId = nbaTarget
}

const dates = json(`
SELECT json_build_object(
  'newsPublishedAt', json_build_array(
    to_json((${q(ctx.today)}::date - 1 + time '16:00') AT TIME ZONE ${q(ctx.timezone)}),
    to_json((${q(ctx.today)}::date - 3 + time '16:00') AT TIME ZONE ${q(ctx.timezone)}),
    to_json((${q(ctx.today)}::date - 5 + time '16:00') AT TIME ZONE ${q(ctx.timezone)})),
  'submittedSucceeded', to_char(${q(ctx.today)}::date - 6, 'YYYY-MM-DD'),
  'submittedFailed', to_char(${q(ctx.today)}::date - 8, 'YYYY-MM-DD'),
  'succeededProcessDate', to_char(${q(ctx.today)}::date - 2, 'YYYY-MM-DD'),
  'failedProcessDate', to_char(${q(ctx.today)}::date - 1, 'YYYY-MM-DD'),
  'processedAt', to_json((${q(ctx.today)}::date - 2 + time '19:15') AT TIME ZONE ${q(ctx.timezone)}),
  'failedProcessedAt', to_json((${q(ctx.today)}::date - 4 + time '18:30') AT TIME ZONE ${q(ctx.timezone)}),
  'expectedNewsDates', json_build_array(
    to_char(${q(ctx.today)}::date - 1, 'Mon FMDD, YYYY'),
    to_char(${q(ctx.today)}::date - 3, 'Mon FMDD, YYYY'),
    to_char(${q(ctx.today)}::date - 5, 'Mon FMDD, YYYY')),
  'expectedSucceededDate', to_char((${q(ctx.today)}::date - 2), 'Mon FMDD'),
  'expectedFailedDate', to_char((${q(ctx.today)}::date - 4), 'Mon FMDD'))`)
const rankFetchedAt = new Date(Date.now() - 9 * 86400000).toISOString()
const processedAt = dates.processedAt
const failedProcessedAt = dates.failedProcessedAt
sql(`BEGIN;
DELETE FROM public.dynasty_news WHERE source = 'Verify Usability' AND title LIKE 'Verify usability news%';
DELETE FROM public.waiver_claims WHERE league_id = ${q(ctx.leagueId)} AND member_id = ${q(ctx.memberId)}
  AND player_id IN (${q(succeededPlayer.playerId)}, ${q(failedPlayer.playerId)});
UPDATE public.players SET birthdate = ${q(birthday.birthdate)}::date,
  dynasty_rank = 12, dynasty_rank_source = 'hashtagbasketball.com', dynasty_rank_fetched_at = ${q(rankFetchedAt)}::timestamptz
  WHERE id = ${q(rostered.playerId)};
COMMIT;`)

const news = [
  { key: 'rostered', playerId: rostered.playerId, title: 'Verify usability news rostered', publishedAt: dates.newsPublishedAt[0] },
  { key: 'other', playerId: otherPlayer.playerId, title: 'Verify usability news other', publishedAt: dates.newsPublishedAt[1] },
  { key: 'league', playerId: null, title: 'Verify usability news league', publishedAt: dates.newsPublishedAt[2] },
]
for (const item of news) {
  sql(`INSERT INTO public.dynasty_news(title, summary, source, url, published_at, player_id)
    VALUES (${q(item.title)}, 'Verify usability summary.', 'Verify Usability', NULL, ${q(item.publishedAt)}::timestamptz, ${item.playerId ? `${q(item.playerId)}::uuid` : 'NULL'})`)
}

sql(`INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id, priority_at_submission, status, submitted_at, process_date, processed_at, bid_amount, claim_order, failure_reason, drop_player_id)
  VALUES
    (${q(ctx.leagueId)}, ${q(ctx.seasonId)}, ${q(ctx.memberId)}, ${q(succeededPlayer.playerId)}, 4, 'succeeded', ${q(`${dates.submittedSucceeded}T12:00:00Z`)}::timestamptz, ${q(dates.succeededProcessDate)}::date, ${q(processedAt)}::timestamptz, 4, 1, NULL, ${q(otherPlayer.playerId)}),
    (${q(ctx.leagueId)}, ${q(ctx.seasonId)}, ${q(ctx.memberId)}, ${q(failedPlayer.playerId)}, 3, 'failed_priority', ${q(`${dates.submittedFailed}T12:00:00Z`)}::timestamptz, ${q(dates.failedProcessDate)}::date, ${q(failedProcessedAt)}::timestamptz, 2, 2, 'Outbid by a higher priority claim.', NULL)`)

const claims = json(`SELECT coalesce(json_agg(json_build_object(
    'id', claim.id,
    'playerId', claim.player_id,
    'playerName', player.display_name,
    'status', claim.status,
    'processedAt', claim.processed_at,
    'processDate', claim.process_date) ORDER BY claim.claim_order), '[]'::json)
  FROM public.waiver_claims claim JOIN public.players player ON player.id = claim.player_id
  WHERE claim.league_id = ${q(ctx.leagueId)} AND claim.member_id = ${q(ctx.memberId)}
    AND claim.player_id IN (${q(succeededPlayer.playerId)}, ${q(failedPlayer.playerId)})`)

const result = {
  leagueId: ctx.leagueId, seasonId: ctx.seasonId, seasonYear: ctx.seasonYear, memberId: ctx.memberId, timezone: ctx.timezone,
  birthday: { playerId: rostered.playerId, playerName: rostered.playerName, nbaId: rostered.nbaId, birthdate: birthday.birthdate, today: birthday.today, monthDay: birthday.monthDay, expectedSummary: `Turns ${birthday.age} today` },
  rank: { playerId: rostered.playerId, playerName: rostered.playerName, dynastyRank: 12, source: 'hashtagbasketball.com', fetchedAt: rankFetchedAt },
  news: news.map((item, index) => ({ ...item, expectedDate: dates.expectedNewsDates[index] })),
  droppedPlayer: otherPlayer,
  claims: claims.map(claim => ({ ...claim, expectedResultDate: claim.status === 'succeeded' ? dates.expectedSucceededDate : dates.expectedFailedDate })),
}
await writeFile(path.join(dir, 'usability-fixture.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
