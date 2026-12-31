BEGIN;
\ir rules-support.sql

INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
  SELECT 9544, w, date '9544-01-01' + (w-1)*7, date '9544-01-07' + (w-1)*7 FROM generate_series(1,24) w;

CREATE FUNCTION pg_temp.reject_playoff_break(league uuid, patch jsonb, label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.update_league_configuration_atomic(league, patch);
  RAISE EXCEPTION 'FAIL: %: unexpected success', label;
EXCEPTION WHEN invalid_parameter_value THEN
  PERFORM pg_temp.check_rules(SQLERRM = 'Only calendar weeks before playoffs can be skipped.', label);
END;
$$;

DO $$
DECLARE
  f record;
  preview jsonb;
  legacy jsonb := '{"playoff_start_week":15,"playoff_total_weeks":2,"playoff_round_weeks":[1,1]}';
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4, 9544, 'setup');
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"playoff_start_week":17}');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"skipped_weeks":[16]}');
  PERFORM pg_temp.reject_playoff_break(f.league_id, legacy, 'a second save cannot put the final in the saved break');

  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  SELECT jsonb_agg(m ORDER BY id) INTO preview FROM public.matchups m WHERE league_season_id = f.season_id;
  PERFORM pg_temp.reject_playoff_break(f.league_id, legacy || '{"skipped_weeks":[16]}'::jsonb,
    'resending an unchanged break cannot bypass the check');
  PERFORM pg_temp.reject_playoff_break(f.league_id, '{"playoff_start_week":14}',
    'a saved break must precede playoffs even if it falls after the final');
  PERFORM pg_temp.check_rules((SELECT playoff_start_week = 17 AND playoff_total_weeks IS NULL AND playoff_round_weeks IS NULL
      FROM public.leagues WHERE id = f.league_id)
    AND (SELECT playoff_start_week = 17 AND skipped_weeks = ARRAY[16] FROM public.league_seasons WHERE id = f.season_id)
    AND preview = (SELECT jsonb_agg(m ORDER BY id) FROM public.matchups m WHERE league_season_id = f.season_id),
    'failed changes preserve both settings records and every preview matchup');
  PERFORM pg_temp.reject_rules(format('SELECT public.update_league_settings_atomic(%L,%L)', f.league_id, '{"skipped_weeks":[]}'),
    'Skipped weeks cannot be restored.%', 'a break cannot be removed to fit a new plan');
  PERFORM pg_temp.reject_rules(format('SELECT public.update_league_settings_atomic(%L,%L)', f.league_id, '{"playoff_start_week":16.5}'),
    'Playoff start week must be a positive whole number.', 'a start between weeks is not rounded past a break');
  PERFORM public.update_league_configuration_atomic(f.league_id,
    '{"playoff_start_week":18,"playoff_entrants":4,"playoff_round_lengths":[1,2],"skipped_weeks":[17,16]}');
  PERFORM pg_temp.check_rules((SELECT playoff_start_week = 18 AND skipped_weeks = ARRAY[16,17]
    FROM public.league_seasons WHERE id = f.season_id), 'a simultaneous move later makes the former start skippable');
  PERFORM pg_temp.reject_playoff_break(f.league_id, '{"playoff_start_week":17}',
    'start-only change checks every saved break with explicit multiweek rounds');

  SELECT * INTO f FROM pg_temp.rules_fixture(2, 9544, 'setup');
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"skipped_weeks":[16]}');
  PERFORM pg_temp.reject_playoff_break(f.league_id, '{"playoff_start_week":16}', 'the two-team final cannot start on a break');
  PERFORM pg_temp.reject_playoff_break(f.league_id,
    '{"playoff_start_week":16,"playoff_entrants":2,"playoff_round_lengths":[1]}', 'explicit single-round final also refused');

  SELECT * INTO f FROM pg_temp.rules_fixture(4, 9544, 'setup');
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM pg_temp.reject_playoff_break(f.league_id, legacy || '{"skipped_weeks":[16]}'::jsonb, 'conflict in a single save');
  PERFORM public.update_league_configuration_atomic(f.league_id, legacy);
  PERFORM pg_temp.reject_playoff_break(f.league_id, '{"skipped_weeks":[16]}', 'saving the playoff plan first also protects the final');
  PERFORM public.update_league_settings_atomic(f.league_id, '{"playoff_entrants":4,"playoff_round_lengths":[1,1]}');
  -- An existing conflicting season must still accept unrelated changes and a repair, without restoring weeks.
  UPDATE public.league_seasons SET skipped_weeks = ARRAY[16] WHERE id = f.season_id;
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"weekly_add_limit":6,"skipped_weeks":[16],"playoff_start_week":15}');
  PERFORM pg_temp.check_rules((SELECT weekly_add_limit = 6 AND playoff_start_week = 15 FROM public.leagues WHERE id = f.league_id)
    AND (SELECT skipped_weeks = ARRAY[16] AND playoff_start_week = 15 FROM public.league_seasons WHERE id = f.season_id),
    'unchanged plan does not block an unrelated save or silently change the schedule');
  PERFORM pg_temp.reject_playoff_break(f.league_id, '{"playoff_round_lengths":[1,2]}',
    'round-only rescheduling cannot retain a conflict');
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"playoff_start_week":17}');
  PERFORM pg_temp.check_rules((SELECT playoff_start_week = 17 AND skipped_weeks = ARRAY[16]
    FROM public.league_seasons WHERE id = f.season_id), 'a commissioner can move a conflicting plan past the break');
