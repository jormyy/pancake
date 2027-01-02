BEGIN;
\ir rules-support.sql

CREATE TEMP TABLE history_fixture AS SELECT * FROM pg_temp.rules_fixture(5, 9400);
CREATE TEMP TABLE empty_history_fixture AS SELECT * FROM pg_temp.rules_fixture(2, 9401);
CREATE TEMP TABLE deep_history_fixture AS SELECT * FROM pg_temp.rules_fixture(16, 9402);
CREATE TEMP TABLE other_history_fixture AS SELECT * FROM pg_temp.rules_fixture(2, 9403);
CREATE TEMP TABLE history_seasons(year int, id uuid);
CREATE TEMP TABLE history_trade_ids(label text PRIMARY KEY, id uuid);
CREATE TEMP TABLE history_duplicate_check(result jsonb);
GRANT SELECT ON history_fixture, empty_history_fixture, deep_history_fixture, other_history_fixture, history_seasons, history_trade_ids, history_duplicate_check TO authenticated;

CREATE FUNCTION pg_temp.history_winners_20261230(p_league_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $winners$
  WITH completed AS (
    SELECT season.*, final.winner_member_id AS champion_id,
      CASE WHEN final.winner_member_id = final.home_member_id THEN final.away_member_id ELSE final.home_member_id END AS runner_up_id
    FROM public.league_seasons season
    CROSS JOIN LATERAL (
      SELECT matchup.* FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type = 'playoff_final'
        AND matchup.is_finalized AND NOT matchup.is_voided AND matchup.winner_member_id IS NOT NULL
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) final
    WHERE season.league_id = p_league_id
  ), records AS (
    SELECT season.id AS season_id, participant.member_id, COALESCE(member.team_name, 'Team') AS team_name,
      COALESCE(saved.wins, 0) AS wins, COALESCE(saved.losses, 0) AS losses, COALESCE(saved.ties, 0) AS ties,
      COALESCE(saved.points_for, 0) AS points_for, COALESCE(saved.points_against, 0) AS points_against,
      COALESCE(saved.max_possible_points, 0) AS max_points,
      array_position(COALESCE(season.playoff_bracket_seed_ids, season.playoff_seed_member_ids), participant.member_id) AS seed,
      season.champion_id, season.runner_up_id, cardinality(season.playoff_round_weeks) AS round_count, playoff.matchup_type AS playoff_type, playoff.playoff_round
    FROM completed season
    CROSS JOIN LATERAL (
      SELECT standing.member_id FROM public.standings standing WHERE standing.league_season_id = season.id
      UNION SELECT matchup.home_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
      UNION SELECT matchup.away_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
    ) participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    LEFT JOIN LATERAL (
      SELECT standing.* FROM public.standings standing
      WHERE standing.league_season_id = season.id AND standing.member_id = participant.member_id
      ORDER BY standing.week_number DESC LIMIT 1
    ) saved ON true
    LEFT JOIN LATERAL (
      SELECT matchup.matchup_type, COALESCE(matchup.playoff_round,
        CASE matchup.matchup_type WHEN 'playoff_final' THEN 3 WHEN 'playoff_semifinal' THEN 2 ELSE 1 END) AS playoff_round
      FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type <> 'regular_season'
        AND matchup.is_finalized AND NOT matchup.is_voided AND participant.member_id IN (matchup.home_member_id, matchup.away_member_id)
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) playoff ON true
  ), regular_ranked AS (
    SELECT records.*, row_number() OVER (PARTITION BY season_id ORDER BY
      (wins + 0.5 * ties) / GREATEST(wins + losses + ties, 1) DESC,
      points_for / GREATEST(wins + losses + ties, 1) DESC, max_points DESC, points_against,
      seed NULLS LAST, team_name COLLATE "en-US-x-icu", member_id) AS regular_rank
    FROM records
  ), ranked AS (
    SELECT regular_ranked.*, row_number() OVER (PARTITION BY season_id ORDER BY
      CASE member_id WHEN champion_id THEN 0 WHEN runner_up_id THEN 1 ELSE 2 END,
      playoff_round DESC NULLS LAST, regular_rank) AS final_rank
    FROM regular_ranked
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year,
    'champion', jsonb_build_object('memberId', season.champion_id, 'teamName', COALESCE(champion.team_name, 'Team')),
    'standings', (SELECT jsonb_agg(jsonb_build_object(
      'memberId', team.member_id, 'teamName', team.team_name, 'finalRank', team.final_rank,
      'regularSeasonRank', team.regular_rank, 'wins', team.wins, 'losses', team.losses, 'ties', team.ties,
      'pointsFor', team.points_for, 'pointsAgainst', team.points_against,
      'playoffResult', CASE team.member_id WHEN season.champion_id THEN 'Champion' WHEN season.runner_up_id THEN 'Runner-up'
        ELSE CASE team.playoff_type WHEN 'playoff_semifinal' THEN 'Semifinal' WHEN 'playoff_quarterfinal' THEN
          CASE WHEN team.round_count IS NULL OR team.playoff_round = team.round_count - 2 THEN 'Quarterfinal' ELSE 'Round ' || team.playoff_round END
          ELSE CASE WHEN team.playoff_round IS NULL THEN 'Did not qualify' ELSE 'Round ' || team.playoff_round END END END
    ) ORDER BY team.final_rank) FROM ranked team WHERE team.season_id = season.id),
    'stats', jsonb_build_object('teams', (SELECT count(*) FROM ranked team WHERE team.season_id = season.id),
      'games', (SELECT count(*) FROM public.matchups matchup WHERE matchup.league_season_id = season.id
        AND matchup.matchup_type = 'regular_season' AND matchup.is_finalized AND NOT matchup.is_voided),
      'pointsFor', (SELECT COALESCE(sum(team.points_for), 0) FROM ranked team WHERE team.season_id = season.id))
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  FROM completed season LEFT JOIN public.league_members champion ON champion.id = season.champion_id;
$winners$;

DO $$
DECLARE f record; season uuid; year int;
BEGIN
  SELECT * INTO f FROM history_fixture;
  FOR year IN 9398..9399 LOOP
    season := gen_random_uuid();
    INSERT INTO history_seasons VALUES(year, season);
    INSERT INTO public.league_seasons(id, league_id, season_year, is_current,
      playoff_start_week, playoff_round_weeks, playoff_seed_member_ids, playoff_bracket_seed_ids)
    VALUES(season, f.league_id, year, false, 3, ARRAY[1,1], f.member_ids[1:4], f.member_ids[1:4]);
    INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
    SELECT year, week, make_date(year, 1, 1) + (week-1)*7, make_date(year, 1, 7) + (week-1)*7 FROM generate_series(1,4) week;
    INSERT INTO public.matchups(league_id, league_season_id, week_number, home_member_id, away_member_id,
      home_points, away_points, winner_member_id, is_finalized, finalized_at)
    VALUES(f.league_id, season, 1, f.member_ids[1], f.member_ids[2], 120, 100, f.member_ids[1], true, now()),
      (f.league_id, season, 1, f.member_ids[3], f.member_ids[4], 90, 80, f.member_ids[3], true, now()),
      (f.league_id, season, 2, f.member_ids[1], f.member_ids[3], 100, 100, NULL, true, now()),
      (f.league_id, season, 2, f.member_ids[2], f.member_ids[5], 110, 80, f.member_ids[2], true, now());
    PERFORM private.rebuild_regular_standings(f.league_id, season);
    INSERT INTO public.matchups(league_id, league_season_id, week_number, end_week_number, matchup_type,
      playoff_round, playoff_position, home_member_id, away_member_id, home_points, away_points,
      winner_member_id, is_finalized, finalized_at)
    VALUES(f.league_id, season, 3, 3, 'playoff_semifinal', 1, 1, f.member_ids[1], f.member_ids[4], 80, 100, f.member_ids[4], true, now()),
      (f.league_id, season, 3, 3, 'playoff_semifinal', 1, 2, f.member_ids[2], f.member_ids[3], 80, 100, f.member_ids[3], true, now()),
      (f.league_id, season, 4, 4, 'playoff_final', 2, 1, f.member_ids[4], f.member_ids[3], CASE WHEN year = 9399 THEN 140 ELSE 130 END, CASE WHEN year = 9399 THEN 130 ELSE 140 END,
        CASE WHEN year = 9399 THEN f.member_ids[4] ELSE f.member_ids[3] END, true, now());
  END LOOP;
END;
$$;

DO $$
DECLARE f record;
BEGIN
  SELECT * INTO f FROM deep_history_fixture;
  INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
  SELECT 9402, week, date '9402-01-01' + (week-1)*7, date '9402-01-07' + (week-1)*7 FROM generate_series(1,6) week;
  UPDATE public.league_seasons SET playoff_round_weeks = ARRAY[1,1,1,1], playoff_start_week = 3,
    playoff_seed_member_ids = f.member_ids[1:4], playoff_bracket_seed_ids = f.member_ids WHERE id = f.season_id;
  INSERT INTO public.matchups(league_id, league_season_id, week_number, matchup_type, playoff_round, playoff_position,
    home_member_id, away_member_id, home_points, away_points, winner_member_id, is_finalized, finalized_at)
  VALUES(f.league_id, f.season_id, 3, 'playoff_quarterfinal', 1, 1, f.member_ids[1], f.member_ids[16], 100, 80, f.member_ids[1], true, now()),
    (f.league_id, f.season_id, 6, 'playoff_final', 4, 1, f.member_ids[1], f.member_ids[2], 100, 80, f.member_ids[1], true, now());
END;
$$;

SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  f record; other_f record;
  two_team uuid := gen_random_uuid(); three_team uuid := gen_random_uuid(); other_trade uuid := gen_random_uuid();
  past_trade uuid := gen_random_uuid(); orphan_trade uuid := gen_random_uuid();
  player_one uuid := gen_random_uuid(); player_two uuid := gen_random_uuid(); player_three uuid := gen_random_uuid();
  player_four uuid := gen_random_uuid(); player_five uuid := gen_random_uuid(); player_six uuid := gen_random_uuid();
  player_seven uuid := gen_random_uuid(); player_eight uuid := gen_random_uuid();
  traded_pick uuid := gen_random_uuid(); hidden uuid; state text;
BEGIN
  SELECT * INTO f FROM history_fixture;
  SELECT * INTO other_f FROM other_history_fixture;
  INSERT INTO public.players(id, sportsdata_id, first_name, last_name) VALUES
    (player_one, 'history-' || player_one, 'Trade', 'Player One'),
    (player_two, 'history-' || player_two, 'Trade', 'Player Two'),
    (player_three, 'history-' || player_three, 'Trade', 'Player Three'),
    (player_four, 'history-' || player_four, 'Trade', 'Player Four'),
    (player_five, 'history-' || player_five, 'Trade', 'Player Five'),
    (player_six, 'history-' || player_six, 'Other', 'League Player'),
    (player_seven, 'history-' || player_seven, 'Same', 'Name'),
    (player_eight, 'history-' || player_eight, 'Same', 'Name');
  INSERT INTO public.draft_picks(id, league_id, season_year, round, original_owner_id, current_owner_id)
  VALUES(traded_pick, f.league_id, 9401, 1, f.member_ids[2], f.member_ids[2]);
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
  VALUES(two_team, f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], 'completed',
      timestamptz '9400-01-05 12:00+00', timestamptz '9400-01-05 13:00+00');
  INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at) VALUES
    (two_team, f.league_id, f.member_ids[1], 0, true, now(), now()),
    (two_team, f.league_id, f.member_ids[2], 1, false, now(), now());
  INSERT INTO public.trade_items(trade_id, league_id, side, player_id, pick_id, from_member_id, to_member_id) VALUES
    (two_team, f.league_id, 'proposer', player_one, NULL, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'proposer', player_one, NULL, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'proposer', NULL, traded_pick, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'proposer', player_seven, NULL, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'proposer', player_seven, NULL, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'proposer', player_eight, NULL, f.member_ids[1], f.member_ids[2]),
    (two_team, f.league_id, 'recipient', player_two, NULL, f.member_ids[2], f.member_ids[1]);
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
  VALUES(three_team, f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], 'completed',
      timestamptz '9400-01-06 12:00+00', timestamptz '9400-01-06 13:00+00');
  INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at) VALUES
    (three_team, f.league_id, f.member_ids[1], 0, true, now(), now()),
    (three_team, f.league_id, f.member_ids[2], 1, false, now(), now()),
    (three_team, f.league_id, f.member_ids[3], 2, false, now(), now());
  INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id) VALUES
    (three_team, f.league_id, 'proposer', player_three, f.member_ids[1], f.member_ids[2]),
    (three_team, f.league_id, 'recipient', player_four, f.member_ids[2], f.member_ids[3]),
    (three_team, f.league_id, 'recipient', player_five, f.member_ids[3], f.member_ids[1]);
  FOREACH state IN ARRAY ARRAY['pending', 'accepted', 'rejected', 'withdrawn', 'vetoed', 'expired'] LOOP
    hidden := gen_random_uuid();
    INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status)
    VALUES(hidden, f.league_id, f.season_id, f.member_ids[4], f.member_ids[1], state::public.trade_status);
  END LOOP;
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, completed_at)
  VALUES(gen_random_uuid(), f.league_id, f.season_id, f.member_ids[4], f.member_ids[5], 'completed', NULL);
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
  VALUES(other_trade, other_f.league_id, other_f.season_id, other_f.member_ids[1], other_f.member_ids[2], 'completed',
      timestamptz '9400-02-01 12:00+00', timestamptz '9400-02-01 13:00+00');
  INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id)
  VALUES(other_trade, other_f.league_id, 'proposer', player_six, other_f.member_ids[1], other_f.member_ids[2]);
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
  VALUES(past_trade, f.league_id, (SELECT id FROM history_seasons WHERE year = 9399), f.member_ids[3], f.member_ids[4], 'completed',
      timestamptz '9399-01-01 12:00+00', timestamptz '9399-01-01 13:00+00');
  INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at) VALUES
    (past_trade, f.league_id, f.member_ids[3], 0, true, now(), now()),
    (past_trade, f.league_id, f.member_ids[4], 1, false, now(), now());
  INSERT INTO public.trade_items(trade_id, league_id, side, player_id, from_member_id, to_member_id)
  VALUES(past_trade, f.league_id, 'proposer', player_five, f.member_ids[3], f.member_ids[4]);
  INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
  VALUES(orphan_trade, f.league_id, (SELECT id FROM history_seasons WHERE year = 9399), f.member_ids[4], f.member_ids[5], 'completed',
      timestamptz '9399-01-02 12:00+00', timestamptz '9399-01-02 13:00+00');
  INSERT INTO history_trade_ids VALUES('two', two_team), ('three', three_team), ('other', other_trade), ('past', past_trade), ('orphan', orphan_trade);
