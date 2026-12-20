-- Queue one missing trade with its own target payload. Active work is returned before recovery allocation; targets
-- retaining all four terminal identities are skipped before the 50-target window so later missing trades stay reachable.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',p_exclude_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; base_key text; payload jsonb; v_id bigint; v_attempt integer; v_recovery integer;
  v_exhausted boolean:=false; v_active_other boolean;
BEGIN
  FOR target IN SELECT t.id FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    AND ((SELECT count(*) FROM private.work_items item WHERE item.kind='trade-estimate'
        AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=t.id::text)<4
      OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate' AND item.status IN ('pending','running','failed')
        AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=t.id::text))
    ORDER BY t.id LIMIT 50 LOOP
    base_key:='reanalysis:'||p_run||':'||target::text;
    payload:=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,'targetTradeId',target);
    v_id:=private.work_enqueue('trade-estimate',base_key,now(),payload);
    IF v_id IS NOT NULL THEN RETURN 1; END IF;
    SELECT count(*) FILTER (WHERE item.key<>base_key),
      COALESCE(bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id),false)
      INTO v_attempt,v_active_other
      FROM private.work_items item WHERE item.kind='trade-estimate'
        AND item.key IN (base_key,base_key||':recovery:1',base_key||':recovery:2',base_key||':recovery:3');
    IF v_active_other THEN RETURN 1; END IF;
    IF v_attempt>=3 THEN v_exhausted:=true; CONTINUE; END IF;
    FOR v_recovery IN v_attempt+1..3 LOOP
      v_id:=private.work_enqueue('trade-estimate',base_key||':recovery:'||v_recovery::text,now(),
        payload||jsonb_build_object('recoveryAttempt',v_recovery));
      IF v_id IS NOT NULL THEN RETURN 1; END IF;
      SELECT COALESCE(bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id),false)
        INTO v_active_other
        FROM private.work_items item WHERE item.kind='trade-estimate'
          AND item.key IN (base_key,base_key||':recovery:1',base_key||':recovery:2',base_key||':recovery:3');
      IF v_active_other THEN RETURN 1; END IF;
    END LOOP;
    v_exhausted:=true;
  END LOOP;
  IF NOT v_exhausted AND EXISTS(SELECT 1 FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)) THEN
    v_exhausted:=true;
  END IF;
  RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
END;
$$;
