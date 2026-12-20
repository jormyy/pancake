-- Queue one bounded re-analysis continuation for a run. Active work for the run coalesces concurrent callers;
-- continuations carry a cursor and never re-queue targets whose work already died, while a dead batch skips its
-- first poison target once and reports -1 when only exhausted targets remain.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.work_items%ROWTYPE; v_caller bigint:=p_exclude_work_id; v_cursor uuid:=p_after;
  v_target uuid; v_no_wrap boolean:=false; v_key text; v_id bigint;
BEGIN
  IF v_caller IS NULL THEN
    v_caller:=NULLIF(COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-work-id','')::bigint;
  END IF;
  IF v_caller IS NOT NULL THEN
    SELECT * INTO v_row FROM private.work_items item WHERE item.id=v_caller;
    IF FOUND THEN
      v_cursor:=COALESCE(p_after,NULLIF(v_row.payload->>'afterTradeId','')::uuid);
      v_no_wrap:=COALESCE((v_row.payload->>'noWrap')::boolean,false);
      IF v_row.status='dead' THEN
        SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
          AND (v_cursor IS NULL OR t.id>v_cursor)
          AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
          ORDER BY t.id LIMIT 1;
        IF NOT FOUND THEN
          RETURN CASE WHEN EXISTS(SELECT 1 FROM public.trades t WHERE t.status IN('pending','accepted','completed')
            AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)) THEN -1 ELSE 0 END;
        END IF;
        v_cursor:=v_target; v_no_wrap:=true;
      ELSIF v_row.status='running' AND p_after IS NULL AND NULLIF(v_row.payload->>'targetTradeId','') IS NOT NULL THEN
        -- A released worker that does not pass a cursor advances past the target it just handled.
        v_cursor:=(v_row.payload->>'targetTradeId')::uuid; v_no_wrap:=true;
      END IF;
    END IF;
  END IF;
  SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND (v_cursor IS NULL OR t.id>v_cursor)
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    AND NOT EXISTS(SELECT 1 FROM private.work_items dead WHERE dead.kind='trade-estimate' AND dead.status='dead'
      AND dead.payload->>'runVersion'=p_run AND dead.payload->>'targetTradeId'=t.id::text)
    ORDER BY t.id LIMIT 1;
  IF NOT FOUND THEN
    IF v_no_wrap THEN
      RETURN CASE WHEN EXISTS(SELECT 1 FROM public.trades t WHERE t.status IN('pending','accepted','completed')
        AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)) THEN -1 ELSE 0 END;
    END IF;
    IF v_cursor IS NOT NULL THEN
      v_cursor:=NULL;
      SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
        AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
        AND NOT EXISTS(SELECT 1 FROM private.work_items dead WHERE dead.kind='trade-estimate' AND dead.status='dead'
          AND dead.payload->>'runVersion'=p_run AND dead.payload->>'targetTradeId'=t.id::text)
        ORDER BY t.id LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      RETURN CASE WHEN EXISTS(SELECT 1 FROM public.trades t WHERE t.status IN('pending','accepted','completed')
        AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)) THEN -1 ELSE 0 END;
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-estimate'
    AND active.id IS DISTINCT FROM v_caller AND active.status IN ('pending','running','failed')
    AND active.payload->>'runVersion'=p_run AND active.payload->>'reanalysisVersion' IS NOT NULL) THEN
    RETURN 1;
  END IF;
  v_key:='reanalysis:'||p_run||':cont:'||COALESCE(v_caller::text,'start')||':'||
    COALESCE(v_cursor::text,'start')||':'||txid_current()::text;
  v_id:=private.work_enqueue('trade-estimate',v_key,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
      'targetTradeId',v_target,'afterTradeId',v_cursor,'reanalysisBatch',true)
      ||CASE WHEN v_no_wrap THEN jsonb_build_object('noWrap',true) ELSE '{}'::jsonb END);
  RETURN CASE WHEN v_id IS NOT NULL THEN 1 ELSE 0 END;
END;
$$;
