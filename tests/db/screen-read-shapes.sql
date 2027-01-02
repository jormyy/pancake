BEGIN;
\ir rules-support.sql

-- The waivers section and the compare coverage return only what their readers use, with the same values.
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE shape_fixture AS SELECT * FROM pg_temp.rules_fixture(2, 9410);
INSERT INTO public.players(id, first_name, last_name) VALUES('00000000-0000-4000-9410-000000000001', 'Claimed', 'Player');
INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id, status, claim_order, priority_at_submission, process_date)
SELECT league_id, season_id, member_ids[2], '00000000-0000-4000-9410-000000000001', 'pending', 1, 2, date '9410-01-04' FROM shape_fixture;
INSERT INTO public.nba_games(id, nba_game_id, season_year, week_number, game_date, home_team, away_team, status)
SELECT gen_random_uuid(), prefix || '-shape-' || day, 9410, 1, date '9410-01-01' + day, 'BOS', 'MEM', status::public.game_status
FROM (VALUES ('002', 0, 'Final'), ('002', 2, 'Final'), ('002', 5, 'Scheduled'), ('001', 1, 'Final')) game(prefix, day, status);
SET LOCAL session_replication_role = origin;

DO $$
DECLARE f record; full_view jsonb; section jsonb; coverage record;
BEGIN
  SELECT * INTO f FROM shape_fixture;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[2]::text, true);
  full_view := public.view_roster(f.league_id, f.member_ids[2]);
  section := public.view_roster(f.league_id, f.member_ids[2], '{"section":"waivers"}');
  PERFORM pg_temp.check_rules((SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(section) key)
    = ARRAY['claims', 'context', 'transactionState', 'waiverPriority'], 'the waivers section reads only its four parts');
  PERFORM pg_temp.check_rules(jsonb_array_length(section->'claims') = 1 AND section->'claims' = full_view->'claims'
    AND section->'transactionState' = full_view->'transactionState' AND section->'waiverPriority' = full_view->'waiverPriority'
    AND (section->>'waiverPriority')::int = 2, 'the waivers section matches the full roster read');

  SELECT * INTO STRICT coverage FROM public.get_player_compare_coverage(ARRAY[9410, 9411]);
  PERFORM pg_temp.check_rules(coverage.season_year = 9410 AND coverage.first_recorded = date '9410-01-01'
    AND coverage.last_recorded = date '9410-01-03' AND coverage.recorded_games = 2 AND coverage.scheduled_games = 3,
    'coverage counts regular-season games only, and skips a season with none');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
