-- Canonical SQL source for private.is_official_rookie_timer_league.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.is_official_rookie_timer_league(p_league_id uuid)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT p_league_id IS NOT DISTINCT FROM 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid
$$;
