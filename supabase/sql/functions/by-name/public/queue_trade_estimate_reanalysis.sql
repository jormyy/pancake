-- Queue one missing trade with its own target payload, or one deterministic bounded seek continuation for the next
-- raw indexed page. Active work is returned before recovery allocation; each page examines at most 128 candidate
-- trades with one aggregated identity lookup, and work items themselves own the seek (including dead continuations).
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE base_key text; payload jsonb; v_id bigint; v_attempt integer; v_recovery integer;
  v_exhausted boolean:=false; v_active_other boolean; v_after uuid:=p_after; v_last uuid; v_more boolean:=false;
  v_page integer:=0; v_missing boolean:=false; v_seek_key text; v_seek_id bigint; v_seek_status text; v_run record;
  v_exclude private.work_items%ROWTYPE; v_exclude_after uuid; v_wrap_bound uuid; v_wrap_mode boolean:=false;
  v_phase integer; v_seek_wrap boolean;
BEGIN
  -- A seek continuation resumes after its own position even when it died, inheriting whether earlier pages were
  -- exhausted. A successful target callback (new or released Edge) resumes after that target while still running;
  -- a dead target deliberately rescans from the start so its recovery identities and earlier gaps are covered.
  IF p_exclude_work_id IS NOT NULL THEN
    SELECT * INTO v_exclude FROM private.work_items item WHERE item.id=p_exclude_work_id;
    IF FOUND THEN
      IF NULLIF(v_exclude.payload->>'seekAfterTrade','') IS NOT NULL THEN
        v_exclude_after:=(v_exclude.payload->>'seekAfterTrade')::uuid;
        v_after:=COALESCE(v_after,v_exclude_after);
        v_exhausted:=COALESCE((v_exclude.payload->>'seekExhausted')::boolean,false);
        v_wrap_bound:=NULLIF(v_exclude.payload->>'wrapBound','')::uuid;
        v_wrap_mode:=COALESCE((v_exclude.payload->>'wrapScan')::boolean,false);
      ELSIF v_exclude.status='running' AND NULLIF(v_exclude.payload->>'targetTradeId','') IS NOT NULL
        AND EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=(v_exclude.payload->>'targetTradeId')::uuid
          AND h.formula_version=p_run) THEN
        v_after:=COALESCE(v_after,(v_exclude.payload->>'targetTradeId')::uuid);
        v_wrap_bound:=v_after;
      END IF;
    END IF;
  END IF;
  IF v_after IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=v_after AND h.formula_version=p_run)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=v_after::text
      AND item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) THEN
    RETURN 1;
  END IF;
  FOR v_run IN
    WITH raw AS MATERIALIZED (
      SELECT phase,id FROM (
        (SELECT 0 AS phase,t.id FROM public.trades t WHERE NOT v_wrap_mode AND (v_after IS NULL OR t.id>v_after)
          AND t.status IN('pending','accepted','completed')
        ORDER BY t.id LIMIT 129)
        UNION ALL
        (SELECT 1 AS phase,t.id FROM public.trades t WHERE v_wrap_bound IS NOT NULL
          AND t.status IN('pending','accepted','completed')
          AND ((v_wrap_mode AND t.id>v_after AND t.id<=v_wrap_bound)
            OR (NOT v_wrap_mode AND t.id<=v_wrap_bound AND (v_after IS NULL OR t.id<v_after)))
        ORDER BY t.id LIMIT 129)
      ) phases ORDER BY phase,id
    ), raw_trades AS MATERIALIZED (
      SELECT id FROM raw
    ), identities AS (
      SELECT (item.payload->>'targetTradeId')::uuid AS target_trade_id,
        count(*) FILTER (WHERE item.key<>'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')) AS recovery_count,
        bool_or(item.status IN ('pending','running','failed')) AS active_any,
        bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) AS active_other
      FROM private.work_items item JOIN raw_trades raw ON item.payload->>'targetTradeId'=raw.id::text
      WHERE item.kind='trade-estimate' AND item.payload->>'runVersion'=p_run
        AND item.key IN ('reanalysis:'||p_run||':'||(item.payload->>'targetTradeId'),
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:1',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:2',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:3')
      GROUP BY 1
    )
    SELECT raw.id,
      NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=raw.id AND h.formula_version=p_run) AS missing,
      COALESCE(identities.recovery_count,0)::integer AS attempt_count,
      COALESCE(identities.active_any,false) AS active_any,
      COALESCE(identities.active_other,false) AS active_other,
      raw.phase
    FROM raw LEFT JOIN identities ON identities.target_trade_id=raw.id
    ORDER BY raw.phase,raw.id
  LOOP
    v_page:=v_page+1;
    IF v_page>128 THEN v_more:=true; EXIT; END IF;
    v_last:=v_run.id; v_phase:=v_run.phase;
    IF v_run.missing THEN
      v_missing:=true;
      v_attempt:=v_run.attempt_count;
      v_active_other:=v_run.active_other;
      base_key:='reanalysis:'||p_run||':'||v_run.id::text;
      payload:=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,'targetTradeId',v_run.id);
      v_id:=private.work_enqueue('trade-estimate',base_key,now(),payload);
      IF v_id IS NOT NULL THEN RETURN 1; END IF;
      IF v_active_other THEN RETURN 1; END IF;
      IF v_attempt>=3 THEN v_exhausted:=true; CONTINUE; END IF;
      FOR v_recovery IN 1..3 LOOP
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
    END IF;
  END LOOP;
  IF v_more AND v_last IS NOT NULL THEN
    v_seek_wrap:=v_wrap_bound IS NOT NULL AND v_last<=v_wrap_bound;
    v_seek_key:='reanalysis-seek:'||p_run||':'||
      CASE WHEN v_wrap_bound IS NOT NULL THEN 'wrap:'||v_wrap_bound::text||':' END||v_last::text;
    SELECT item.id,item.status INTO v_seek_id,v_seek_status FROM private.work_items item
      WHERE item.kind='trade-estimate' AND item.key=v_seek_key;
    IF FOUND THEN
      IF v_seek_status IN ('pending','running','failed') THEN RETURN 1; END IF;
      IF v_seek_status='dead' THEN RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END; END IF;
      -- A completed continuation is reusable by a later run without resurrecting dead or exhausted work.
      UPDATE private.work_items SET status='pending',attempts=0,lease_token=NULL,lease_until=NULL,
        invocation_key=NULL,last_error=NULL,due_at=now(),completed_at=NULL,
        payload=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
          'seekAfterTrade',v_last::text,'seekExhausted',v_exhausted)
          ||CASE WHEN v_wrap_bound IS NOT NULL THEN jsonb_build_object('wrapBound',v_wrap_bound::text,
            'wrapScan',v_seek_wrap) ELSE '{}'::jsonb END
        WHERE id=v_seek_id AND status='succeeded';
      RETURN 1;
    END IF;
    v_seek_id:=private.work_enqueue('trade-estimate',v_seek_key,now(),
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
        'seekAfterTrade',v_last::text,'seekExhausted',v_exhausted)
        ||CASE WHEN v_wrap_bound IS NOT NULL THEN jsonb_build_object('wrapBound',v_wrap_bound::text,
          'wrapScan',v_seek_wrap) ELSE '{}'::jsonb END);
    IF v_seek_id IS NULL THEN RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END; END IF;
    RETURN 1;
  END IF;
  IF v_missing AND v_page>0 THEN v_exhausted:=true; END IF;
  RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
END;
$$;
