-- Canonical SQL source for public.complete_lineup_refill.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
