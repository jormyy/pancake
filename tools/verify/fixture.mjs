#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { endOfETDayUTC } from '@pancake/core'
import { ensureSyntheticSeasonWeeks } from '../../tests/e2e/soak-fixtures.mjs'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2])
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
requireLocal(env.E2E_SUPABASE_URL)
requireLocal(env.SUPABASE_DB_URL, 'postgresql:')
const state = JSON.parse(await readFile('tests/e2e-state.json', 'utf8'))
const admin = createClient(env.E2E_SUPABASE_URL, env.E2E_PANCAKE_SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const checked = async operation => { const { data, error } = await operation; if (error) throw new Error(error.message); return data }
const members = await checked(admin.from('league_members').select('id,user_id,team_name').eq('league_id', state.leagueId))
const me = members.find(row => row.user_id === state.users[0].id)
const other = members.find(row => row.user_id === state.users[1].id)
const third = members.find(row => row.user_id === state.users[2].id)
const fourth = members.find(row => row.user_id === state.users[3].id)
const fifth = members.find(row => row.user_id === state.users[4].id)
assert.ok(third && fourth && fifth, 'Trade history fixture requires at least five seeded managers')
assert.ok(state.users[5], 'Trade history fixture requires six seeded users')
const season = await checked(admin.from('league_seasons').select('*').eq('league_id', state.leagueId).eq('is_current', true).single())
const draft = await checked(admin.from('drafts').select('id').eq('league_id', state.leagueId).eq('draft_type', 'auction').single())
await ensureSyntheticSeasonWeeks(admin, season.season_year, 26, 'verification')
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const weeks = await checked(admin.from('season_weeks').select('*').eq('season_year', season.season_year).order('week_number'))
const week = weeks.find(row => row.week_start <= today && row.week_end >= today)
assert.ok(week, 'Fixture requires a current season week')
await checked(admin.from('league_seasons').update({ regular_season_start: weeks[0].week_start, regular_season_end: weeks[18].week_end, playoff_start_week: 20 }).eq('id', season.id))
await checked(admin.from('drafts').update({ status: 'completed', completed_at: new Date().toISOString() }).eq('league_id', state.leagueId).eq('draft_type', 'auction'))
await checked(admin.from('leagues').update({ status: 'active', taxi_slots: 2 }).eq('id', state.leagueId))
const players = await checked(admin.from('players').select('id,display_name,position,nba_team').like('sportsdata_id', 'e2e-player-%').order('sportsdata_id'))
const scope = { league_id: state.leagueId, league_season_id: season.id }
for (const [index, member] of [me, other].entries()) {
  const active = players.slice(index * 20, index * 20 + 14)
  const ir = players[index * 20 + 14]
  const taxi = players[index * 20 + 15]
  await checked(admin.from('players').update({ injury_status: 'Out' }).eq('id', ir.id))
  await checked(admin.from('players').update({ years_exp: 0, career_regular_season_games: 0 }).eq('id', taxi.id))
  await checked(admin.from('roster_players').insert([
    ...active.map(player => ({ ...scope, member_id: member.id, player_id: player.id, acquired_via: 'verification', is_on_ir: false, is_on_taxi: false, taxi_start_season_year: null })),
    { ...scope, member_id: member.id, player_id: ir.id, acquired_via: 'verification', is_on_ir: true, is_on_taxi: false, taxi_start_season_year: null },
  ]))
  const ids = [state.leagueId, season.id, member.id, taxi.id, draft.id]
  for (const id of ids) assert.match(id, /^[a-f0-9-]{36}$/)
  const [leagueId, seasonId, memberId, playerId, draftId] = ids
  execFileSync('psql', [env.SUPABASE_DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', `BEGIN;
    SELECT private.authorize_taxi_acquisition('${leagueId}', '${seasonId}', '${memberId}', '${playerId}', 'draft', '${draftId}');
    INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_taxi)
    VALUES('${leagueId}','${seasonId}','${memberId}','${playerId}','draft',true);
    COMMIT;`], { stdio: ['ignore', 'ignore', 'pipe'] })
  await checked(admin.from('weekly_lineups').insert(['PG', 'SG', 'SF', 'PF', 'C'].map(position => ({ ...scope, member_id: member.id, player_id: active.find(player => player.position === position).id, week_number: week.week_number, game_date: today, slot_type: position }))))
}
await checked(admin.from('matchups').delete().eq('league_id', state.leagueId))
await checked(admin.from('matchups').insert({ ...scope, week_number: week.week_number, home_member_id: me.id, away_member_id: other.id, home_points: 123, away_points: 117 }))
const gameDays = [today, new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10)]
await checked(admin.from('nba_games').insert(gameDays.flatMap((game_date, index) => ['ATL', 'CHI', 'DEN', 'LAL'].map((home_team, i) => ({ season_year: season.season_year, week_number: week.week_number, game_date, home_team, away_team: ['BOS', 'DAL', 'GSW', 'MIA'][i], status: 'Scheduled', game_time: new Date(Date.parse(endOfETDayUTC(game_date)) - 1).toISOString(), nba_game_id: `verify-${index}-${i}` })))))
await checked(admin.rpc('propose_trade_atomic', { p_league_id: state.leagueId, p_league_season_id: season.id, p_proposer_member_id: me.id, p_recipient_member_id: other.id, p_offer_player_ids: [players[0].id], p_request_player_ids: [players[20].id], p_offer_pick_ids: [], p_request_pick_ids: [] }))
const sentTrade = await checked(admin.from('trades').select('id').eq('league_id', state.leagueId).eq('status', 'pending').single())
const completedTradeId = await checked(admin.rpc('propose_trade_atomic', { p_league_id: state.leagueId, p_league_season_id: season.id, p_proposer_member_id: me.id, p_recipient_member_id: other.id, p_offer_player_ids: [players[10].id], p_request_player_ids: [players[30].id], p_offer_pick_ids: [], p_request_pick_ids: [] }))
await checked(admin.from('leagues').update({ trade_veto_mode: 'disabled', waiver_mode: 'faab' }).eq('id', state.leagueId))
await checked(admin.rpc('accept_trade_atomic', { p_trade_id: completedTradeId, p_accepting_member_id: other.id }))
await checked(admin.rpc('process_due_accepted_trades_atomic', { p_limit: 200 }))
const completedTrade = await checked(admin.from('trades').select('id,status').eq('id', completedTradeId).single())
assert.equal(completedTrade.status, 'completed', 'History fixture must complete through the trade rules')
const threeTeamTradeId = randomUUID()
const otherLeagueId = randomUUID()
const otherSeasonId = randomUUID()
const otherFirstId = randomUUID()
const otherSecondId = randomUUID()
const otherTradeId = randomUUID()
execFileSync('psql', [env.SUPABASE_DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
  input: `BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id) VALUES
      ('${completedTradeId}', '${state.leagueId}', 'proposer', '${players[11].id}', '${me.id}', '${other.id}'),
      ('${completedTradeId}', '${state.leagueId}', 'recipient', '${players[31].id}', '${other.id}', '${me.id}');
    UPDATE public.trades SET completed_at = now() - interval '1 day' WHERE id = '${completedTradeId}';
    INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
    VALUES('${threeTeamTradeId}', '${state.leagueId}', '${season.id}', '${me.id}', '${other.id}', 'completed', now(), now());
    INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at) VALUES
      ('${threeTeamTradeId}', '${state.leagueId}', '${me.id}', 0, true, now(), now()),
      ('${threeTeamTradeId}', '${state.leagueId}', '${other.id}', 1, false, now(), now()),
      ('${threeTeamTradeId}', '${state.leagueId}', '${third.id}', 2, false, now(), now());
    INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id) VALUES
      ('${threeTeamTradeId}', '${state.leagueId}', 'proposer', '${players[12].id}', '${me.id}', '${other.id}'),
      ('${threeTeamTradeId}', '${state.leagueId}', 'recipient', '${players[22].id}', '${other.id}', '${third.id}'),
      ('${threeTeamTradeId}', '${state.leagueId}', 'recipient', '${players[32].id}', '${third.id}', '${me.id}');
    INSERT INTO public.trades(league_id, league_season_id, proposer_member_id, recipient_member_id, status)
    SELECT '${state.leagueId}', '${season.id}', '${fourth.id}', '${fifth.id}', state::public.trade_status
    FROM unnest(ARRAY['pending', 'rejected', 'withdrawn', 'vetoed', 'expired']) AS state;
    INSERT INTO public.leagues(id, name, slug, commissioner_id, status)
    VALUES('${otherLeagueId}', 'History Other League', 'history-other-${Date.now()}', '${state.users[4].id}', 'active');
    INSERT INTO public.league_seasons(id, league_id, season_year, is_current)
    VALUES('${otherSeasonId}', '${otherLeagueId}', ${season.season_year}, true);
    INSERT INTO public.league_members(id, league_id, user_id, role, team_name) VALUES
      ('${otherFirstId}', '${otherLeagueId}', '${state.users[4].id}', 'commissioner', 'Other Team 1'),
      ('${otherSecondId}', '${otherLeagueId}', '${state.users[5].id}', 'manager', 'Other Team 2');
    INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
    VALUES('${otherTradeId}', '${otherLeagueId}', '${otherSeasonId}', '${otherFirstId}', '${otherSecondId}', 'completed', now(), now());
    INSERT INTO public.trades(league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, veto_window_expires_at)
    VALUES('${otherLeagueId}', '${otherSeasonId}', '${otherFirstId}', '${otherSecondId}', 'accepted', now(), now() + interval '1 day');
    INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id)
    VALUES('${otherTradeId}', '${otherLeagueId}', 'proposer', '${players[33].id}', '${otherFirstId}', '${otherSecondId}');
    COMMIT;`,
  stdio: ['pipe', 'ignore', 'pipe'],
})
const receivedTradeId = await checked(admin.rpc('propose_trade_atomic', { p_league_id: state.leagueId, p_league_season_id: season.id, p_proposer_member_id: other.id, p_recipient_member_id: me.id, p_offer_player_ids: [players[21].id], p_request_player_ids: [players[1].id], p_offer_pick_ids: [], p_request_pick_ids: [] }))
const noStats = players[2]
const noStatsCount = await checked(admin.from('player_game_stats').select('id').eq('player_id', noStats.id))
assert.equal(noStatsCount.length, 0, 'No-stat player fixture must have no statistics')
await checked(admin.from('waiver_claims').insert({ ...scope, member_id: me.id, player_id: players[50].id, priority_at_submission: 1, process_date: gameDays[1], bid_amount: 3, status: 'pending' }))
const pastSeasonId = randomUUID()
const pastSeasonYear = season.season_year - 1
await ensureSyntheticSeasonWeeks(admin, pastSeasonYear, 26, 'verification-history')
await checked(admin.from('league_seasons').insert({ id: pastSeasonId, league_id: state.leagueId, season_year: pastSeasonYear, is_current: false, playoff_start_week: 3, playoff_round_weeks: [1], playoff_bracket_seed_ids: [me.id, other.id] }))
await checked(admin.from('matchups').insert([
  { league_id: state.leagueId, league_season_id: pastSeasonId, week_number: 1, matchup_type: 'regular_season', home_member_id: me.id, away_member_id: other.id, home_points: 120, away_points: 100, winner_member_id: me.id, is_finalized: true, finalized_at: new Date().toISOString() },
  { league_id: state.leagueId, league_season_id: pastSeasonId, week_number: 2, matchup_type: 'regular_season', home_member_id: me.id, away_member_id: other.id, home_points: 90, away_points: 110, winner_member_id: other.id, is_finalized: true, finalized_at: new Date().toISOString() },
  { league_id: state.leagueId, league_season_id: pastSeasonId, week_number: 3, end_week_number: 3, matchup_type: 'playoff_final', playoff_round: 1, playoff_position: 1, home_member_id: me.id, away_member_id: other.id, home_points: 100, away_points: 130, winner_member_id: other.id, is_finalized: true, finalized_at: new Date().toISOString() },
]))
execFileSync('psql', [env.SUPABASE_DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', `SELECT private.rebuild_regular_standings('${state.leagueId}', '${pastSeasonId}');`], { stdio: ['ignore', 'ignore', 'pipe'] })
const pastTradeId = randomUUID()
execFileSync('psql', [env.SUPABASE_DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
  input: `BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
    VALUES('${pastTradeId}', '${state.leagueId}', '${pastSeasonId}', '${me.id}', '${other.id}', 'completed', now() - interval '2 days', now() - interval '2 days');
    INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at) VALUES
      ('${pastTradeId}', '${state.leagueId}', '${me.id}', 0, true, now() - interval '2 days', now() - interval '2 days'),
      ('${pastTradeId}', '${state.leagueId}', '${other.id}', 1, false, now() - interval '2 days', now() - interval '2 days');
    INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id)
    VALUES('${pastTradeId}', '${state.leagueId}', 'proposer', '${players[34].id}', '${me.id}', '${other.id}');
    COMMIT;`,
  stdio: ['pipe', 'ignore', 'pipe'],
})
const history = JSON.parse(execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: `BEGIN; SET LOCAL "request.jwt.claim.sub" = '${me.user_id}'; SELECT public.view_league_history('${state.leagueId}', '${me.id}'); ROLLBACK;`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }))
assert.equal(history.seasons.length, 1)
assert.equal(history.seasons[0].id, pastSeasonId)
assert.equal(history.seasons[0].champion.memberId, other.id)
assert.deepEqual(history.seasons[0].stats, { teams: members.length, games: 2, pointsFor: 420 })
assert.equal(history.trades.length, 3, 'Trade history must list the seeded completed trades from both seasons before enrichment')
assert.equal(history.trades[0].id, threeTeamTradeId, 'Trade history must lead with the newest completed trade')
const tradeCounts = Object.fromEntries(history.tradeCounts.map(row => [row.memberId, row.count]))
assert.equal(history.tradeCounts.length, members.length, 'Trade counter must list every manager')
assert.equal(tradeCounts[me.id], 3)
assert.equal(tradeCounts[other.id], 3)
assert.equal(tradeCounts[third.id], 1)
assert.ok(history.tradeCounts.every(row => row.count === 0 || [me.id, other.id, third.id].includes(row.memberId)), 'Only trade participants may have a count')
const tradeSeasons = Object.fromEntries(history.tradeSeasons.map(row => [row.id, row]))
assert.equal(history.tradeSeasons.length, 2, 'Trade history must list both league seasons')
assert.equal(tradeSeasons[season.id].count, 2)
assert.equal(tradeSeasons[season.id].isCurrent, true)
assert.equal(tradeSeasons[pastSeasonId].count, 1)
assert.equal(tradeSeasons[pastSeasonId].isCurrent, false)
assert.ok(history.trades.every(trade => trade.seasonId === season.id || trade.seasonId === pastSeasonId), 'Every trade must carry its stored season')
const myCounts = history.tradeCounts.find(row => row.memberId === me.id)
assert.deepEqual(myCounts.seasonCounts, { [season.id]: 2, [pastSeasonId]: 1 })
const fixture = { sentTradeId: sentTrade.id, receivedTradeId, completedTradeId, threeTeamTradeId, pastTradeId, otherTradeId, noStatsPlayerId: noStats.id, noStatsPlayerName: noStats.display_name, proposerTeamName: me.team_name, recipientTeamName: other.team_name, leagueId: state.leagueId, seasonId: season.id, memberId: me.id, otherMemberId: other.id, currentWeek: week.week_number, today, benchPlayerId: players[7].id, benchPlayerName: players[7].display_name, freePlayerId: players[51].id, completedPastSeason: true, pastSeasonId, pastSeasonYear, history: history.seasons[0], tradeHistory: { seededCompletedTrades: 3, completedTrades: 5, members: members.length, seasonCounts: { [season.season_year]: 4, [pastSeasonYear]: 1 }, counts: { [me.team_name]: 5, [other.team_name]: 5, [third.team_name]: 2 }, zeroCount: members.length - 3, note: 'enrich.mjs adds one completed two-team pick trade and one completed three-team trade in the current season after launch' }, counts: { members: members.length, activePerTeam: 14, irPerTeam: 1, taxiPerTeam: 1, pendingTrades: 2, pendingWaivers: 1 } }
await writeFile(path.join(dir, 'fixture.json'), JSON.stringify(fixture, null, 2) + '\n')
console.log('Seeded active league, current matchup, starters, bench, IR, taxi, waivers, pending trade, completed seasons, and trade history.')
