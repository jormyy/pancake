-- Canonical SQL source for private.retain_forecast_season_points.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.retain_forecast_season_points(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.league_id,r.season_year,r.player_id FROM private.forecast_season_points r
    WHERE NOT EXISTS(SELECT 1 FROM public.league_seasons s
        WHERE s.league_id=r.league_id AND s.season_year=r.season_year AND s.is_current)
      OR NOT EXISTS(SELECT 1 FROM public.season_weeks w WHERE w.season_year=r.season_year
        AND w.week_end>=(p_now AT TIME ZONE 'America/New_York')::date-30)
    LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.forecast_season_points r USING victims v
    WHERE r.league_id=v.league_id AND r.season_year=v.season_year AND r.player_id=v.player_id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.forecast_season_points',v_count);
END;
$$;
