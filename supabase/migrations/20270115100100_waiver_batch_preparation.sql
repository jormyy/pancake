SET lock_timeout = '5s';
SET statement_timeout = '2min';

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
REVOKE ALL ON FUNCTION private.due_waiver_claims(date) FROM PUBLIC, anon, authenticated, service_role;

-- Canonical SQL source for public.count_due_waiver_claims.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.count_due_waiver_claims(p_process_date date)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM private.due_waiver_claims(p_process_date);
$$;

-- Canonical SQL source for public.process_waiver_batch.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.process_waiver_batch(
  p_process_date date,
  p_limit integer,
  p_prepared jsonb,
  p_timezone text DEFAULT NULL
)
RETURNS TABLE(processed boolean, prepare_timezone text, prepare_day date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  claim_ids uuid[];
  outcomes boolean[];
BEGIN
  -- The requested zone gets its nightly run even with no claims. Any drain can
  -- reach other zones too, including a midnight crossed between two batches.
  RETURN QUERY
    WITH zones AS (
      SELECT due.timezone FROM private.due_waiver_claims(p_process_date) due
      UNION SELECT p_timezone WHERE p_timezone IS NOT NULL
    )
    SELECT false, z.timezone, (now() AT TIME ZONE z.timezone)::date
      FROM zones z
     WHERE p_prepared->z.timezone IS DISTINCT FROM to_jsonb((now() AT TIME ZONE z.timezone)::date)
     ORDER BY z.timezone;
  IF FOUND THEN RETURN; END IF;

  -- now() is fixed for the transaction, but at READ COMMITTED a league can
  -- change zones between the scan and the drain. Roll back rather than award
  -- a claim outside the prepared runs; a retry will discover the new zone.
  SELECT array_agg(batch.claim_id), array_agg(batch.processed) INTO claim_ids, outcomes
    FROM public.process_due_waiver_claims_atomic(p_process_date, p_limit) batch;
  IF EXISTS (
    SELECT FROM public.waiver_claims c JOIN public.leagues l ON l.id = c.league_id
    CROSS JOIN LATERAL (SELECT coalesce(l.timezone, 'America/Los_Angeles') AS timezone) z
    WHERE c.id = ANY(claim_ids)
      AND p_prepared->z.timezone IS DISTINCT FROM to_jsonb((now() AT TIME ZONE z.timezone)::date)
  ) THEN
    RAISE EXCEPTION 'Waiver run changed during preparation.' USING ERRCODE = '40001';
  END IF;
  RETURN QUERY SELECT unnest(outcomes), NULL::text, NULL::date;
END;
$$;
REVOKE ALL ON FUNCTION public.process_waiver_batch(date, integer, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_waiver_batch(date, integer, jsonb, text) TO service_role;

RESET statement_timeout;
RESET lock_timeout;
