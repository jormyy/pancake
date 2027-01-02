-- Canonical SQL source for public.apply_season_boundary_after_grace.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.apply_season_boundary_after_grace(
  p_league_id uuid,
  p_league_season_id uuid,
  p_action text,
  p_reference_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start int;
  v_year int;
  v_skipped_weeks int[];
  v_unseeded boolean;
  v_type matchup_type;
  v_count int;
  v_ready boolean;
  v_latest timestamptz;
  v_result jsonb;
  v_next record;
  v_week int;
  v_input_token jsonb;
  v_round int;
  v_last_game_date date;
  v_end_week int;
  v_start_week int;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('generate', 'advance', 'rollover') OR p_reference_at IS NULL THEN
    RAISE EXCEPTION 'Invalid automatic season boundary request.' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  SELECT COALESCE(season.playoff_start_week, league.playoff_start_week), season.season_year, season.skipped_weeks,
      league.status IN ('active', 'playoffs') AND league.deleted_at IS NULL
        AND season.playoff_seed_member_ids IS NULL AND season.playoff_bracket_seed_ids IS NULL
    INTO v_start, v_year, v_skipped_weeks, v_unseeded
    FROM public.league_seasons season JOIN public.leagues league ON league.id = season.league_id
    WHERE season.id = p_league_season_id AND season.league_id = p_league_id AND season.is_current
    FOR UPDATE OF season;
  IF NOT FOUND THEN RETURN jsonb_build_object('applied', false); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(p_league_season_id::text));
  PERFORM 1 FROM public.matchups WHERE league_season_id = p_league_season_id ORDER BY id FOR UPDATE;

  IF p_action = 'generate' THEN
    IF EXISTS(SELECT 1 FROM public.matchups WHERE league_season_id = p_league_season_id AND matchup_type <> 'regular_season') THEN
      RETURN jsonb_build_object('applied', false);
    END IF;
    v_type := 'regular_season';
  ELSIF p_action = 'advance' THEN
    IF EXISTS(SELECT 1 FROM public.matchups WHERE league_season_id = p_league_season_id AND matchup_type = 'playoff_final') THEN
      RETURN jsonb_build_object('applied', false);
    END IF;
    SELECT max(playoff_round) INTO v_round FROM public.matchups WHERE league_season_id=p_league_season_id;
    v_type := CASE WHEN EXISTS(SELECT 1 FROM public.matchups WHERE league_season_id = p_league_season_id AND matchup_type = 'playoff_semifinal')
      THEN 'playoff_semifinal'::matchup_type ELSE 'playoff_quarterfinal'::matchup_type END;
  ELSE
    v_type := 'playoff_final';
  END IF;

  SELECT count(*), bool_and(is_finalized IS TRUE AND (v_type = 'regular_season' OR winner_member_id IS NOT NULL)), max(finalized_at)
    INTO v_count, v_ready, v_latest
    FROM public.matchups WHERE league_season_id = p_league_season_id AND NOT is_voided AND (CASE WHEN v_round IS NOT NULL THEN playoff_round=v_round ELSE matchup_type=v_type END)
      AND (v_type <> 'regular_season' OR week_number < v_start);
  IF p_action = 'generate' AND v_start > 1 AND v_count = 0 THEN
    -- Skipping before scheduling leaves no rows. Skipping afterwards voids
    -- rows and zeros their points, but cannot erase a prior score certificate.
    IF NOT v_unseeded OR cardinality(v_skipped_weeks) <> v_start - 1
       OR (SELECT count(*) FROM public.season_weeks
            WHERE season_year = v_year AND week_number BETWEEN 1 AND v_start - 1
              AND week_number = ANY(v_skipped_weeks)) <> v_start - 1
       OR EXISTS (SELECT FROM private.score_week_certificates WHERE league_season_id = p_league_season_id)
       OR EXISTS (SELECT FROM private.retired_score_inputs WHERE league_season_id = p_league_season_id)
       OR EXISTS (SELECT FROM public.matchups WHERE league_season_id = p_league_season_id AND (
            NOT is_voided OR week_number NOT BETWEEN 1 AND v_start - 1
            OR is_finalized OR finalized_at IS NOT NULL OR winner_member_id IS NOT NULL OR score_read_started_at IS NOT NULL
            OR COALESCE(home_points, 0) <> 0 OR COALESCE(away_points, 0) <> 0
            OR home_max_possible_points IS NOT NULL OR away_max_possible_points IS NOT NULL)) THEN
      RETURN jsonb_build_object('applied', false);
    END IF;
  ELSIF NOT (p_action = 'generate' AND v_start = 1) AND
      (v_count = 0 OR v_ready IS DISTINCT FROM true
        OR (p_action = 'rollover' AND v_latest > p_reference_at - interval '48 hours')) THEN
    RETURN jsonb_build_object('applied', false);
  END IF;

  IF (p_action = 'generate' AND v_start > 1) OR p_action = 'advance' THEN
    IF p_action = 'generate' THEN
      v_end_week := v_start - 1;
      v_start_week := v_end_week;
    ELSE
      SELECT min(week_number), max(COALESCE(end_week_number, week_number)) INTO v_start_week, v_end_week
        FROM public.matchups WHERE league_season_id = p_league_season_id AND NOT is_voided
          AND (CASE WHEN v_round IS NOT NULL THEN playoff_round = v_round ELSE matchup_type = v_type END);
    END IF;
    SELECT COALESCE(max(game.game_date), max(week.week_end)) INTO v_last_game_date
      FROM public.season_weeks AS week
      LEFT JOIN public.nba_games AS game
        ON game.season_year = week.season_year
       AND game.game_date BETWEEN week.week_start AND week.week_end
       AND public.is_regular_season_game_id(game.nba_game_id)
       AND private.lineup_game_available(game.status, game.game_status_text)
     WHERE week.season_year = v_year AND week.week_number BETWEEN v_start_week AND v_end_week;
    IF v_last_game_date IS NULL OR (p_reference_at AT TIME ZONE 'America/New_York')::date
        <= v_last_game_date + 1 THEN
      RETURN jsonb_build_object('applied', false);
    END IF;
  END IF;

  -- Keep input revisions locked through the transition. Missing legacy
  -- certificates require an actual replay, never a timestamp backfill.
  FOR v_week IN SELECT DISTINCT week_number FROM public.matchups
      WHERE league_season_id = p_league_season_id AND NOT is_voided
        AND ((CASE WHEN v_round IS NOT NULL THEN playoff_round=v_round ELSE matchup_type=v_type END) OR (p_action = 'rollover' AND matchup_type = 'regular_season'))
        AND (matchup_type <> 'regular_season' OR week_number < v_start) ORDER BY week_number LOOP
    SELECT input_token INTO v_input_token FROM private.score_week_certificates
      WHERE league_season_id = p_league_season_id AND week_number = v_week;
    IF NOT private.lock_current_score_inputs(p_league_season_id, v_week, v_input_token) THEN
      RETURN jsonb_build_object('applied', false, 'reason', 'stale_score_inputs', 'retryable', true);
    END IF;
  END LOOP;

  IF p_action = 'generate' THEN
    v_result := public.generate_playoff_bracket_atomic(p_league_id);
    UPDATE public.leagues SET status = 'playoffs' WHERE id = p_league_id AND status = 'active';
  ELSIF p_action = 'advance' THEN
    v_result := public.advance_playoff_bracket_atomic(p_league_id);
  ELSE
    SELECT * INTO v_next FROM public.advance_season_atomic(p_league_id);
    RETURN jsonb_build_object('applied', true, 'new_season_id', v_next.new_season_id, 'new_year', v_next.new_year);
  END IF;
  RETURN jsonb_build_object('applied', COALESCE((v_result->>'inserted')::int, 0) > 0);
END;
$$;
