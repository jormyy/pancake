-- Queue the first missing trade instead of counting the whole history. The 25-trade reader continues as history commits.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid;
BEGIN
  SELECT t.id INTO target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    ORDER BY t.id LIMIT 1;
  IF target IS NULL THEN RETURN 0; END IF;
  PERFORM private.work_enqueue('trade-estimate','reanalysis:'||p_run||':'||target::text,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run));
  RETURN 1;
END;
$$;
