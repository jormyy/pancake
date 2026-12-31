import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { execFileSync } from 'node:child_process'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2])
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))
assert.ok(!run.cleanedAt)
requireLocal(env.E2E_SUPABASE_URL)
requireLocal(env.SUPABASE_DB_URL, 'postgresql:')
const admin = createClient(env.E2E_SUPABASE_URL, env.E2E_PANCAKE_SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
const checked = async operation => { const { data, error } = await operation; if (error) throw new Error(error.message); return data }
const members = await checked(admin.from('league_members').select('id,team_name,user_id').eq('league_id', fixture.leagueId))
const third = members.find(member => member.id !== fixture.memberId && member.id !== fixture.otherMemberId)
const fourth = members.find(member => ![fixture.memberId, fixture.otherMemberId, third.id].includes(member.id))
const seeds = [fixture.memberId, fixture.otherMemberId, third.id, fourth.id]
const otherTeams = members.filter(member => ![fixture.memberId, fixture.otherMemberId].includes(member.id))
const regularGames = await checked(admin.from('matchups').select('home_member_id,away_member_id').eq('league_season_id', fixture.seasonId).eq('week_number', fixture.currentWeek).eq('matchup_type', 'regular_season'))
for (let index = 0; index < otherTeams.length; index += 2) {
  const home = otherTeams[index].id
  const away = otherTeams[index + 1].id
  if (!regularGames.some(game => game.home_member_id === home && game.away_member_id === away)) {
    await checked(admin.from('matchups').insert({ league_id: fixture.leagueId, league_season_id: fixture.seasonId,
      week_number: fixture.currentWeek, matchup_type: 'regular_season', home_member_id: home, away_member_id: away }))
  }
}
await checked(admin.from('league_seasons').update({ playoff_bracket_seed_ids: seeds, playoff_round_weeks: [2, 2] }).eq('id', fixture.seasonId))
const bracket = await checked(admin.from('matchups').select('id').eq('league_season_id', fixture.seasonId).eq('matchup_type', 'playoff_semifinal'))
if (!bracket.length) await checked(admin.from('matchups').insert([[seeds[0], seeds[3]], [seeds[1], seeds[2]]].map(([home, away], index) => ({
  league_id: fixture.leagueId, league_season_id: fixture.seasonId, week_number: 20, end_week_number: 21,
  matchup_type: 'playoff_semifinal', playoff_round: 1, playoff_position: index + 1, home_member_id: home, away_member_id: away,
}))))
const players = await checked(admin.from('players').select('id,display_name').like('sportsdata_id', 'e2e-player-%').order('sportsdata_id'))
fixture.playerIdsByName = Object.fromEntries(players.map(player => [player.display_name, player.id]))
fixture.tradePlayerOrder = [
  { playerId: players[3].id, name: players[3].display_name, tradeValue: 900 },
  { playerId: players[1].id, name: players[1].display_name, tradeValue: 500 },
  { playerId: players[2].id, name: players[2].display_name, tradeValue: 100 },
]
await checked(admin.from('dynasty_rankings').upsert(fixture.tradePlayerOrder.map((player, index) => ({
  source: 'onenumberhoops.com', source_rank: 980001 + index, source_player_id: `verify-trade-order-${index}`,
  source_player_name: player.name, scoring_format: 'overall', player_id: player.playerId,
  trade_value: player.tradeValue, fetched_at: new Date().toISOString(),
})), { onConflict: 'source,source_rank' }))
const roster = await checked(admin.from('roster_players').select('player_id').eq('league_id', fixture.leagueId))
const additions = players.slice(40, 46).filter(player => !roster.some(row => row.player_id === player.id))
if (additions.length) await checked(admin.from('roster_players').insert(additions.map(player => ({ league_id: fixture.leagueId, league_season_id: fixture.seasonId, member_id: third.id, player_id: player.id, acquired_via: 'verification' }))))
const pickNotes = 'Verification completed pick trade stats'
let pickTrade = await checked(admin.from('trades').select('id,status').eq('league_id', fixture.leagueId).eq('notes', pickNotes).maybeSingle())
if (!pickTrade) {
  const pickFor = async memberId => (await checked(admin.from('draft_picks').select('id,season_year,round').eq('league_id', fixture.leagueId).eq('current_owner_id', memberId).gte('season_year', fixture.pastSeasonYear + 2).eq('round', 2).order('season_year').limit(1).single()))
  const offered = await pickFor(fixture.memberId)
  const requested = await pickFor(fixture.otherMemberId)
  const id = await checked(admin.rpc('propose_trade_atomic', {
    p_league_id: fixture.leagueId, p_league_season_id: fixture.seasonId, p_proposer_member_id: fixture.memberId,
    p_recipient_member_id: fixture.otherMemberId, p_offer_player_ids: [], p_request_player_ids: [],
    p_offer_pick_ids: [offered.id], p_request_pick_ids: [requested.id], p_notes: pickNotes,
  }))
  await checked(admin.rpc('accept_trade_atomic', { p_trade_id: id, p_accepting_member_id: fixture.otherMemberId }))
  await checked(admin.rpc('process_due_accepted_trades_atomic', { p_limit: 200 }))
  pickTrade = await checked(admin.from('trades').select('id,status').eq('id', id).single())
}
assert.equal(pickTrade.status, 'completed', 'Pick history fixture must complete')
fixture.pickTradeId = pickTrade.id
const multiNotes = 'Verification completed multi-team stats'
let multiTrade = await checked(admin.from('trades').select('id,status').eq('league_id', fixture.leagueId).eq('notes', multiNotes).maybeSingle())
if (!multiTrade) {
  const id = await checked(admin.rpc('propose_multi_team_trade_atomic', {
    p_league_id: fixture.leagueId, p_league_season_id: fixture.seasonId, p_proposer_member_id: fixture.memberId,
    p_participant_member_ids: [fixture.memberId, fixture.otherMemberId, third.id], p_notes: multiNotes, p_expires_at: null,
    p_items: [
      { fromMemberId: fixture.memberId, toMemberId: fixture.otherMemberId, playerId: players[12].id },
      { fromMemberId: fixture.otherMemberId, toMemberId: third.id, playerId: players[32].id },
      { fromMemberId: third.id, toMemberId: fixture.memberId, playerId: players[44].id },
    ],
  }))
  for (const memberId of [fixture.otherMemberId, third.id]) await checked(admin.rpc('accept_trade_atomic', { p_trade_id: id, p_accepting_member_id: memberId }))
  await checked(admin.rpc('process_due_accepted_trades_atomic', { p_limit: 200 }))
  multiTrade = await checked(admin.from('trades').select('id,status').eq('id', id).single())
}
assert.equal(multiTrade.status, 'completed', 'Multi-team history fixture must complete')
fixture.multiTradeId = multiTrade.id
const years = [fixture.pastSeasonYear, fixture.pastSeasonYear + 1]
const games = []
for (const [index, year] of years.entries()) {
  const date = `${year - 1}-11-03`
  const week = await checked(admin.from('season_weeks').select('week_number').eq('season_year', year).lte('week_start', date).gte('week_end', date).single())
  const game = await checked(admin.from('nba_games').upsert({ nba_game_id: `002${String(year - 1).slice(-2)}98901`, season_year: year, week_number: week.week_number, game_date: date, home_team: 'ATL', away_team: 'DAL', status: 'Final', home_score: 112, away_score: 108 }, { onConflict: 'nba_game_id' }).select('id').single())
  const stats = [players[0], players[51]].map(player => ({ player_id: player.id, game_id: game.id, game_date: date, season_year: year, week_number: week.week_number, points: 20 + index * 4, rebounds: 6, assists: 4, steals: 1, blocks: 1, turnovers: 2, minutes_played: 30, field_goals_made: 8, field_goals_attempted: 16, free_throws_made: 2, free_throws_attempted: 2, three_pointers_made: 2, did_not_play: false }))
  const saved = await checked(admin.from('player_game_stats').upsert(stats, { onConflict: 'player_id,game_id' }).select('id,player_id'))
  games.push({ id: game.id, statId: saved.find(row => row.player_id === players[0].id).id, year, date, points: stats[0].points })
}
await checked(admin.from('dynasty_news').delete().eq('source', 'verification'))
await checked(admin.from('dynasty_news').insert([players[0], players[51]].map(player => ({ player_id: player.id, source: 'verification', title: `${player.display_name} ready for the next game`, summary: 'The player completes practice and prepares for the next game.', url: `${run.url}/verification-news.html?player=${player.id}`, published_at: new Date().toISOString() }))))
// Completed trades are grouped in Activity. A legacy transfer without a related trade has its own player link.
const individual = await checked(admin.from('roster_transactions').select('id').eq('league_id', fixture.leagueId)
  .eq('player_id', players[10].id).eq('transaction_type', 'trade_in').is('related_trade_id', null).limit(1))
if (!individual.length) await checked(admin.from('roster_transactions').insert({ league_id: fixture.leagueId, league_season_id: fixture.seasonId,
  member_id: fixture.otherMemberId, player_id: players[10].id, transaction_type: 'trade_in' }))
const history = await checked(admin.from('roster_transactions').select('id').eq('league_id', fixture.leagueId).eq('player_id', players[0].id).limit(1))
if (!history.length) await checked(admin.from('roster_transactions').insert({ league_id: fixture.leagueId, league_season_id: fixture.seasonId, member_id: fixture.memberId, player_id: players[0].id, transaction_type: 'fa_add' }))
await writeFile(path.join(run.work, 'dist/verification-news.html'), '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verification player news</title><h1>Player practice report</h1><p>The player completes practice and prepares for the next game.</p></html>')
execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', `SELECT private.refresh_player_averages('${fixture.leagueId}', '${fixture.seasonId}', (SELECT version FROM private.screen_refresh_queue WHERE league_season_id = '${fixture.seasonId}'));`], { stdio: ['ignore', 'ignore', 'pipe'] })
const season = await checked(admin.from('league_seasons').select('season_year').eq('id', fixture.seasonId).single())
const rookieYear = season.season_year - 1
const rookieDraft = await checked(admin.from('drafts').select('id').eq('league_season_id', fixture.seasonId).eq('draft_type', 'snake').eq('is_mock', false).maybeSingle())
if (rookieDraft) {
  const slots = await checked(admin.from('snake_draft_picks').select('id,member_id,round,draft_pick_id').eq('draft_id', rookieDraft.id))
  for (const slot of slots.filter(row => !row.draft_pick_id)) {
    let pick = await checked(admin.from('draft_picks').select('id').eq('league_id', fixture.leagueId).eq('season_year', rookieYear).eq('round', slot.round).eq('original_owner_id', slot.member_id).maybeSingle())
    if (!pick) pick = await checked(admin.from('draft_picks').insert({ league_id: fixture.leagueId, season_year: rookieYear, round: slot.round, original_owner_id: slot.member_id, current_owner_id: slot.member_id }).select('id').single())
    await checked(admin.from('snake_draft_picks').update({ draft_pick_id: pick.id }).eq('id', slot.id))
  }
  if (slots.every(slot => !slot.draft_pick_id)) {
    await checked(admin.from('drafts').update({ pick_timer_seconds: 3600 }).eq('id', rookieDraft.id))
    await checked(admin.from('snake_draft_picks').update({ timer_expires_at: new Date(Date.now() + 3600000).toISOString() }).eq('draft_id', rookieDraft.id).is('player_id', null).is('skipped_at', null))
  }
  fixture.rookieDraftId = rookieDraft.id
  fixture.rookies = []
  for (const number of [1, 2]) {
    const rookie = await checked(admin.from('players').upsert({ sportsdata_id: `verify-rookie-${number}`, first_name: 'Sweep', last_name: `Rookie ${number}`, position: 'PG', eligible_positions: ['PG'], nba_team: 'BOS', years_exp: 0, nba_draft_number: 58 + number, career_regular_season_games: 0, nba_id: `VERIFYROOKIE${number}`, draft_status: 'drafted', draft_year: rookieYear, draft_round: 2, draft_overall_pick: 58 + number }, { onConflict: 'sportsdata_id' }).select('id,display_name').single())
    fixture.rookies.push(rookie)
  }
}
fixture.thirdMemberId = third.id
fixture.thirdTeamName = third.team_name
fixture.playerGames = games
fixture.newsUrl = `${run.url}/verification-news.html`
fixture.bracketSeedMemberIds = seeds
const viewer = members.find(member => member.id === fixture.memberId)
const tradeHistory = JSON.parse(execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
  input: `BEGIN; SET LOCAL "request.jwt.claim.sub" = '${viewer.user_id}'; SELECT public.view_league_history('${fixture.leagueId}', '${fixture.memberId}'); ROLLBACK;`,
  encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
}))
assert.equal(tradeHistory.trades.length, fixture.tradeHistory.completedTrades, 'Trade history count must match fixture.json')
assert.deepEqual(Object.fromEntries(tradeHistory.tradeSeasons.map(row => [row.year, row.count])), fixture.tradeHistory.seasonCounts, 'Per-season trade counts must match fixture.json')
const allSeasonCounts = Object.fromEntries(tradeHistory.tradeCounts.map(row => [row.teamName, row.count]))
for (const [teamName, count] of Object.entries(fixture.tradeHistory.counts)) assert.equal(allSeasonCounts[teamName], count)
assert.ok(tradeHistory.tradeCounts.filter(row => !Object.hasOwn(fixture.tradeHistory.counts, row.teamName)).every(row => row.count === 0), 'Every other manager must stay at zero')
await writeFile(path.join(dir, 'fixture.json'), JSON.stringify(fixture, null, 2) + '\n')
console.log('Seeded a third roster, two statistics seasons, and local player news.')
