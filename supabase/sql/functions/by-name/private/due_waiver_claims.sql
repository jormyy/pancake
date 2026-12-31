-- Canonical SQL source for private.due_waiver_claims.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.due_waiver_claims(p_process_date date)
RETURNS TABLE(claim_id uuid, timezone text) LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT candidate.id, coalesce(league.timezone, 'America/Los_Angeles')
  FROM public.waiver_claims candidate
  JOIN public.leagues league ON league.id=candidate.league_id AND league.status IN ('active','playoffs','offseason')
  JOIN public.league_seasons season ON season.id=candidate.league_season_id AND season.is_current
  WHERE candidate.status='pending' AND candidate.process_date<=p_process_date
    AND (candidate.process_date + time '00:00') AT TIME ZONE coalesce(league.timezone, 'America/Los_Angeles') <= now()
    AND NOT EXISTS (SELECT 1 FROM public.waiver_wire_log wire WHERE wire.league_id=candidate.league_id
      AND wire.league_season_id=candidate.league_season_id AND wire.player_id=candidate.player_id
      AND wire.cleared_at IS NULL AND wire.clears_at > (candidate.process_date + time '00:00') AT TIME ZONE coalesce(league.timezone, 'America/Los_Angeles'));
$$;
