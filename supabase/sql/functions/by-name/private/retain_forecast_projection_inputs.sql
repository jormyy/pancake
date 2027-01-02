-- Canonical SQL source for private.retain_forecast_projection_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.retain_forecast_projection_inputs(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.matchup_id,r.game_date FROM private.forecast_projection_inputs r
    WHERE r.game_date<(p_now AT TIME ZONE 'America/New_York')::date-7
    ORDER BY r.game_date,r.matchup_id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.forecast_projection_inputs r USING victims v
    WHERE r.matchup_id=v.matchup_id AND r.game_date=v.game_date;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.forecast_projection_inputs',v_count);
END;
$$;
