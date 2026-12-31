-- Canonical SQL source for private.score_week_is_excluded.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.score_week_is_excluded(p_season_id uuid, p_week int)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Both writers hold the league and season locks. An older worker can reach
  -- either one after a preview has been archived and the next draft started.
  SELECT p_week = ANY(s.skipped_weeks) OR s.setup_preview OR (
    s.is_current AND l.status = 'setup' AND s.playoff_round_weeks IS NOT NULL
    AND s.playoff_start_week = 1 + cardinality(s.skipped_weeks)
  )
  FROM public.league_seasons s JOIN public.leagues l ON l.id = s.league_id
  WHERE s.id = p_season_id;
$$;
