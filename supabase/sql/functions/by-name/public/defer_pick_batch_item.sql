-- Return a freshly attached batch child to due work without spending an attempt or recording a failure. Used when
-- the invocation cannot start expensive work inside its approved headroom.
CREATE OR REPLACE FUNCTION public.defer_pick_batch_item(p_work_id bigint,p_parent_work_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE; v_invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key',''); v_owner uuid;
BEGIN
  -- Publication state is acquired before work lease rows, matching publication and finish lock order.
  PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR SHARE;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running'
    AND lease_until>clock_timestamp() AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running'
    AND lease_until>clock_timestamp() AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF parent.id IS NULL OR item.id IS NULL OR item.id=parent.id OR item.lease_token IS DISTINCT FROM parent.lease_token
    THEN RETURN false; END IF;
  IF item.invocation_key IS NOT NULL THEN RETURN false; END IF;
  IF NULLIF(item.payload->>'ownerInvocation','') IS NOT NULL AND (v_invocation IS NULL
    OR item.payload->>'ownerInvocation' IS DISTINCT FROM v_invocation) THEN RETURN false; END IF;
  IF v_invocation IS NULL THEN
    IF parent.invocation_key IS NOT NULL THEN RETURN false; END IF;
    -- An unkeyed sibling sharing a live keyed owner's token is not a genuine legacy pair.
    IF EXISTS(SELECT 1 FROM private.work_items owner WHERE owner.lease_token=parent.lease_token
      AND owner.invocation_key IS NOT NULL AND owner.status='running'
      AND owner.lease_until>clock_timestamp()) THEN RETURN false; END IF;
  ELSE
    SELECT owner.lease_token INTO v_owner FROM private.work_items owner
      WHERE owner.invocation_key=v_invocation::uuid AND owner.status='running'
        AND owner.lease_until>clock_timestamp() AND owner.kind IN ('pick-slot-projections','pick-predictions')
      FOR SHARE;
    IF NOT FOUND OR v_owner IS DISTINCT FROM parent.lease_token
      OR parent.invocation_key IS DISTINCT FROM v_invocation::uuid THEN RETURN false; END IF;
  END IF;
  IF item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL
    AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
        AND state.content_sha256=item.payload->>'sourceVersion')
      OR COALESCE(item.payload->>'generation','')<>private.pick_source_generation()) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
      lease_until=NULL,last_error='Superseded source publication generation'
      WHERE id=p_work_id AND status='running' AND lease_token=parent.lease_token;
    RETURN FOUND;
  END IF;
  UPDATE private.work_items SET status='pending',attempts=GREATEST(attempts-1,0),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,pick_metrics_attempt=NULL,pick_unsupported=false,
    pick_continued=false,pick_saved=false,payload=payload-'ownerInvocation'
    WHERE id=p_work_id AND status='running' AND lease_token=parent.lease_token;
  RETURN FOUND;
END;
$$;
