-- Bounded trade-scan page: compute fingerprints only for one ordered page of open season trades, queue their
-- revaluation, accumulate page evidence outside the published cache, and enqueue the next page continuation.
-- The complete cache is written only on the final page; a busy trade leaves the page for a bounded retry.
CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(p_season_id uuid,p_version bigint,p_model text,
  p_after uuid DEFAULT NULL,p_context jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; source_version text; page_fingerprints jsonb; v_accumulated jsonb:='{}';
  v_fingerprints jsonb; v_after uuid:=p_after; v_limit integer:=100; v_last uuid; v_has_more boolean;
  v_busy boolean:=false; v_progress private.trade_revaluation_scan_progress%ROWTYPE; v_payload jsonb; v_work bigint;
  v_try integer; v_trade_id uuid; v_legacy_cursor boolean:=false; v_coherent boolean:=true; v_found boolean;
  v_generation text:=COALESCE(p_context->>'generation','');
  v_caller bigint:=NULLIF(p_context->>'workId','')::bigint; v_existing_id bigint; v_existing_status text;
  v_busy_existing boolean:=false; v_page_key text; v_marked integer:=0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('private.trade_revaluation_scan:'||p_season_id::text,0));
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  source_version:=private.trade_revaluation_source_version(p_season_id);
  SELECT * INTO v_progress FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
  v_found:=FOUND;
  -- Only one ordered scan owns a season's prefix: a different live root cannot erase or overwrite it, while the
  -- caller may restart its own displaced epoch idempotently from page one.
  -- A pending ordinary obligation for a later window is not an in-progress owner; only running work, a live
  -- publication root or an existing prefix blocks a new first page.
  IF v_after IS NULL AND EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status IN ('pending','running','failed') AND active.id IS DISTINCT FROM v_caller
    AND active.payload->>'seasonId'=p_season_id::text
    AND (active.status='running' OR active.payload->>'sourcePublication'='true')) THEN
    IF v_found OR (p_context->>'sourcePublication')='true' THEN
      RAISE EXCEPTION 'Another trade revaluation scan owns the season.' USING ERRCODE='PT409';
    END IF;
  END IF;
  IF v_found AND (v_progress.generation IS DISTINCT FROM v_generation
    OR v_progress.model_version IS DISTINCT FROM p_model OR v_progress.source_version IS DISTINCT FROM source_version) THEN
    -- A new ordered scan replaces an abandoned or superseded prefix only from its first page.
    IF v_after IS NULL THEN
      DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
      DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
      DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
      v_found:=false;
    ELSE
      -- A displaced epoch restarts idempotently from page one instead of looping on a stale cursor.
      DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
      DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
      DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
      v_found:=false; v_after:=NULL;
    END IF;
  ELSIF v_found AND v_after IS NULL THEN
    -- A first-page replay of an in-progress scan restarts it cleanly only when it is this caller's own work;
    -- other roots were rejected above.
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
    v_found:=false;
  END IF;
  IF v_after IS NOT NULL THEN
    IF v_found THEN
      IF v_progress.after_trade IS DISTINCT FROM p_after THEN
        RAISE EXCEPTION 'Trade revaluation scan cursor is out of order.' USING ERRCODE='PT409';
      END IF;
      v_accumulated:=COALESCE(v_progress.fingerprints,'{}'::jsonb);
      v_coherent:=v_progress.coherent;
    ELSIF v_generation<>'' OR p_context ? 'sourcePublication' THEN
      -- A modern continuation with no stored prefix was displaced; restart the ordered pass from page one.
      v_after:=NULL; v_found:=false; v_coherent:=true; v_legacy_cursor:=false;
    ELSE
      v_legacy_cursor:=true;
      v_coherent:=false;
    END IF;
  END IF;
  WITH page AS (
    SELECT input.trade_id,input.input_version,row_number() OVER (ORDER BY input.trade_id) AS rn
    FROM private.trade_revaluation_input_versions(selected_league,p_season_id,v_after,v_limit+1) input
  ), selected AS (
    SELECT page.trade_id,page.input_version FROM page WHERE page.rn<=v_limit
  )
  SELECT COALESCE(jsonb_object_agg(selected.trade_id,selected.input_version),'{}'::jsonb),
    (SELECT count(*)>v_limit FROM page),
    (SELECT selected.trade_id FROM selected ORDER BY selected.trade_id DESC LIMIT 1)
    INTO page_fingerprints,v_has_more,v_last FROM selected;
  IF p_model IS NOT NULL AND page_fingerprints<>'{}'::jsonb THEN
    SELECT EXISTS(SELECT 1 FROM jsonb_object_keys(page_fingerprints) AS keys(key_name)
      JOIN private.work_items item ON item.kind='trade-revaluation'
        AND item.key=keys.key_name||':'||p_model||':latest' AND item.status='running') INTO v_busy;
  END IF;
  IF v_busy THEN
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version);
    IF p_after IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('after',p_after); END IF;
    -- One bounded retry owner per page, excluding the caller's own running retry key: coalesce onto another
    -- active retry or advance to the next unused attempt, and persist exhaustion instead of reporting success.
    v_page_key:=p_season_id::text||':busy:'||v_generation||':'||COALESCE(p_model,'')||':'||COALESCE(source_version,'')||':'||COALESCE(p_after::text,'start')||':';
    v_work:=NULL; v_busy_existing:=false;
    FOR v_try IN 1..3 LOOP
      SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
        WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key||v_try::text;
      IF FOUND THEN
        IF v_existing_id IS DISTINCT FROM v_caller AND v_existing_status IN ('pending','running','failed') THEN
          v_busy_existing:=true; EXIT;
        END IF;
        CONTINUE;
      END IF;
      v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key||v_try::text,
        now()+interval '1 minute',v_payload||jsonb_build_object('busyAttempt',v_try),selected_league);
      EXIT WHEN v_work IS NOT NULL;
    END LOOP;
    IF v_work IS NULL THEN
      IF v_busy_existing THEN
        DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
        RETURN jsonb_build_object('queued',0,'busy',true);
      END IF;
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('trade-revaluation-scan','failed',now(),now(),0,
          left('trade-revaluation-scan-exhausted: season '||p_season_id::text||' has no retry capacity',4000));
      IF v_caller IS NOT NULL THEN
        UPDATE private.work_items SET payload=payload||jsonb_build_object('scanExhausted',true,
            'scanExhaustedSeason',p_season_id::text,'scanExhaustedAttempt',attempts,
            'scanExhaustedLease',lease_token::text),
          last_error='Trade revaluation scan retry capacity is exhausted'
          WHERE id=v_caller AND kind='trade-revaluation-scan' AND status='running'
            AND payload->>'seasonId'=p_season_id::text
            AND lease_token::text=COALESCE(p_context->>'workLease','') AND lease_until>clock_timestamp();
        GET DIAGNOSTICS v_marked=ROW_COUNT;
      END IF;
      IF v_marked>0 AND (p_context->>'sourcePublication')='true' AND NULLIF(p_context->>'sourceVersion','') IS NOT NULL THEN
        UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),
          alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
          updated_at=now()
          WHERE path='source' AND revision=p_context->>'sourceVersion' AND generation=v_generation
            AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
      END IF;
      RETURN jsonb_build_object('queued',queued,'busy',false,'stale',true);
    END IF;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    RETURN jsonb_build_object('queued',0,'busy',true);
  END IF;
  v_fingerprints:=v_accumulated||page_fingerprints;
  FOR v_trade_id IN SELECT keys.key_name::uuid FROM jsonb_object_keys(page_fingerprints) AS keys(key_name) ORDER BY keys.key_name LOOP
    IF private.refresh_queue_trade_revaluation(v_trade_id,page_fingerprints->>v_trade_id::text,p_model) THEN
      queued:=queued+1;
    ELSIF NOT EXISTS(SELECT 1 FROM private.trade_value_publications published WHERE published.trade_id=v_trade_id
      AND published.input_fingerprint=page_fingerprints->>v_trade_id::text AND published.model_version=p_model) THEN
      v_busy:=true;
      EXIT;
    END IF;
  END LOOP;
  IF v_busy THEN
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version);
    IF p_after IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('after',p_after); END IF;
    v_page_key:=p_season_id::text||':busy:'||v_generation||':'||COALESCE(p_model,'')||':'||COALESCE(source_version,'')||':'||COALESCE(p_after::text,'start')||':';
    v_work:=NULL; v_busy_existing:=false;
    FOR v_try IN 1..3 LOOP
      SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
        WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key||v_try::text;
      IF FOUND THEN
        IF v_existing_id IS DISTINCT FROM v_caller AND v_existing_status IN ('pending','running','failed') THEN
          v_busy_existing:=true; EXIT;
        END IF;
        CONTINUE;
      END IF;
      v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key||v_try::text,
        now()+interval '1 minute',v_payload||jsonb_build_object('busyAttempt',v_try),selected_league);
      EXIT WHEN v_work IS NOT NULL;
    END LOOP;
    IF v_work IS NULL THEN
      IF v_busy_existing THEN
        DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
        RETURN jsonb_build_object('queued',queued,'busy',true);
      END IF;
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('trade-revaluation-scan','failed',now(),now(),0,
          left('trade-revaluation-scan-exhausted: season '||p_season_id::text||' has no retry capacity',4000));
      IF v_caller IS NOT NULL THEN
        UPDATE private.work_items SET payload=payload||jsonb_build_object('scanExhausted',true,
            'scanExhaustedSeason',p_season_id::text,'scanExhaustedAttempt',attempts,
            'scanExhaustedLease',lease_token::text),
          last_error='Trade revaluation scan retry capacity is exhausted'
          WHERE id=v_caller AND kind='trade-revaluation-scan' AND status='running'
            AND payload->>'seasonId'=p_season_id::text
            AND lease_token::text=COALESCE(p_context->>'workLease','') AND lease_until>clock_timestamp();
        GET DIAGNOSTICS v_marked=ROW_COUNT;
      END IF;
      IF v_marked>0 AND (p_context->>'sourcePublication')='true' AND NULLIF(p_context->>'sourceVersion','') IS NOT NULL THEN
        UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),
          alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
          updated_at=now()
          WHERE path='source' AND revision=p_context->>'sourceVersion' AND generation=v_generation
            AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
      END IF;
      RETURN jsonb_build_object('queued',queued,'busy',false,'stale',true);
    END IF;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    RETURN jsonb_build_object('queued',queued,'busy',true);
  END IF;
  IF v_last IS NULL THEN
    DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    IF NOT v_legacy_cursor THEN DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id; END IF;
    RETURN jsonb_build_object('queued',queued);
  END IF;
  IF v_has_more THEN
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    IF v_coherent THEN DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id; END IF;
    INSERT INTO private.trade_revaluation_scan_progress AS stored(league_season_id,generation,model_version,source_version,fingerprints,after_trade,coherent,updated_at)
      VALUES(p_season_id,v_generation,p_model,source_version,v_fingerprints,v_last,v_coherent,now())
      ON CONFLICT(league_season_id) DO UPDATE SET generation=EXCLUDED.generation,model_version=EXCLUDED.model_version,source_version=EXCLUDED.source_version,
        fingerprints=EXCLUDED.fingerprints,after_trade=EXCLUDED.after_trade,coherent=EXCLUDED.coherent,updated_at=now();
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,'after',v_last);
    FOR v_try IN 1..8 LOOP
      v_work:=private.work_enqueue('trade-revaluation-scan',
        p_season_id::text||':page:'||COALESCE(p_context->>'generation','')||':'||v_last::text||':'||v_try::text||':'||txid_current()::text,
        now(),v_payload,selected_league);
      EXIT WHEN v_work IS NOT NULL;
    END LOOP;
    IF v_work IS NULL THEN
      RAISE EXCEPTION 'Trade revaluation scan continuation is exhausted.' USING ERRCODE='PT409';
    END IF;
    RETURN jsonb_build_object('queued',queued,'hasMore',true,'after',v_last);
  END IF;
  DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
  IF v_coherent AND source_version IS NOT NULL AND p_model IS NOT NULL THEN
    INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
      VALUES(p_season_id,source_version,p_model,private.trade_revaluation_next_change(),v_fingerprints)
    ON CONFLICT(league_season_id) DO UPDATE SET source_version=EXCLUDED.source_version,model_version=EXCLUDED.model_version,
      next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
    INSERT INTO private.trade_revaluation_scan_consumptions(league_season_id,generation,model_version,source_version,consumed_at)
      VALUES(p_season_id,v_generation,p_model,source_version,now())
    ON CONFLICT(league_season_id) DO UPDATE SET generation=EXCLUDED.generation,model_version=EXCLUDED.model_version,
      source_version=EXCLUDED.source_version,consumed_at=now();
  ELSIF v_coherent THEN
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
  END IF;
  RETURN jsonb_build_object('queued',queued);
END;
$$;
