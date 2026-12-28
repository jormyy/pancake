BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE transfer_fixture(season_id uuid, traded uuid, other uuid);
DO $$
DECLARE
  f record;
  traded uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2, 9654);
  INSERT INTO transfer_fixture VALUES(f.season_id, traded, other);
  INSERT INTO players(id, first_name, last_name) VALUES(traded, 'Repeat', 'Transfer'), (other, 'No', 'History');
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, acquired_at) VALUES
    (f.league_id, f.season_id, f.member_ids[2], traded, 'trade', now() - interval '30 days'),
    (f.league_id, f.season_id, f.member_ids[2], other, 'trade', now() - interval '20 days');
  INSERT INTO roster_transactions(league_id, league_season_id, member_id, player_id, transaction_type, occurred_at) VALUES
    (f.league_id, f.season_id, f.member_ids[2], traded, 'trade_in', now() - interval '7 days'),
    (f.league_id, f.season_id, f.member_ids[2], traded, 'trade_out', now() - interval '5 days'),
    (f.league_id, f.season_id, f.member_ids[2], traded, 'trade_in', now() - interval '2 days'),
    (f.league_id, f.season_id, f.member_ids[1], other, 'trade_in', now() - interval '1 day');
  INSERT INTO matchups(league_id, league_season_id, week_number, home_member_id, away_member_id, matchup_type, is_finalized)
    VALUES(f.league_id, f.season_id, 1, f.member_ids[1], f.member_ids[2], 'regular_season', true);
  INSERT INTO private.score_week_certificates(league_season_id, week_number, input_token)
    VALUES(f.season_id, 1, public.capture_score_inputs(f.season_id, 1));
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT FROM public.get_stale_score_weeks(f.season_id, 1)), 'Original inputs are certified');
END;
$$;

\ir ../../supabase/migrations/20270115080000_trade_settlement_ownership.sql
SELECT pg_temp.check_rules((SELECT acquired_at = now() - interval '2 days' FROM roster_players WHERE player_id = traded),
  'Returning owner has the latest trade-in date') FROM transfer_fixture;
SELECT pg_temp.check_rules((SELECT acquired_at = now() - interval '20 days' FROM roster_players WHERE player_id = other),
  'A different member’s history cannot change an acquisition') FROM transfer_fixture;
SELECT pg_temp.check_rules(EXISTS(SELECT FROM public.get_stale_score_weeks(season_id, 1) WHERE week_number = 1),
  'The inherited timestamp repair makes the finalized week eligible for replay') FROM transfer_fixture;
CREATE TEMP TABLE repaired AS SELECT season_id, public.capture_score_inputs(season_id, 1) AS token FROM transfer_fixture;
\ir ../../supabase/migrations/20270115080000_trade_settlement_ownership.sql
SELECT pg_temp.check_rules(token = public.capture_score_inputs(season_id, 1), 'Repeated repair leaves scores unchanged') FROM repaired;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
