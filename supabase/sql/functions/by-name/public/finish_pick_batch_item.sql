CREATE OR REPLACE FUNCTION public.finish_pick_batch_item(
  p_work_id bigint,p_parent_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL,
  p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,p_unsupported_revision bigint DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE; v_invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key',''); v_owner uuid;
BEGIN
  -- The source publication lock is taken before any work row lock, matching publication and save order.
  IF EXISTS(SELECT 1 FROM private.work_items work WHERE work.id IN (p_work_id,p_parent_work_id)
    AND (work.kind='pick-predictions' OR work.kind='pick-source-completion')) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF parent.id IS NULL OR item.id IS NULL OR item.id=parent.id OR item.lease_token IS DISTINCT FROM parent.lease_token
    THEN RETURN false; END IF;
  -- The invoking owner is always the keyed parent; a keyed row presented as the child is a reversed attempt.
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
  -- Acquire the league revision before progress updates, matching saves and terminal coverage lock order.
  IF item.league_id IS NOT NULL THEN
    INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(item.league_id,0)
      ON CONFLICT(league_id) DO NOTHING;
    PERFORM 1 FROM private.pick_refresh_league_revisions WHERE league_id=item.league_id FOR UPDATE;
  END IF;
  IF p_error IS NOT NULL THEN
    PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
      left(p_error,1000),p_priced,p_continued,p_unsupported_revision);
    RETURN private.work_finish(p_work_id,parent.lease_token,p_error);
  END IF;
  -- Finish the item first with its outcome applied, so the terminal transition itself checks the source barrier.
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
    NULL,p_priced,p_continued,p_unsupported_revision);
  RETURN private.work_finish(p_work_id,parent.lease_token,NULL);
END;
$$;
