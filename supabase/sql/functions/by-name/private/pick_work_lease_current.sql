-- Canonical SQL source for private.pick_work_lease_current.
-- Attached children inherit the parent's lease token, not its unique invocation key.
-- Lock the invocation owner first so every attached save uses the same parent-before-child order.
-- New leaves require the current publication generation and matching league; a genuine legacy root without
-- a generation stays valid only through its own invocation and the current publication source.
CREATE OR REPLACE FUNCTION private.pick_work_lease_current(
  p_work_id bigint,
  p_league_id uuid DEFAULT NULL,
  p_require_matching_league boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key','');
  owner_token uuid; current_source text;
BEGIN
  IF invocation IS NOT NULL THEN
    SELECT owner.lease_token INTO owner_token FROM private.work_items owner
      WHERE owner.invocation_key=invocation::uuid AND owner.status='running' AND owner.lease_until>clock_timestamp()
        AND owner.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  RETURN EXISTS(
    SELECT 1 FROM private.work_items item
    WHERE item.id=p_work_id AND item.status='running' AND item.lease_until>clock_timestamp()
      AND item.kind IN ('pick-slot-projections','pick-predictions')
      AND (p_league_id IS NULL OR item.league_id IS NULL OR item.league_id=p_league_id)
      AND (NOT p_require_matching_league OR item.league_id=p_league_id)
      AND (item.kind<>'pick-predictions' OR (
        item.payload->>'sourceVersion'=current_source AND (
          (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
            AND (item.league_id IS NULL OR p_league_id IS NULL OR item.league_id=p_league_id))
          OR (COALESCE(item.payload->>'generation','')='' AND item.league_id IS NULL
            AND invocation IS NOT NULL AND item.invocation_key=invocation::uuid))))
      AND (invocation IS NULL OR item.lease_token=owner_token)
    FOR SHARE
  );
END;
$$;
