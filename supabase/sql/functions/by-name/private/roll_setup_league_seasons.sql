-- Canonical SQL source for private.roll_setup_league_seasons.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.roll_setup_league_seasons(p_now timestamptz DEFAULT now())
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_target_year int := private.setup_season_year_et(p_now);
  v_league_id uuid;
  v_rolled int := 0;
BEGIN
  FOR v_league_id IN
    SELECT season.league_id
      FROM public.league_seasons AS season
      JOIN public.leagues AS league ON league.id = season.league_id
     WHERE season.is_current AND season.season_year < v_target_year
       AND league.status = 'setup' AND league.deleted_at IS NULL
     ORDER BY season.league_id
  LOOP
    IF private.roll_setup_league_season(v_league_id, v_target_year) THEN
      v_rolled := v_rolled + 1;
    END IF;
  END LOOP;
  RETURN v_rolled;
END;
$$;
