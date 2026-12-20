-- Queue one bounded re-analysis continuation for a run. A continuation owns at most one 25-target Edge batch;
-- callers pass the last processed target so the next continuation starts after it. Dead work advances past its
-- first missing target once and stops as exhausted when no later target remains, keeping retry work bounded.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.work_items%ROWTYPE; v_cursor uuid:=p_after; v_target uuid; v_no_wrap boolean:=false;
  v_key text; v_id bigint; v_existing text;
BEGIN
  IF p_exclude_work_id IS NOT NULL THEN
    SELECT * INTO v_row FROM private.work_items item WHERE item.id=p_exclude_work_id;
    IF FOUND THEN
      v_cursor:=COALESCE(p_after,NULLIF(v_row.payload->>'afterTradeId','')::uuid);
      v_no_wrap:=COALESCE((v_row.payload->>'noWrap')::boolean,false);
      IF v_row.status='dead' THEN
        -- A terminal batch skips its first remaining target once and never wraps back onto it in this pass.
        SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
          AND (v_cursor IS NULL OR t.id>v_cursor)
          AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
          ORDER BY t.id LIMIT 1;
        IF NOT FOUND THEN RETURN -1; END IF;
        v_cursor:=v_target; v_no_wrap:=true;
      END IF;
    END IF;
  END IF;
  SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND (v_cursor IS NULL OR t.id>v_cursor)
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    ORDER BY t.id LIMIT 1;
  IF NOT FOUND AND v_cursor IS NOT NULL THEN
    IF v_no_wrap THEN RETURN 0; END IF;
    v_cursor:=NULL;
    SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
      ORDER BY t.id LIMIT 1;
    IF NOT FOUND THEN RETURN 0; END IF;
  ELSIF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_key:='reanalysis:'||p_run||':cont:'||COALESCE(p_exclude_work_id::text,'start')||':'||
    COALESCE(v_cursor::text,'start')||':'||txid_current()::text;
  v_id:=private.work_enqueue('trade-estimate',v_key,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
      'targetTradeId',v_target,'afterTradeId',v_cursor,'reanalysisBatch',true)
      ||CASE WHEN v_no_wrap THEN jsonb_build_object('noWrap',true) ELSE '{}'::jsonb END);
  IF v_id IS NULL THEN
    RETURN CASE WHEN EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.status IN ('pending','running','failed') AND item.payload->>'runVersion'=p_run
      AND item.payload->>'targetTradeId'=v_target::text
      AND COALESCE(item.payload->>'afterTradeId','')=COALESCE(v_cursor::text,'')) THEN 1 ELSE 0 END;
  END IF;
  RETURN 1;
END;
$$;