END;
$$;

DO $$
DECLARE
  f record;
  draft public.drafts;
  bidder record;
  player uuid;
  nomination public.nominations;
  w int;
  token jsonb;
  games jsonb;
  champion uuid;
  next_id uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4, 9544, 'setup');
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.update_league_configuration_atomic(f.league_id, '{"skipped_weeks":[14]}');
  PERFORM public.update_league_configuration_atomic(f.league_id,
    '{"playoff_start_week":15,"playoff_total_weeks":2,"playoff_round_weeks":[1,1]}');
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  PERFORM pg_temp.check_rules((SELECT count(*) = 26 AND max(week_number) = 13 FROM public.matchups
    WHERE league_season_id = f.season_id), 'week 14 immediately before playoffs stays empty');

  -- A one-dollar budget closes each sale without a clock dependency.
  draft := public.start_auction_draft_atomic(f.league_id, p_budget_per_team => 1);
  FOR bidder IN SELECT m.id, m.user_id FROM public.draft_orders o JOIN public.league_members m ON m.id = o.member_id
    WHERE o.draft_id = draft.id ORDER BY o.position LOOP
    INSERT INTO public.players(first_name, last_name, position, eligible_positions, years_exp)
      VALUES ('Synthetic', gen_random_uuid()::text, 'PG', ARRAY['PG'], 5) RETURNING id INTO player;
    nomination := public.create_auction_nomination_atomic(draft.id, bidder.id, player, bidder.user_id);
    PERFORM public.place_auction_bid_atomic(draft.id, bidder.id, nomination.id, 1, bidder.user_id);
  END LOOP;
  PERFORM pg_temp.check_rules((SELECT count(*) = 4 FROM public.nominations WHERE draft_id = draft.id AND status = 'sold'),
    'all four teams draft a player');

  FOR w IN 1..16 LOOP
    CONTINUE WHEN w = 14;
    IF w >= 15 THEN
      PERFORM pg_temp.check_rules((public.apply_season_boundary_after_grace(f.league_id, f.season_id,
        CASE WHEN w = 15 THEN 'generate' ELSE 'advance' END, '9544-06-01 12:00-04')->>'applied')::boolean,
        'certified scores open playoff week ' || w);
    END IF;
    token := public.capture_score_inputs(f.season_id, w);
    SELECT jsonb_agg(jsonb_build_object('id', id, 'winner_member_id', home_member_id,
      'home_points', 91, 'away_points', 86, 'input_token', token)) INTO games
      FROM public.matchups WHERE league_season_id = f.season_id AND week_number = w;
    PERFORM public.finalize_score_week_atomic(f.league_id, f.season_id, w, games, '[]');
  END LOOP;
  SELECT winner_member_id INTO STRICT champion FROM public.matchups WHERE league_season_id = f.season_id
    AND matchup_type = 'playoff_final' AND week_number = 16 AND is_finalized AND winner_member_id = home_member_id;
  PERFORM pg_temp.reject_rules(format('SELECT public.update_league_settings_atomic(%L,%L)', f.league_id, '{"skipped_weeks":[1,14]}'),
    'Weeks cannot be voided after playoff seeds are frozen.', 'frozen seeds still protect regular season results');
  PERFORM pg_temp.reject_rules(format('SELECT public.update_league_settings_atomic(%L,%L)', f.league_id, '{"playoff_start_week":14}'),
    'The current schedule has started%', 'the started bracket lock still takes precedence');
  SELECT new_season_id INTO STRICT next_id FROM public.advance_season_atomic(f.league_id);
  PERFORM pg_temp.check_rules(public.view_league_history(f.league_id, f.member_ids[1])#>>'{seasons,0,champion,memberId}' = champion::text
    AND (SELECT count(*) = 4 FROM public.roster_players WHERE league_season_id = next_id),
    'the adjacent break leaves a champion in History and all four players in the next season');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
