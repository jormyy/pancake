-- Canonical SQL source for private.pick_work_lease_current.
-- Attached children inherit the parent's lease token, not its unique invocation key.
-- Lock the invocation owner first so every attached save uses the same parent-before-child order.
-- New leaves require the current publication generation and matching league; a genuine legacy root without
-- a generation stays valid only through its own invocation and the current publication source.
CREATE OR REPLACE FUNCTION private.pick_work_lease_current(
  p_work_id bigint,
  p_league_id uuid DEFAULT NULL,
  p_require_matching_league boolean DEFAULT false,
  p_allow_legacy_root boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key','');
  owner_token uuid; current_source text; v_item private.work_items%ROWTYPE;
BEGIN
  IF invocation IS NOT NULL THEN
    SELECT owner.lease_token INTO owner_token FROM private.work_items owner
      WHERE owner.invocation_key=invocation::uuid AND owner.status='running' AND owner.lease_until>clock_timestamp()
        AND owner.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  SELECT * INTO v_item FROM private.work_items item WHERE item.id=p_work_id AND item.status='running'
    AND item.lease_until>clock_timestamp() AND item.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Modern attached children carry the parent's token without a key of their own, so a missing header cannot
  -- authenticate them; genuine legacy rows have neither an invocation key nor a keyed owner on their token.
  -- Children attached by the modern batch path carry positive owner identity. After cascading owner deletion no
  -- keyed owner remains, so absence of an owner can no longer be treated as legacy; marker-less rows keep legacy support.
  IF v_item.invocation_key IS NULL AND NULLIF(v_item.payload->>'ownerInvocation','') IS NOT NULL THEN
    IF invocation IS NULL OR v_item.payload->>'ownerInvocation' IS DISTINCT FROM invocation THEN RETURN false; END IF;
  END IF;
  IF invocation IS NULL THEN
    IF EXISTS(SELECT 1 FROM private.work_items owner WHERE owner.lease_token=v_item.lease_token
      AND owner.invocation_key IS NOT NULL AND owner.status='running' AND owner.lease_until>clock_timestamp()) THEN
      RETURN false;
    END IF;
  ELSIF v_item.lease_token IS DISTINCT FROM owner_token THEN
    RETURN false;
  END IF;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  -- A save must name its league; a coordinator or legacy root cannot satisfy a league-bound save.
  IF p_league_id IS NULL THEN
    IF p_require_matching_league THEN RETURN false; END IF;
    IF v_item.kind='pick-slot-projections' THEN RETURN true; END IF;
    RETURN COALESCE(v_item.payload->>'sourceVersion'=current_source
      AND (COALESCE(v_item.payload->>'generation','')=COALESCE(private.pick_source_generation(),'')
        OR (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL
          AND invocation IS NOT NULL AND v_item.invocation_key=invocation::uuid)),false);
  END IF;
  IF v_item.league_id IS NULL THEN
    -- The released atomic save passes its keyed root work id for every league. Identify that call positively:
    -- current source and either the old missing generation or the current generation; history and other saves stay fenced.
    IF p_require_matching_league AND p_allow_legacy_root AND v_item.invocation_key IS NOT NULL THEN
      IF v_item.kind='pick-predictions' AND v_item.payload->>'sourceVersion'=current_source
        AND (COALESCE(v_item.payload->>'generation','')=''
          OR v_item.payload->>'generation'=COALESCE(private.pick_source_generation(),'')) THEN RETURN true; END IF;
    END IF;
    RETURN false;
  END IF;
  IF v_item.league_id IS DISTINCT FROM p_league_id THEN RETURN false; END IF;
  IF v_item.kind='pick-slot-projections' THEN
    RETURN true;
  END IF;
  RETURN COALESCE(v_item.payload->>'sourceVersion'=current_source
    AND COALESCE(v_item.payload->>'generation','')=COALESCE(private.pick_source_generation(),'')
    AND v_item.league_id=p_league_id,false);
END;
$$;
