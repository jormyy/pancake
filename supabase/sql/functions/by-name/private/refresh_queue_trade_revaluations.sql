-- Bounded ordered trade-scan page owned by the shared work queue. Each page computes fingerprints only for one
-- ordered page, stores that page's evidence on its own work item, and enqueues the next page. Only the final page
-- writes the complete season cache; no separate progress, consumption or page tables exist.
CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(p_season_id uuid,p_version bigint,p_model text,
  p_after uuid DEFAULT NULL,p_context jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; source_version text; page_fingerprints jsonb; v_fingerprints jsonb:='{}';
  v_after uuid:=p_after; v_limit integer:=100; v_last uuid; v_has_more boolean; v_busy boolean:=false;
  v_payload jsonb; v_work bigint; v_trade_id uuid; v_generation text:=COALESCE(p_context->>'generation','');
  v_caller bigint:=NULLIF(p_context->>'workId','')::bigint; v_existing_id bigint; v_existing_status text;
  v_busy_existing boolean:=false; v_page_key text; v_pass text; v_item_pass text:=NULLIF(p_context->>'scanPass','');
  v_owner_live boolean; v_header_key text:=NULLIF(COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-work-key','');
  v_resolved_lease text; v_message text; v_try integer;
BEGIN
  IF v_caller IS NULL AND v_header_key IS NOT NULL THEN
    SELECT item.id,item.lease_token::text INTO v_caller,v_resolved_lease
      FROM private.work_items item WHERE item.invocation_key::text=v_header_key
        AND item.kind='trade-revaluation-scan' AND item.status='running'
        AND item.lease_until>clock_timestamp() AND item.payload->>'seasonId'=p_season_id::text
      FOR UPDATE;
    IF v_caller IS NULL THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
  END IF;
  IF v_caller IS NOT NULL THEN
    PERFORM 1 FROM private.work_items item WHERE item.id=v_caller AND item.kind='trade-revaluation-scan'
      AND item.status='running' AND item.lease_until>clock_timestamp()
      AND ((v_resolved_lease IS NOT NULL AND item.lease_token::text=v_resolved_lease)
        OR (v_resolved_lease IS NULL AND item.lease_token::text=COALESCE(p_context->>'workLease','')
          AND (v_header_key IS NULL OR item.invocation_key::text=v_header_key)))
      AND item.payload->>'seasonId'=p_season_id::text FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.trade_revaluation_scan:'||p_season_id::text,0));
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  source_version:=private.trade_revaluation_source_version(p_season_id);
  v_pass:=md5(v_generation||':'||COALESCE(p_model,'')||':'||COALESCE(source_version,''));
  -- A stale continuation restarts cleanly from page 1 under the new pass instead of throwing or dying.
  IF v_item_pass IS NOT NULL AND v_item_pass IS DISTINCT FROM v_pass AND v_after IS NOT NULL THEN
    -- A pass that is already running, restarting or published is returned without enqueueing duplicate work.
    IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
        AND active.id IS DISTINCT FROM v_caller AND active.status IN ('pending','running','failed')
        AND active.payload->>'seasonId'=p_season_id::text
        AND (active.payload->>'scanPass'=v_pass OR active.payload->>'scanPass' IS NULL)
        AND COALESCE(active.payload->>'parentWorkId','') IS DISTINCT FROM v_caller::text)
      OR (p_model IS NOT NULL AND EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
        WHERE scans.league_season_id=p_season_id AND scans.source_version=source_version
          AND scans.model_version=p_model AND scans.next_change_at>now())) THEN
      RETURN jsonb_build_object('queued',0,'restarted',true);
    END IF;
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt'-'workId'-'workLease'-'scanExhaustedLease'-'parentWorkId'-'pageFingerprints'-'pageAfter')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,
        'scanPass',v_pass,'scanModel',p_model,'restartPass',v_pass);
    FOR v_try IN 1..4 LOOP
      v_page_key:=p_season_id::text||':restart:'||v_pass||CASE WHEN v_try=1 THEN '' ELSE ':'||v_try::text END;
      SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
        WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key;
      IF FOUND THEN
        IF v_existing_status IN ('pending','running','failed','succeeded') THEN
          RETURN jsonb_build_object('queued',0,'restarted',true);
        END IF;
        CONTINUE;
      END IF;
      v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key,now(),v_payload,selected_league);
      IF v_work IS NOT NULL THEN RETURN jsonb_build_object('queued',0,'restarted',true); END IF;
    END LOOP;
    RAISE EXCEPTION 'Trade revaluation scan restart is exhausted.' USING ERRCODE='PT409';
  END IF;
  IF v_caller IS NOT NULL THEN
    UPDATE private.work_items SET payload=payload||jsonb_build_object('scanPass',v_pass)
      ||CASE WHEN p_model IS NOT NULL THEN jsonb_build_object('scanModel',p_model) ELSE '{}'::jsonb END
      WHERE id=v_caller AND (payload->>'scanPass' IS DISTINCT FROM v_pass
        OR (p_model IS NOT NULL AND payload->>'scanModel' IS DISTINCT FROM p_model));
  END IF;
  -- A parent retrying after its committed handoff recognizes its pending, running or succeeded child, on any page.
  IF v_caller IS NOT NULL AND EXISTS(SELECT 1 FROM private.work_items child
    WHERE child.kind='trade-revaluation-scan' AND child.id IS DISTINCT FROM v_caller
      AND child.payload->>'seasonId'=p_season_id::text AND child.payload->>'scanPass'=v_pass
      AND child.payload->>'parentWorkId'=v_caller::text AND child.status IN ('pending','running','failed','succeeded')) THEN
    RETURN jsonb_build_object('queued',0,'handedOff',true);
  END IF;
  SELECT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status='running' AND active.id IS DISTINCT FROM v_caller
    AND active.payload->>'seasonId'=p_season_id::text AND COALESCE(active.payload->>'scanPass','')=v_pass
    AND active.id IS DISTINCT FROM NULLIF(p_context->>'parentWorkId','')::bigint) INTO v_owner_live;
  IF v_owner_live THEN
    IF v_after IS NOT NULL THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
    RAISE EXCEPTION 'Another trade revaluation scan owns the season.' USING ERRCODE='PT409';
  END IF;
  IF source_version IS NULL OR selected_league IS NULL THEN
    IF p_after IS NULL THEN DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id; END IF;
    RETURN jsonb_build_object('queued',queued);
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
  IF NOT v_busy THEN
  FOR v_trade_id IN SELECT keys.key_name::uuid FROM jsonb_object_keys(page_fingerprints) AS keys(key_name) ORDER BY keys.key_name LOOP
    IF private.refresh_queue_trade_revaluation(v_trade_id,page_fingerprints->>v_trade_id::text,p_model) THEN
      queued:=queued+1;
    ELSIF NOT EXISTS(SELECT 1 FROM private.trade_value_publications published WHERE published.trade_id=v_trade_id
      AND published.input_fingerprint=page_fingerprints->>v_trade_id::text AND published.model_version=p_model) THEN
      v_busy:=true; EXIT;
    END IF;
  END LOOP;
  END IF;
  IF v_busy THEN
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt'-'workId'-'workLease'-'scanExhaustedLease'-'parentWorkId')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,
        'scanPass',v_pass,'scanModel',p_model,'parentWorkId',v_caller::text);
    IF v_after IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('after',v_after); END IF;
    v_page_key:=p_season_id::text||':busy:'||v_pass||':'||COALESCE(v_after::text,'start')||':';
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
      IF v_busy_existing THEN RETURN jsonb_build_object('queued',queued,'busy',true); END IF;
      v_message:='trade-revaluation-scan-exhausted: season '||p_season_id::text||' has no retry capacity';
      IF v_caller IS NULL THEN RAISE EXCEPTION '%',v_message USING ERRCODE='PT409'; END IF;
      UPDATE private.work_items item SET payload=item.payload||jsonb_build_object('scanExhausted',true,
          'scanExhaustedSeason',p_season_id::text,'scanExhaustedAttempt',item.attempts,
          'scanExhaustedLease',item.lease_token::text,'last_error',v_message)
        WHERE item.id=v_caller;
      RETURN jsonb_build_object('queued',queued,'busy',false,'exhausted',true,'message',v_message);
    END IF;
    RETURN jsonb_build_object('queued',queued,'busy',true);
  END IF;
  IF v_has_more AND v_last IS NOT NULL THEN
    IF v_caller IS NOT NULL THEN
      UPDATE private.work_items SET payload=payload||jsonb_build_object('pageFingerprints',page_fingerprints,
        'pageAfter',v_last) WHERE id=v_caller;
    END IF;
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt'-'workId'-'workLease'-'scanExhaustedLease'-'parentWorkId'-'pageFingerprints'-'pageAfter')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,
        'scanPass',v_pass,'scanModel',p_model,'after',v_last,'parentWorkId',v_caller::text);
    v_page_key:=p_season_id::text||':page:'||v_pass||':'||v_last::text;
    SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key;
    IF FOUND THEN
      IF v_existing_status IN ('pending','running','failed') THEN
        RETURN jsonb_build_object('queued',queued,'hasMore',true,'after',v_last);
      ELSIF v_existing_status='succeeded' THEN
        RETURN jsonb_build_object('queued',queued,'handedOff',true);
      ELSE
        v_work:=NULL;
        FOR v_try IN 1..3 LOOP
          v_page_key:=(p_season_id::text||':page:'||v_pass||':'||v_last::text)||':recover:'||v_try::text;
          SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
            WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key;
          IF FOUND THEN
            IF v_existing_status IN ('pending','running','failed') THEN
              RETURN jsonb_build_object('queued',queued,'hasMore',true,'after',v_last);
            ELSIF v_existing_status='succeeded' THEN
              RETURN jsonb_build_object('queued',queued,'handedOff',true);
            END IF;
            CONTINUE;
          END IF;
          v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key,now(),
            v_payload||jsonb_build_object('recoveryAttempt',v_try),selected_league);
          EXIT WHEN v_work IS NOT NULL;
        END LOOP;
        IF v_work IS NULL THEN RAISE EXCEPTION 'Trade revaluation scan continuation is exhausted.' USING ERRCODE='PT409'; END IF;
      END IF;
    ELSE
      v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key,now(),v_payload,selected_league);
      IF v_work IS NULL THEN RAISE EXCEPTION 'Trade revaluation scan continuation is exhausted.' USING ERRCODE='PT409'; END IF;
    END IF;
    RETURN jsonb_build_object('queued',queued,'hasMore',true,'after',v_last);
  END IF;
  SELECT COALESCE(jsonb_object_agg(entry.key,entry.value),'{}'::jsonb) INTO v_fingerprints
  FROM (
    SELECT item.payload->'pageFingerprints' AS page_fingerprints
    FROM private.work_items item WHERE item.kind='trade-revaluation-scan' AND item.id IS DISTINCT FROM v_caller
      AND item.payload->>'seasonId'=p_season_id::text AND item.payload->>'scanPass'=v_pass
      AND item.status<>'dead' AND item.payload ? 'pageFingerprints'
    UNION ALL SELECT page_fingerprints
  ) page CROSS JOIN LATERAL jsonb_each_text(page.page_fingerprints) AS entry(key,value);
  IF p_model IS NOT NULL THEN
    INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
      VALUES(p_season_id,source_version,p_model,private.trade_revaluation_next_change(),v_fingerprints)
    ON CONFLICT(league_season_id) DO UPDATE SET source_version=EXCLUDED.source_version,model_version=EXCLUDED.model_version,
      next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
  ELSE
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
  END IF;
  RETURN jsonb_build_object('queued',queued);
END;
$$;