END;
$$;

DO $$
DECLARE f record; captured jsonb;
BEGIN
  SELECT * INTO f FROM history_fixture;
  BEGIN
    ALTER TABLE public.trade_participants DROP CONSTRAINT trade_participants_pkey CASCADE;
    INSERT INTO public.trade_participants(trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at)
    SELECT trade_id, league_id, member_id, sort_order, is_initiator, accepted_at, proposed_at
    FROM public.trade_participants
    WHERE trade_id = (SELECT id FROM history_trade_ids WHERE label = 'two') AND member_id = f.member_ids[1];
    PERFORM set_config('request.jwt.claim.sub', f.user_ids[2]::text, true);
    captured := public.view_league_history(f.league_id, f.member_ids[2]);
    RAISE SQLSTATE '22000' USING MESSAGE = 'restore participant key';
  EXCEPTION WHEN SQLSTATE '22000' THEN
    INSERT INTO history_duplicate_check(result) VALUES(captured);
  END;
END;
$$;
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE authenticated;
DO $$
DECLARE f record; empty_f record; deep_f record; result jsonb; latest jsonb; rows jsonb;
BEGIN
  SELECT * INTO f FROM history_fixture;
  SELECT * INTO empty_f FROM empty_history_fixture;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[2]::text, true);
  result := public.view_league_history(f.league_id, f.member_ids[2]);
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'seasons') = 2, 'members see both completed seasons and no current season');
  latest := result->'seasons'->0;
  rows := latest->'standings';
  PERFORM pg_temp.check_rules((latest->>'year')::int = 9399 AND (result->'seasons'->1->>'year')::int = 9398, 'seasons are newest first');
  PERFORM pg_temp.check_rules(latest->'champion'->>'memberId' = f.member_ids[4]::text, 'champion follows playoff result instead of regular season rank');
  PERFORM pg_temp.check_rules(result->'seasons'->1->'champion'->>'memberId' = f.member_ids[3]::text, 'each season has its own champion');
  PERFORM pg_temp.check_rules((SELECT array_agg(row->>'memberId' ORDER BY (row->>'finalRank')::int)
    FROM jsonb_array_elements(rows) row) = ARRAY[f.member_ids[4],f.member_ids[3],f.member_ids[1],f.member_ids[2],f.member_ids[5]]::text[],
    'final placements use playoff finish and regular season rank for equal round exits');
  PERFORM pg_temp.check_rules(rows->0->>'playoffResult' = 'Champion' AND rows->1->>'playoffResult' = 'Runner-up'
    AND rows->2->>'playoffResult' = 'Semifinal' AND rows->4->>'playoffResult' = 'Did not qualify', 'playoff finishes explain every placement');
  PERFORM pg_temp.check_rules(rows->2 @> '{"wins":1,"losses":0,"ties":1,"pointsFor":220,"pointsAgainst":200,"regularSeasonRank":1}',
    'regular season records and points exclude playoff games and earlier cumulative snapshots');
  PERFORM pg_temp.check_rules(latest->'stats' = '{"teams":5,"games":4,"pointsFor":780}'::jsonb, 'season stats include all regular season teams and games');
  PERFORM pg_temp.check_rules(public.view_league(f.league_id, f.member_ids[2], '{"tab":"seasons"}')->'seasons' = result->'seasons', 'league screen reads the same history');
  PERFORM pg_temp.check_rules(pg_temp.history_winners_20261230(f.league_id) = result->'seasons', 'Winners output is unchanged from the 20261230 definition');
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'trades') = 4, 'only completed trades in this league are listed');
  PERFORM pg_temp.check_rules(result->'trades'->0->>'id' = (SELECT id::text FROM history_trade_ids WHERE label = 'three')
    AND result->'trades'->1->>'id' = (SELECT id::text FROM history_trade_ids WHERE label = 'two')
    AND result->'trades'->2->>'id' = (SELECT id::text FROM history_trade_ids WHERE label = 'orphan')
    AND result->'trades'->3->>'id' = (SELECT id::text FROM history_trade_ids WHERE label = 'past'), 'completed trades are newest first across seasons');
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'trades'->0->'participants') = 3
    AND jsonb_array_length(result->'trades'->1->'participants') = 2
    AND jsonb_array_length(result->'trades'->2->'participants') = 0
    AND jsonb_array_length(result->'trades'->3->'participants') = 2, 'participant rows list each team once and missing managers stay empty');
  PERFORM pg_temp.check_rules((SELECT array_agg(asset->>'label' ORDER BY asset->>'label')
    FROM jsonb_array_elements(result->'trades'->1->'participants') team, jsonb_array_elements(team->'received') asset
    WHERE team->>'memberId' = f.member_ids[2]::text) = ARRAY['9401 Round 1 (orig. Rules team 2)', 'Same Name', 'Same Name', 'Trade Player One']::text[],
    'distinct same-name players both appear once and duplicate item rows collapse');
  PERFORM pg_temp.check_rules((SELECT jsonb_object_agg(team->>'memberId', (team->>'count')::int)
    FROM jsonb_array_elements(result->'tradeCounts') team) = jsonb_build_object(
      f.member_ids[1]::text, 2, f.member_ids[2]::text, 2, f.member_ids[3]::text, 2,
      f.member_ids[4]::text, 1, f.member_ids[5]::text, 0), 'trade counts use distinct completed trades despite duplicate participant rows and include zero managers');
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'tradeCounts') = 5
    AND (result->'tradeCounts'->0->>'count')::int = 2 AND (result->'tradeCounts'->1->>'count')::int = 2
    AND (result->'tradeCounts'->4->>'count')::int = 0, 'trade counter sorts by count and lists every manager');
  PERFORM pg_temp.check_rules((SELECT (team->>'count')::int = 2
    FROM history_duplicate_check duplicate, jsonb_array_elements(duplicate.result->'tradeCounts') team
    WHERE team->>'memberId' = f.member_ids[1]::text), 'a repeated participant row still counts one trade');
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'tradeSeasons') = 3
    AND (result->'tradeSeasons'->0->>'id') = f.season_id::text
    AND (result->'tradeSeasons'->0->>'year')::int = 9400 AND (result->'tradeSeasons'->0->>'isCurrent')::boolean
    AND (result->'tradeSeasons'->0->>'count')::int = 2 AND (result->'tradeSeasons'->0->>'withoutManagers')::int = 0,
    'trade seasons include the current season with no final and its completed trades');
  PERFORM pg_temp.check_rules((result->'tradeSeasons'->1->>'year')::int = 9399
    AND NOT (result->'tradeSeasons'->1->>'isCurrent')::boolean
    AND (result->'tradeSeasons'->1->>'count')::int = 2 AND (result->'tradeSeasons'->1->>'withoutManagers')::int = 1,
    'a season lists its completed trades and the trades without any manager record');
  PERFORM pg_temp.check_rules((result->'tradeSeasons'->2->>'year')::int = 9398
    AND (result->'tradeSeasons'->2->>'count')::int = 0 AND (result->'tradeSeasons'->2->>'withoutManagers')::int = 0,
    'seasons with no trades still appear with a zero count');
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'seasons') = 2
    AND result::text NOT LIKE '%' || (SELECT id::text FROM history_trade_ids WHERE label = 'other') || '%',
    'Winners stays unchanged and other leagues stay out of trade history');
  PERFORM pg_temp.check_rules((SELECT count(*) FROM jsonb_array_elements(result->'trades') trade
    WHERE trade->>'seasonId' = f.season_id::text) = 2
    AND (SELECT trade->>'seasonId' FROM jsonb_array_elements(result->'trades') trade
      WHERE trade->>'id' = (SELECT id::text FROM history_trade_ids WHERE label = 'past')) = (SELECT id::text FROM history_seasons WHERE year = 9399),
    'every trade carries its stored season');
  PERFORM pg_temp.check_rules((SELECT (team->'seasonCounts'->>f.season_id::text)::int = 2
      AND (team->'seasonCounts'->>(SELECT id::text FROM history_seasons WHERE year = 9399))::int = 0
      AND (team->'seasonCounts'->>(SELECT id::text FROM history_seasons WHERE year = 9398))::int = 0
    FROM jsonb_array_elements(result->'tradeCounts') team WHERE team->>'memberId' = f.member_ids[1]::text)
    AND (SELECT (team->'seasonCounts'->>(SELECT id::text FROM history_seasons WHERE year = 9399))::int = 1
    FROM jsonb_array_elements(result->'tradeCounts') team WHERE team->>'memberId' = f.member_ids[3]::text),
    'each manager carries a per-season trade map');
  PERFORM pg_temp.check_rules(result::text NOT LIKE '%' || (SELECT id::text FROM history_trade_ids WHERE label = 'other') || '%',
    'completed trades from other leagues stay out of this history');
  PERFORM pg_temp.reject_rules(format('SELECT public.view_league_history(%L,%L)', f.league_id, f.member_ids[1]),
    'This screen is not available.', 'members cannot impersonate another manager');
  PERFORM set_config('request.jwt.claim.sub', empty_f.user_ids[1]::text, true);
  PERFORM pg_temp.check_rules(public.view_league_history(empty_f.league_id, empty_f.member_ids[1])->'seasons' = '[]'::jsonb, 'league without completed seasons returns an empty list');
  PERFORM pg_temp.check_rules(jsonb_array_length(public.view_league_history(empty_f.league_id, empty_f.member_ids[1])->'tradeSeasons') = 1
    AND ((public.view_league_history(empty_f.league_id, empty_f.member_ids[1])->'tradeSeasons'->0->>'year')::int = 9401)
    AND ((public.view_league_history(empty_f.league_id, empty_f.member_ids[1])->'tradeSeasons'->0->>'count')::int = 0),
    'league without completed seasons still lists its season with a zero trade count');
  PERFORM pg_temp.reject_rules(format('SELECT public.view_league_history(%L,%L)', f.league_id, f.member_ids[2]),
    'This screen is not available.', 'non-members cannot read history');
  SELECT * INTO deep_f FROM deep_history_fixture;
  PERFORM set_config('request.jwt.claim.sub', deep_f.user_ids[1]::text, true);
  PERFORM pg_temp.check_rules((SELECT row->>'playoffResult' = 'Round 1'
    FROM jsonb_array_elements(public.view_league_history(deep_f.league_id, deep_f.member_ids[1])->'seasons'->0->'standings') row
    WHERE row->>'memberId' = deep_f.member_ids[16]::text), 'large brackets label early exits by their actual round');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_temp.reject_rules(format('SELECT public.view_league_history(%L,%L)', f.league_id, f.member_ids[2]),
    'This screen is not available.', 'unsigned requests cannot read history');
