-- Queue one bounded re-analysis continuation for a run. Enqueue checks are serialized per run under an advisory lock;
-- callers are resolved by work id or the forwarded work-key header. Dead targets are recorded on the dead item and
-- skipped everywhere, so later publications do not requeue them and wrapping still reaches healthy earlier trades.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.work_items%ROWTYPE; v_caller bigint:=p_exclude_work_id; v_cursor uuid:=p_after;
  v_target uuid; v_key text; v_id bigint; v_header_key text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('queue_trade_estimate_reanalysis:'||p_run,0));
  IF v_caller IS NULL THEN
    v_header_key:=NULLIF(COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-work-key','');
    IF v_header_key IS NOT NULL THEN
      SELECT * INTO v_row FROM private.work_items item WHERE item.invocation_key::text=v_header_key OR item.key=v_header_key
        ORDER BY (item.invocation_key::text=v_header_key) DESC LIMIT 1;
      IF FOUND THEN v_caller:=v_row.id; END IF;
    END IF;
  ELSIF v_caller IS NOT NULL THEN
    SELECT * INTO v_row FROM private.work_items item WHERE item.id=v_caller;
  END IF;
  IF v_row.id IS NOT NULL THEN
    v_cursor:=COALESCE(p_after,NULLIF(v_row.payload->>'afterTradeId','')::uuid);
    IF v_row.status='dead' THEN
      SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
        AND (v_cursor IS NULL OR t.id>v_cursor)
        AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
        AND NOT EXISTS(SELECT 1 FROM private.work_items dead WHERE dead.kind='trade-estimate' AND dead.status='dead'
          AND dead.id IS DISTINCT FROM v_row.id AND dead.payload->>'runVersion'=p_run AND dead.payload->>'targetTradeId'=t.id::text)
        ORDER BY t.id LIMIT 1;
      IF FOUND THEN
        UPDATE private.work_items SET payload=payload||jsonb_build_object('targetTradeId',v_target) WHERE id=v_row.id;
        v_cursor:=v_target;
      END IF;
    ELSIF v_row.status='running' AND p_after IS NULL AND NULLIF(v_row.payload->>'targetTradeId','') IS NOT NULL THEN
      -- A released worker that does not pass a cursor advances past the target it just handled, but still wraps.
      v_cursor:=(v_row.payload->>'targetTradeId')::uuid;
    END IF;
  END IF;
  SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND (v_cursor IS NULL OR t.id>v_cursor)
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    AND NOT EXISTS(SELECT 1 FROM private.work_items dead WHERE dead.kind='trade-estimate' AND dead.status='dead'
      AND dead.payload->>'runVersion'=p_run AND dead.payload->>'targetTradeId'=t.id::text)
    ORDER BY t.id LIMIT 1;
  IF NOT FOUND AND v_cursor IS NOT NULL THEN
    SELECT t.id INTO v_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND t.id IS DISTINCT FROM v_cursor
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
      AND NOT EXISTS(SELECT 1 FROM private.work_items dead WHERE dead.kind='trade-estimate' AND dead.status='dead'
        AND dead.payload->>'runVersion'=p_run AND dead.payload->>'targetTradeId'=t.id::text)
      ORDER BY t.id LIMIT 1;
    IF FOUND THEN v_cursor:=NULL; END IF;
  END IF;
  IF NOT FOUND THEN
    RETURN CASE WHEN EXISTS(SELECT 1 FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)) THEN -1 ELSE 0 END;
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
      'targetTradeId',v_target,'afterTradeId',v_cursor,'reanalysisBatch',true));
  RETURN CASE WHEN v_id IS NOT NULL THEN 1 ELSE 0 END;
END;
$$;
