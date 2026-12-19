-- Commit the history cursor and its source as a new durable unit before the current queue item succeeds.
CREATE OR REPLACE FUNCTION public.continue_pick_history(p_work_id bigint,p_after uuid,p_source_version text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_source text;
BEGIN
  IF p_after IS NULL THEN RAISE EXCEPTION 'A history continuation needs its last completed pick.' USING ERRCODE='22023'; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND OR NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  v_source:=COALESCE(item.payload->>'sourceVersion',p_source_version,
    (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id));
  RETURN private.work_enqueue(item.kind,item.key||':history:'||p_after::text||':'||p_work_id::text,now(),
    item.payload||jsonb_build_object('historyAfter',p_after,'fromWorkId',p_work_id)
      ||CASE WHEN v_source IS NOT NULL THEN jsonb_build_object('sourceVersion',v_source) ELSE '{}'::jsonb END,
    item.league_id);
END;
$$;
