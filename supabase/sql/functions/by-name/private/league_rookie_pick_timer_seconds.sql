-- Canonical SQL source for private.league_rookie_pick_timer_seconds.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.league_rookie_pick_timer_seconds(p_league_id uuid)
RETURNS int
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN NOT private.is_official_rookie_timer_league(p_league_id) THEN 60
              WHEN league.rookie_pick_timer_unlimited IS TRUE THEN NULL
              ELSE COALESCE(league.rookie_pick_timer_seconds, 1209600) END
    FROM (SELECT p_league_id AS id) AS requested
    LEFT JOIN public.leagues AS league ON league.id = requested.id
$$;
