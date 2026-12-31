-- Canonical SQL source for public.edit_waiver_bid_atomic.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.edit_waiver_bid_atomic(
  p_claim_id uuid,
  p_member_id uuid,
  p_user_id uuid,
  p_bid_amount int,
  p_legacy_edit boolean DEFAULT false,
  p_legacy_drop_player_id uuid DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  receipt jsonb;
  current_drop uuid;
BEGIN
  -- A queued edit can already have committed before the API upgrade. Its old drop
  -- belongs only in the original receipt, never in the write.
  IF p_legacy_edit THEN
    receipt := private.request_begin('public.edit_waiver_claim_atomic',
      jsonb_build_array(p_claim_id, p_member_id, p_user_id, p_legacy_drop_player_id, p_bid_amount, NULL, NULL, NULL));
  ELSE
    receipt := private.request_begin('public.edit_waiver_bid_atomic',
      jsonb_build_array(p_claim_id, p_member_id, p_user_id, p_bid_amount));
  END IF;
  IF (receipt->>'replay')::boolean THEN RETURN; END IF;

  -- Full edits take this same season lock. Use a fresh statement after waiting,
  -- leaving roster and claim row locks in the editor's normal order.
  PERFORM pg_advisory_xact_lock(hashtext(league_id::text), hashtext(league_season_id::text))
    FROM public.waiver_claims
   WHERE id = p_claim_id AND member_id = p_member_id AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending waiver claim not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT drop_player_id INTO current_drop FROM public.waiver_claims
   WHERE id = p_claim_id AND member_id = p_member_id AND status = 'pending';
  PERFORM public.edit_waiver_claim_atomic(p_claim_id, p_member_id, p_user_id, current_drop, p_bid_amount);
  PERFORM private.request_finish(receipt, 'null'::jsonb);
END;
$$;
