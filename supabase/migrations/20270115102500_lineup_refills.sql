BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.ensure_lineup_refill_queued()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_due timestamptz;
  v_job record;
BEGIN
  -- A parent retry can finish empty before its abandoned child times out.
  SELECT min(greatest(now() + interval '15 seconds', claimed_at + interval '10 minutes'))
    INTO v_due FROM private.lineup_refill_requests;
  IF v_due IS NULL THEN RETURN; END IF;

  -- Only depend on a wakeup the dispatcher cannot consume before this request commits.
  SELECT id, status, due_at INTO v_job FROM private.work_items
   WHERE kind = 'lineup-refill' AND status IN ('pending', 'failed')
   ORDER BY due_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    IF v_job.status = 'pending' AND v_job.due_at > v_due THEN
      UPDATE private.work_items SET due_at = v_due WHERE id = v_job.id;
    END IF;
    RETURN;
  END IF;
  PERFORM private.work_enqueue('lineup-refill', gen_random_uuid()::text, v_due,
    jsonb_build_object('mode', 'roster_refill', 'queuedAt', clock_timestamp()));
END;
$$;

CREATE OR REPLACE FUNCTION private.request_lineup_refill(p_league_id uuid, p_league_season_id uuid, p_member_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.lineup_optimizer_settings s
      JOIN public.league_seasons ls ON ls.id = s.league_season_id AND ls.is_current
      JOIN public.leagues l ON l.id = s.league_id AND l.status IN ('active', 'playoffs') AND l.deleted_at IS NULL
     WHERE s.league_id = p_league_id AND s.league_season_id = p_league_season_id
       AND s.member_id = p_member_id AND s.enabled
  ) THEN RETURN; END IF;
  INSERT INTO private.lineup_refill_requests(member_id, league_id, league_season_id, requested_at)
  VALUES (p_member_id, p_league_id, p_league_season_id, clock_timestamp())
  ON CONFLICT (member_id) DO UPDATE SET league_id = EXCLUDED.league_id,
    league_season_id = EXCLUDED.league_season_id,
    -- The timestamp passed to INSERT may predate a claim we waited behind.
    requested_at = greatest(EXCLUDED.requested_at, lineup_refill_requests.requested_at + interval '1 microsecond');
  PERFORM private.ensure_lineup_refill_queued();
END;
$$;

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

CREATE OR REPLACE FUNCTION public.complete_lineup_refill(p_member_id uuid, p_requested_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_invocation uuid := nullif(nullif(current_setting('request.headers', true), '')::jsonb->>'x-pancake-work-key', '')::uuid;
BEGIN
  IF v_invocation IS NOT NULL AND NOT EXISTS (
    SELECT FROM private.work_items WHERE invocation_key = v_invocation AND kind = 'lineup-refill'
      AND status = 'running' AND lease_until > clock_timestamp() FOR SHARE
  ) THEN RETURN; END IF;

  DELETE FROM private.lineup_refill_requests
   WHERE member_id = p_member_id AND requested_at = p_requested_at AND claimed_at IS NOT NULL;
  IF NOT FOUND THEN
    UPDATE private.lineup_refill_requests SET claimed_at = NULL
     WHERE member_id = p_member_id AND claimed_at = p_requested_at AND requested_at <> p_requested_at;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  PERFORM private.ensure_lineup_refill_queued();
END;
$$;

-- Recover requests whose last retry already finished before this migration.
SELECT private.ensure_lineup_refill_queued();

COMMIT;
