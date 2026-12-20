-- Queue the first missing trade with its own target payload. If that target's retained key is dead or already
-- succeeded, resolve an active successor or allocate one of at most three bounded recovery identities rather than
-- reporting success for work that cannot run. Fully exhausted targets are skipped before the 50-target window.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',p_exclude_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; base_key text; payload jsonb; v_id bigint; v_attempt integer:=0; v_recovery integer;
  v_exhausted boolean:=false;
BEGIN
  -- Try missing trades in order; exhausted targets are filtered out so later independent targets stay reachable.
  FOR target IN SELECT t.id FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    AND (SELECT count(*) FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=t.id::text)<4
    ORDER BY t.id LIMIT 50 LOOP
    base_key:='reanalysis:'||p_run||':'||target::text;
    payload:=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,'targetTradeId',target);
    v_id:=private.work_enqueue('trade-estimate',base_key,now(),payload);
    IF v_id IS NOT NULL THEN RETURN 1; END IF;
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate' AND item.status IN ('pending','running','failed')
      AND item.id IS DISTINCT FROM p_exclude_work_id
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=target::text) THEN RETURN 1; END IF;
    SELECT count(*) INTO v_attempt FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.key LIKE base_key||':recovery:%';
    IF v_attempt>=3 THEN v_exhausted:=true; CONTINUE; END IF;
    FOR v_recovery IN v_attempt+1..3 LOOP
      v_id:=private.work_enqueue('trade-estimate',base_key||':recovery:'||v_recovery::text,now(),
        payload||jsonb_build_object('recoveryAttempt',v_recovery));
      IF v_id IS NOT NULL THEN RETURN 1; END IF;
      IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate' AND item.status IN ('pending','running','failed')
        AND item.id IS DISTINCT FROM p_exclude_work_id
        AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=target::text) THEN RETURN 1; END IF;
    END LOOP;
    -- All three bounded recovery identities are retained terminal without runnable work for this target.
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=target::text
      AND item.key LIKE base_key||':recovery:%') THEN v_exhausted:=true; END IF;
  END LOOP;
  RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
END;
$$;
