-- Queue one missing trade with its own target payload. Active work is returned before recovery allocation; an indexed
-- raw page of trades is examined with one aggregated identity lookup per page (no correlated counts), and a durable
-- cursor resumes after a bounded page so long exhausted prefixes remain reachable and bounded.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',p_exclude_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; base_key text; payload jsonb; v_id bigint; v_attempt integer; v_recovery integer;
  v_exhausted boolean:=false; v_active_other boolean; v_after uuid; v_last uuid; v_more boolean:=false;
  v_page integer:=0; v_missing boolean:=false; v_any_missing boolean:=false; v_run record;
BEGIN
  SELECT cursor.after_trade INTO v_after FROM private.trade_estimate_reanalysis_cursors cursor
    WHERE cursor.run_version=p_run FOR UPDATE;
  -- A still-missing target from the previous bounded page with active work is the idempotent answer; do not skip
  -- ahead and queue another target while that obligation is live.
  IF v_after IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=v_after AND h.formula_version=p_run)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=v_after::text
      AND item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) THEN
    RETURN 1;
  END IF;
  FOR v_run IN
    WITH raw AS MATERIALIZED (
      SELECT t.id FROM public.trades t WHERE t.status IN('pending','accepted','completed')
        AND (v_after IS NULL OR t.id>v_after)
      ORDER BY t.id LIMIT 129
    ), identities AS (
      SELECT (item.payload->>'targetTradeId')::uuid AS target_trade_id,
        count(*) AS attempts,
        bool_or(item.key<>'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')) AS recovery_count,
        bool_or(item.status IN ('pending','running','failed')) AS active_any,
        bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) AS active_other
      FROM private.work_items item JOIN raw ON raw.id=(item.payload->>'targetTradeId')::uuid
      WHERE item.kind='trade-estimate' AND item.payload->>'runVersion'=p_run
        AND item.key IN ('reanalysis:'||p_run||':'||(item.payload->>'targetTradeId'),
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:1',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:2',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:3')
      GROUP BY 1
    )
    SELECT raw.id,
      NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=raw.id AND h.formula_version=p_run) AS missing,
      COALESCE((identities.recovery_count)::integer,0) AS attempt_count,
      COALESCE(identities.active_any,false) AS active_any,
      COALESCE(identities.active_other,false) AS active_other
    FROM raw LEFT JOIN identities ON identities.target_trade_id=raw.id
    ORDER BY raw.id
  LOOP
    v_page:=v_page+1;
    IF v_page>128 THEN v_more:=true; EXIT; END IF;
    v_last:=v_run.id;
    IF v_run.missing THEN
      v_missing:=true;
      v_attempt:=v_run.attempt_count;
      v_active_other:=v_run.active_other;
      base_key:='reanalysis:'||p_run||':'||v_run.id::text;
      payload:=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,'targetTradeId',v_run.id);
      v_id:=private.work_enqueue('trade-estimate',base_key,now(),payload);
      IF v_id IS NOT NULL THEN
        INSERT INTO private.trade_estimate_reanalysis_cursors(run_version,after_trade,updated_at)
          VALUES(p_run,v_run.id,now()) ON CONFLICT(run_version) DO UPDATE SET after_trade=EXCLUDED.after_trade,updated_at=now();
        RETURN 1;
      END IF;
      IF v_active_other THEN
        INSERT INTO private.trade_estimate_reanalysis_cursors(run_version,after_trade,updated_at)
          VALUES(p_run,v_run.id,now()) ON CONFLICT(run_version) DO UPDATE SET after_trade=EXCLUDED.after_trade,updated_at=now();
        RETURN 1;
      END IF;
      IF v_attempt>=3 THEN v_exhausted:=true; CONTINUE; END IF;
      FOR v_recovery IN v_attempt+1..3 LOOP
        v_id:=private.work_enqueue('trade-estimate',base_key||':recovery:'||v_recovery::text,now(),
          payload||jsonb_build_object('recoveryAttempt',v_recovery));
        IF v_id IS NOT NULL THEN
          INSERT INTO private.trade_estimate_reanalysis_cursors(run_version,after_trade,updated_at)
            VALUES(p_run,v_run.id,now()) ON CONFLICT(run_version) DO UPDATE SET after_trade=EXCLUDED.after_trade,updated_at=now();
          RETURN 1;
        END IF;
        SELECT COALESCE(bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id),false)
          INTO v_active_other
          FROM private.work_items item WHERE item.kind='trade-estimate'
            AND item.key IN (base_key,base_key||':recovery:1',base_key||':recovery:2',base_key||':recovery:3');
        IF v_active_other THEN
          INSERT INTO private.trade_estimate_reanalysis_cursors(run_version,after_trade,updated_at)
            VALUES(p_run,v_run.id,now()) ON CONFLICT(run_version) DO UPDATE SET after_trade=EXCLUDED.after_trade,updated_at=now();
          RETURN 1;
        END IF;
      END LOOP;
      v_exhausted:=true;
    END IF;
  END LOOP;
  IF v_more THEN
    INSERT INTO private.trade_estimate_reanalysis_cursors(run_version,after_trade,updated_at)
      VALUES(p_run,v_last,now()) ON CONFLICT(run_version) DO UPDATE SET after_trade=EXCLUDED.after_trade,updated_at=now();
    RETURN 0;
  END IF;
  DELETE FROM private.trade_estimate_reanalysis_cursors WHERE run_version=p_run;
  IF v_missing AND v_page>0 THEN v_exhausted:=true; END IF;
  RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
END;
$$;