END;
$$;
RESET ROLE;
-- A long-lived league lists only each season's newest trades but still counts them all.
SET LOCAL session_replication_role = replica;
INSERT INTO public.trades(id, league_id, league_season_id, proposer_member_id, recipient_member_id, status, accepted_at, completed_at)
SELECT gen_random_uuid(), f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], 'completed', at, at
FROM empty_history_fixture f, generate_series(1, 201) n,
  LATERAL (SELECT timestamptz '9401-01-01 00:00+00' + n * interval '1 minute' AS at) stamp;
SET LOCAL session_replication_role = origin;
DO $$
DECLARE f record; result jsonb;
BEGIN
  SELECT * INTO f FROM empty_history_fixture;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  result := public.view_league_history(f.league_id, f.member_ids[1]);
  PERFORM pg_temp.check_rules(jsonb_array_length(result->'trades') = 200
    AND (result->'trades'->199->>'completedAt')::timestamptz = timestamptz '9401-01-01 00:02+00',
    'history lists the newest 200 completed trades of a season');
  PERFORM pg_temp.check_rules((result->'tradeSeasons'->0->>'count')::int = 201, 'the season count still covers every trade');
END;
$$;
SELECT pg_temp.check_rules(NOT has_function_privilege('anon', 'public.view_league_history(uuid,uuid,jsonb)', 'EXECUTE'), 'anonymous role has no history grant');
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
