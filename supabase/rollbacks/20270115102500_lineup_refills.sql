BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.ensure_lineup_refill_queued()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.lineup_refill_requests
     WHERE claimed_at IS NULL OR claimed_at < clock_timestamp() - interval '10 minutes'
  ) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM private.work_items WHERE kind = 'lineup-refill' AND status IN ('pending', 'failed')) THEN
    RETURN;
  END IF;
  PERFORM private.work_enqueue('lineup-refill', gen_random_uuid()::text, now() + interval '15 seconds',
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
    league_season_id = EXCLUDED.league_season_id, requested_at = EXCLUDED.requested_at;
  PERFORM private.ensure_lineup_refill_queued();
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_lineup_refills(p_limit integer DEFAULT 1)
RETURNS TABLE(member_id uuid, league_id uuid, league_season_id uuid, requested_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM private.lineup_refill_requests r
   WHERE NOT EXISTS (
     SELECT 1 FROM public.lineup_optimizer_settings s
      WHERE s.league_id = r.league_id AND s.league_season_id = r.league_season_id
        AND s.member_id = r.member_id AND s.enabled
   );
  RETURN QUERY
  UPDATE private.lineup_refill_requests r SET claimed_at = clock_timestamp()
    FROM (
      SELECT q.member_id FROM private.lineup_refill_requests q
       WHERE q.claimed_at IS NULL OR q.claimed_at < clock_timestamp() - interval '10 minutes'
       ORDER BY q.requested_at, q.member_id
       LIMIT greatest(1, least(p_limit, 20))
       FOR UPDATE SKIP LOCKED
    ) due
   WHERE r.member_id = due.member_id
  RETURNING r.member_id, r.league_id, r.league_season_id, r.requested_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_lineup_refill(p_member_id uuid, p_requested_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM private.lineup_refill_requests
   WHERE member_id = p_member_id AND requested_at = p_requested_at;
  UPDATE private.lineup_refill_requests SET claimed_at = NULL
   WHERE member_id = p_member_id AND requested_at <> p_requested_at;
  PERFORM private.ensure_lineup_refill_queued();
END;
$$;

COMMIT;
