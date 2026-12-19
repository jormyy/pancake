-- Commit the next stage cursor and bounded retry count as a durable distinct unit before the current item succeeds.
-- A self-successor or a retained terminal key falls forward through at most eight recovery identities; a second
-- recovery is always distinct and never raises because its predecessor occupied the same base key.
CREATE OR REPLACE FUNCTION public.continue_pick_history(
  p_work_id bigint,p_after uuid,p_source_version text DEFAULT NULL,
  p_stage text DEFAULT 'history',p_retries integer DEFAULT 0
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_source text; v_stage text:=COALESCE(p_stage,'history'); v_retries integer;
  v_revision text; v_generation text; v_key text; v_payload jsonb; v_id bigint; v_seq integer; v_candidate text;
  v_existing private.work_items%ROWTYPE; v_after_text text;
BEGIN
  IF v_stage NOT IN ('current','history') THEN
    RAISE EXCEPTION 'Unknown pick continuation stage.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND OR NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  v_source:=COALESCE(item.payload->>'sourceVersion',p_source_version,
    (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id));
  v_retries:=GREATEST(COALESCE(p_retries,0),0);
  v_revision:=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE v_source END;
  v_generation:=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_after_text:=CASE WHEN v_stage='history' AND p_after IS NOT NULL THEN p_after::text ELSE '00000000-0000-0000-0000-000000000000' END;
  v_payload:=item.payload||jsonb_build_object('fromWorkId',p_work_id,'historyStage',v_stage,'historyRetries',v_retries)
    ||CASE WHEN v_stage='history' AND p_after IS NOT NULL THEN jsonb_build_object('historyAfter',p_after) ELSE '{}'::jsonb END;
  IF v_stage='current' THEN v_payload:=v_payload-'historyAfter'; END IF;
  IF v_source IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('sourceVersion',v_source); END IF;
  v_key:='pick-cont:'||item.kind||':'||item.league_id::text||':'||COALESCE(v_revision,'')||':'
    ||v_generation||':'||v_stage||':'||v_after_text||':'||v_retries::text;
  v_id:=private.work_enqueue(item.kind,v_key,now(),v_payload,item.league_id);
  IF v_id IS NOT NULL AND v_id<>p_work_id THEN RETURN v_id; END IF;
  -- A retained terminal row or this running item may own the base key; resolve an existing active successor or
  -- allocate the next bounded recovery identity with a payload that active deduplication can distinguish.
  FOR v_seq IN 0..8 LOOP
    v_candidate:=CASE WHEN v_seq=0 THEN v_key ELSE v_key||':recovery:'||v_seq::text END;
    SELECT * INTO v_existing FROM private.work_items existing WHERE existing.kind=item.kind
      AND existing.status IN ('pending','running','failed') AND existing.id<>p_work_id
      AND (existing.key=v_candidate OR md5(existing.payload::text)=md5((v_payload||jsonb_build_object('recoverySeq',v_seq))::text))
      ORDER BY existing.id DESC LIMIT 1;
    IF FOUND THEN RETURN v_existing.id; END IF;
    v_id:=private.work_enqueue(item.kind,v_candidate,now(),
      v_payload||CASE WHEN v_seq=0 THEN '{}'::jsonb ELSE jsonb_build_object('recoverySeq',v_seq) END,item.league_id);
    IF v_id IS NOT NULL AND v_id<>p_work_id THEN RETURN v_id; END IF;
  END LOOP;
  SELECT existing.id INTO v_id FROM private.work_items existing WHERE existing.kind=item.kind AND existing.league_id=item.league_id
    AND existing.status IN ('pending','running','failed') AND existing.id<>p_work_id
    AND existing.payload->>'historyStage'=v_stage AND COALESCE(existing.payload->>'historyAfter','')=CASE WHEN v_stage='history' THEN COALESCE(p_after::text,'') ELSE '' END
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Pick continuation could not persist a bounded durable successor.' USING ERRCODE='PT409';
  END IF;
  RETURN v_id;
END;
$$;
