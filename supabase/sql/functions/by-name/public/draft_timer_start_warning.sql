-- Canonical SQL source for public.draft_timer_start_warning.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.draft_timer_start_warning(
  p_league_id uuid,
  p_rounds int DEFAULT 3,
  p_pick_timer_seconds int DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_season_year int;
  v_picks int;
  v_cutoff timestamptz;
  v_finish timestamptz;
  v_official_timer boolean := private.is_official_rookie_timer_league(p_league_id);
  v_max_timer_seconds int := CASE WHEN v_official_timer THEN 1209600 ELSE 604800 END;
  v_timer_seconds int := COALESCE(p_pick_timer_seconds, private.league_rookie_pick_timer_seconds(p_league_id));
BEGIN
  IF p_rounds IS NULL OR p_rounds < 1 OR p_rounds > 3 THEN
    RAISE EXCEPTION 'Rookie draft rounds must be between 1 and 3.';
  END IF;
  IF v_timer_seconds < 60 OR v_timer_seconds > v_max_timer_seconds THEN
    RAISE EXCEPTION 'Draft timer seconds must be between 60 and %.', v_max_timer_seconds;
  END IF;
  SELECT season_year INTO v_season_year FROM league_seasons WHERE league_id = p_league_id AND is_current;
  IF NOT FOUND THEN RAISE EXCEPTION 'No active season for this league'; END IF;
  SELECT count(*) * p_rounds INTO v_picks FROM league_members WHERE league_id = p_league_id;
  v_cutoff := private.draft_timer_opening_night_cutoff(v_season_year);
  v_finish := clock_timestamp() + make_interval(secs => v_picks::double precision * v_timer_seconds);
  RETURN jsonb_build_object(
    'code', CASE WHEN v_official_timer THEN NULL
                 WHEN v_cutoff IS NULL THEN 'opening_night_unpublished'
                 WHEN v_finish >= v_cutoff THEN 'opening_night_overrun' ELSE NULL END,
    'openingNightCutoff', v_cutoff,
    'estimatedFinishAt', v_finish,
    'remainingPicks', v_picks,
    'timerSeconds', v_timer_seconds
  );
END;
$$;
