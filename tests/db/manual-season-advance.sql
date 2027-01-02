BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  advance text;
  result jsonb;
  final_id uuid;
  champion uuid;
  next_id uuid;
  history jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4, 9537);
  INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
    SELECT 9537, w, date '9537-01-01' + (w-1)*7, date '9537-01-07' + (w-1)*7 FROM generate_series(1, 3) w;
  UPDATE public.leagues SET playoff_start_week = 2 WHERE id = f.league_id;
  PERFORM public.replace_regular_season_matchups_atomic(f.league_id, f.season_id);
  PERFORM public.finalize_score_week_atomic(f.league_id, f.season_id, 1, (
    SELECT jsonb_agg(jsonb_build_object('id', id, 'winner_member_id', home_member_id,
      'home_points', 99, 'away_points', 80, 'input_token', public.capture_score_inputs(f.season_id, 1)))
    FROM public.matchups WHERE league_season_id = f.season_id AND week_number = 1
  ), '[]');
  result := public.apply_season_boundary_after_grace(f.league_id, f.season_id, 'generate', '9537-01-10 12:00-05');
  PERFORM pg_temp.check_rules((result->>'applied')::boolean AND (SELECT count(*) = 2 FROM public.matchups
    WHERE league_season_id = f.season_id AND matchup_type = 'playoff_semifinal' AND NOT is_finalized),
    'regular season results open two semifinals');

  advance := format('SELECT public.advance_season_atomic(%L)', f.league_id);
  PERFORM pg_temp.reject_rules(advance, '%championship%', 'cannot skip unfinished semifinals');
  UPDATE public.matchups SET is_finalized = true, winner_member_id = home_member_id, finalized_at = now()
    WHERE league_season_id = f.season_id AND matchup_type = 'playoff_semifinal';
  PERFORM pg_temp.reject_rules(advance, '%championship%', 'completed semifinals are not a championship');
  PERFORM public.advance_playoff_bracket_atomic(f.league_id);
  SELECT id, home_member_id INTO STRICT final_id, champion FROM public.matchups
    WHERE league_season_id = f.season_id AND matchup_type = 'playoff_final';
  UPDATE public.matchups SET winner_member_id = champion WHERE id = final_id;
  PERFORM pg_temp.reject_rules(advance, '%championship%', 'a provisional winner is not final');
  UPDATE public.matchups SET is_finalized = true, finalized_at = now(), winner_member_id = NULL WHERE id = final_id;
  PERFORM pg_temp.reject_rules(advance, '%championship%', 'a final without a winner cannot close the season');
  UPDATE public.matchups SET winner_member_id = champion, is_voided = true WHERE id = final_id;
  PERFORM pg_temp.reject_rules(advance, '%championship%', 'a voided final cannot crown the champion');
  PERFORM pg_temp.check_rules((SELECT count(*) = 1 AND bool_and(is_current) FROM public.league_seasons
    WHERE league_id = f.league_id) AND (SELECT status = 'playoffs' FROM public.leagues WHERE id = f.league_id),
    'refusal leaves the same playoffs open');

  UPDATE public.matchups SET is_voided = false WHERE id = final_id;
  result := public.apply_season_boundary_after_grace(f.league_id, f.season_id, 'rollover');
  PERFORM pg_temp.check_rules(NOT (result->>'applied')::boolean, 'automatic rollover still waits after the final');
  SELECT new_season_id INTO STRICT next_id FROM public.advance_season_atomic(f.league_id);
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  history := public.view_league_history(f.league_id, f.member_ids[1])->'seasons';
  PERFORM pg_temp.check_rules((SELECT is_current FROM public.league_seasons WHERE id = next_id)
    AND (SELECT NOT is_current FROM public.league_seasons WHERE id = f.season_id)
    AND jsonb_array_length(history) = 1 AND (history->0->>'id')::uuid = f.season_id
    AND (history->0->'champion'->>'memberId')::uuid = champion,
    'manual rollover before automatic grace ends keeps the champion in History');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
