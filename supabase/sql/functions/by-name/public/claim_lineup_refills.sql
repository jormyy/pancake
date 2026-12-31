-- Canonical SQL source for public.claim_lineup_refills.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.claim_lineup_refills(p_limit integer DEFAULT 1)
RETURNS TABLE(member_id uuid, league_id uuid, league_season_id uuid, requested_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_invocation uuid := nullif(nullif(current_setting('request.headers', true), '')::jsonb->>'x-pancake-work-key', '')::uuid;
BEGIN
  IF v_invocation IS NOT NULL AND NOT EXISTS (
    SELECT FROM private.work_items WHERE invocation_key = v_invocation AND kind = 'lineup-refill'
      AND status = 'running' AND lease_until > clock_timestamp() FOR SHARE
  ) THEN RETURN; END IF;

  DELETE FROM private.lineup_refill_requests r
   WHERE NOT EXISTS (
     SELECT 1 FROM public.lineup_optimizer_settings s
      WHERE s.league_id = r.league_id AND s.league_season_id = r.league_season_id
        AND s.member_id = r.member_id AND s.enabled
   );
  -- The released worker echoes requested_at. Give each attempt a distinct receipt and
  -- keep it in claimed_at when a newer roster write replaces requested_at.
  RETURN QUERY
  UPDATE private.lineup_refill_requests r SET claimed_at = due.receipt, requested_at = due.receipt
    FROM (
      SELECT q.member_id, greatest(clock_timestamp(), q.requested_at + interval '1 microsecond') AS receipt
        FROM private.lineup_refill_requests q
       WHERE q.claimed_at IS NULL OR (q.claimed_at + interval '10 minutes' <= clock_timestamp()
         -- A heartbeat can outlive the timeout. Workers started after the claim cannot
         -- own it; two such retries must not keep deferring to each other.
         AND NOT EXISTS (
           SELECT FROM private.work_items w
             LEFT JOIN public.edge_invocations i ON i.invocation_key = w.invocation_key
            WHERE w.kind = 'lineup-refill' AND w.status = 'running'
              AND coalesce(i.worker_started_at <= q.claimed_at, w.invocation_key IS DISTINCT FROM v_invocation)
         ))
       ORDER BY q.requested_at, q.member_id
       LIMIT greatest(1, least(p_limit, 20))
       FOR UPDATE SKIP LOCKED
    ) due
   WHERE r.member_id = due.member_id
  RETURNING r.member_id, r.league_id, r.league_season_id, r.requested_at;
  IF NOT FOUND THEN PERFORM private.ensure_lineup_refill_queued(); END IF;
END;
$$;
