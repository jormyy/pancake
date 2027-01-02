BEGIN;
\ir rules-support.sql

INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
  SELECT 9551, w, date '9551-01-01' + (w-1)*7, date '9551-01-07' + (w-1)*7 FROM generate_series(1,7) w;

CREATE FUNCTION pg_temp.try_seeds(l uuid, s uuid, at_time timestamptz DEFAULT '9551-01-16 00:00-05')
RETURNS boolean LANGUAGE sql AS $$
  SELECT (public.apply_season_boundary_after_grace(l, s, 'generate', at_time)->>'applied')::boolean;
$$;

DO $$
DECLARE
  f record;
  plan jsonb := '{"playoff_start_week":3,"playoff_entrants":3,"playoff_round_lengths":[1,1]}';
  breaks jsonb := '{"skipped_weeks":[1,2]}';
  expected uuid[];
  semifinal public.matchups;
  token jsonb;
  games jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(3, 9551);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, plan);
  PERFORM pg_temp.check_rules(NOT pg_temp.try_seeds(f.league_id, f.season_id), 'missing schedule');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"skipped_weeks":[1]}');
  PERFORM pg_temp.check_rules(NOT pg_temp.try_seeds(f.league_id, f.season_id), 'only one missing week was skipped');
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  PERFORM pg_temp.check_rules(NOT pg_temp.try_seeds(f.league_id, f.season_id), 'remaining week is unfinished');
  UPDATE public.matchups SET is_voided = true WHERE league_season_id = f.season_id;
  PERFORM pg_temp.check_rules(NOT pg_temp.try_seeds(f.league_id, f.season_id), 'void is not an explicit skip');

  SELECT * INTO f FROM pg_temp.rules_fixture(3, 9551);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, plan);
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  token := public.capture_score_inputs(f.season_id, 1);
  SELECT jsonb_agg(jsonb_build_object('id', id, 'winner_member_id', home_member_id,
    'home_points', 101, 'away_points', 83, 'input_token', token)) INTO games
    FROM public.matchups WHERE league_season_id = f.season_id AND week_number = 1;
  PERFORM public.finalize_score_week_atomic(f.league_id, f.season_id, 1, games, '[]');
  PERFORM public.update_league_configuration_atomic(f.league_id, breaks);
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM private.score_week_certificates WHERE league_season_id = f.season_id)
    AND NOT pg_temp.try_seeds(f.league_id, f.season_id), 'voiding a scored week cannot grant the unplayed exception');

  SELECT * INTO f FROM pg_temp.rules_fixture(3, 9551);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, plan);
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  PERFORM public.update_league_configuration_atomic(f.league_id, breaks);
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 AND bool_and(is_voided) FROM public.matchups WHERE league_season_id = f.season_id)
    AND NOT pg_temp.try_seeds(f.league_id, f.season_id, '9551-01-15 23:59:59-05'), 'wait through the day after week two');
  SELECT array_agg(member_id ORDER BY seed_rank) INTO expected FROM private.playoff_seed_rankings(f.league_id, f.season_id, 3);
  PERFORM pg_temp.check_rules(pg_temp.try_seeds(f.league_id, f.season_id), 'explicit skips open the bracket after grace');
  SELECT * INTO STRICT semifinal FROM public.matchups WHERE league_season_id = f.season_id AND NOT is_voided;
  PERFORM pg_temp.check_rules(semifinal.matchup_type = 'playoff_semifinal' AND semifinal.week_number = 3
    AND semifinal.home_member_id = expected[2] AND semifinal.away_member_id = expected[3]
    AND (SELECT status = 'playoffs' FROM public.leagues WHERE id = f.league_id)
    AND (SELECT playoff_bracket_seed_ids = expected AND skipped_weeks = ARRAY[1,2] FROM public.league_seasons WHERE id = f.season_id),
    'same seeds and first-round bye as manual generation');
  PERFORM pg_temp.check_rules(NOT pg_temp.try_seeds(f.league_id, f.season_id)
    AND NOT (public.apply_season_boundary_after_grace(f.league_id, f.season_id, 'advance', '9551-02-01')->>'applied')::boolean,
    'no duplicate bracket or advancement past an undecided semifinal');
  PERFORM pg_temp.check_rules((SELECT count(*) = 1 AND bool_and(id = semifinal.id) FROM public.matchups
    WHERE league_season_id = f.season_id AND NOT is_voided), 'replay keeps the original matchup');

  SELECT * INTO f FROM pg_temp.rules_fixture(3, 9551);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, plan || breaks);
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  INSERT INTO public.nba_games(nba_game_id, season_year, week_number, game_date, home_team, away_team, status)
    VALUES ('0029551001', 9551, 2, '9551-01-13', 'TAA', 'TBB', 'Final');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.matchups WHERE league_season_id = f.season_id)
    AND NOT pg_temp.try_seeds(f.league_id, f.season_id, '9551-01-14 23:59:59-05'), 'skips before scheduling still wait for corrections');
  PERFORM pg_temp.check_rules(pg_temp.try_seeds(f.league_id, f.season_id, '9551-01-15 00:00-05'),
    'the last available game sets the same cutoff without stored rows');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
