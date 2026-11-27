-- Canonical SQL source for private.rookie_pick_timer_default_seconds.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.rookie_pick_timer_default_seconds(p_league_id uuid)
RETURNS int
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_league_id = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid THEN 1209600 ELSE 60 END
$$;
