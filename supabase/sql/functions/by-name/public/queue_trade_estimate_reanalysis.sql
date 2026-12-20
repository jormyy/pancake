-- Queue one bounded re-analysis continuation for a run. A continuation owns at most one 25-target Edge batch;
-- callers pass the last processed target so the next continuation starts after it. Dead work advances past its
-- first missing target once and stops as exhausted when no later target remains, keeping retry work bounded.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.work_items%ROWTYPE; v_cursor uuid:=p_after; v_target uuid; v_done boolean:=false;
  v_key text; v_id bigint; v_existing text;
BEGIN
  IF p_exclude_work_id IS NOT NULL THEN
    SELECT * INTO v_row FROM private.work_items item WHERE item.id=p_exclude_work_id;
    IF FOUND THEN
      v_cursor:=COALESCE(p_after,NULLIF(v_row.payload->>'afterTradeId','')::uuid);
      IF v_row.status='dead' THEN
        -- A terminal batch skips its first remaining target so one poison trade cannot stall later work forever.
        SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
          AND (v_cursor IS NULL OR t.id>v_cursor)
          AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
          ORDER BY t.id LIMIT 1;
        IF NOT FOUND THEN RETURN -1; END IF;
        v_cursor:=v_target;
      END IF;
    END IF;
  END IF;
  SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND (v_cursor IS NULL OR t.id>v_cursor)
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    ORDER BY t.id LIMIT 1;
  IF NOT FOUND AND v_cursor IS NOT NULL THEN
    -- The tail is covered; wrap once to catch earlier concurrent gaps before declaring the run complete.
    v_cursor:=NULL;
    SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
      ORDER BY t.id LIMIT 1;
    IF NOT FOUND THEN RETURN 0; END IF;
  ELSIF NOT FOUND THEN
    RETURN 0;
  END IF;
  v_key:='reanalysis:'||p_run||':cont:'||COALESCE(p_exclude_work_id::text,'start')||':'||
    COALESCE(v_cursor::text,'start');
  SELECT item.status INTO v_existing FROM private.work_items item
    WHERE item.kind='trade-estimate' AND item.key=v_key;
  IF FOUND THEN
    IF v_existing IN ('pending','running','failed') THEN RETURN 1; END IF;
    RETURN CASE WHEN v_existing='dead' THEN -1 ELSE 0 END;
  END IF;
  v_id:=private.work_enqueue('trade-estimate',v_key,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
      'targetTradeId',v_target,'afterTradeId',v_cursor,'reanalysisBatch',true));
  IF v_id IS NULL THEN RETURN 0; END IF;
  RETURN 1;
END;
$$;
