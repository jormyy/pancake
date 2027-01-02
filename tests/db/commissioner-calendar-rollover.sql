BEGIN;
\ir rules-support.sql

INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
  SELECT y, w, make_date(y,1,1) + (w-1)*7, make_date(y,1,7) + (w-1)*7
    FROM generate_series(9463,9464) y CROSS JOIN generate_series(1,7) w
  ON CONFLICT (season_year, week_number) DO UPDATE SET week_start=excluded.week_start, week_end=excluded.week_end;

DO $$
DECLARE
  f record;
  w int;
  games jsonb;
  token jsonb;
  next_id uuid;
  first_request jsonb := jsonb_build_object('x-request-id', gen_random_uuid());
  original jsonb := '{"expected_season_year":9463,"playoff_start_week":4,"playoff_entrants":2,"playoff_round_lengths":[2],"skipped_weeks":[1]}';
  delayed jsonb := '{"expected_season_year":9463,"skipped_weeks":[1,2],"weekly_add_limit":9}';
  schedule jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2, 9463);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM set_config('request.headers', first_request::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, original);
  PERFORM set_config('request.headers', '{}', true);
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  FOR w IN 2..4 LOOP
    IF w = 4 THEN
      PERFORM public.apply_season_boundary_after_grace(f.league_id, f.season_id, 'generate', '9463-06-01 12:00-04');
    END IF;
    token := public.capture_score_inputs(f.season_id, w);
    SELECT jsonb_agg(jsonb_build_object('id', id, 'input_token', token, 'winner_member_id', home_member_id,
        'home_points', 101, 'away_points', 83)) INTO games
      FROM public.matchups WHERE league_season_id = f.season_id AND week_number = w;
    PERFORM public.finalize_score_week_atomic(f.league_id, f.season_id, w, games, '[]');
  END LOOP;
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM public.matchups WHERE league_season_id = f.season_id
    AND matchup_type = 'playoff_final' AND week_number = 4 AND end_week_number = 5 AND is_finalized
    AND winner_member_id IS NOT NULL), 'the prior season has a winner');
  SELECT new_season_id INTO STRICT next_id FROM public.advance_season_atomic(f.league_id);

  -- An acknowledged request may be retried after Advance. A first delivery may not cross seasons.
  PERFORM set_config('request.headers', first_request::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, original);
  PERFORM set_config('request.headers', jsonb_build_object('x-request-id', gen_random_uuid())::text, true);
  BEGIN
    PERFORM public.update_league_configuration_atomic(f.league_id, delayed);
    RAISE EXCEPTION 'Old save reached the new calendar: %', (SELECT skipped_weeks FROM public.league_seasons WHERE id = next_id);
  EXCEPTION WHEN SQLSTATE 'PA014' THEN NULL;
  END;
  PERFORM set_config('request.headers', '{}', true);
  PERFORM pg_temp.check_rules((SELECT season_year = 9464 AND is_current AND skipped_weeks = '{}' FROM public.league_seasons WHERE id = next_id)
    AND (SELECT weekly_add_limit IS NULL FROM public.leagues WHERE id = f.league_id),
    'neither replay nor late delivery writes any part of the old request');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"expected_season_year":9464,"skipped_weeks":[2]}');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"weekly_add_limit":6}');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{}');
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, next_id);
  PERFORM pg_temp.check_rules((SELECT skipped_weeks = ARRAY[1] FROM public.league_seasons WHERE id = f.season_id)
    AND (SELECT skipped_weeks = ARRAY[2] FROM public.league_seasons WHERE id = next_id)
    AND (SELECT weekly_add_limit = 6 FROM public.leagues WHERE id = f.league_id),
    'only week two skips in the new year, including after legacy partial and empty saves');
  schedule := public.view_league_schedule(f.league_id, f.member_ids[1])->'schedule';
  PERFORM pg_temp.check_rules((SELECT array_agg(week_number ORDER BY week_number) = ARRAY[1,3]
      FROM public.matchups WHERE league_season_id = next_id AND NOT is_voided AND matchup_type = 'regular_season')
    AND schedule#>>'{0,matchupId}' IS NOT NULL AND schedule#>>'{2,matchupId}' IS NOT NULL
    AND schedule#>>'{1,status}' = 'skipped' AND schedule#>>'{1,matchupId}' IS NULL,
    'both regular games are playable and linked around the new break');
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
