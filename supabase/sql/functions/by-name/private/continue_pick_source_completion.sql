-- Advance one ordered season of source-publication trade revaluation at a time. The bounded paged scan publishes
-- its cache once on its final page and work_finish calls back here when it succeeds, so the cursor advances only
-- after confirmed consumption and no polling work accumulates while a scan is active.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_item private.work_items%ROWTYPE; scope record;
  v_generation text; active integer; v_scan bigint; v_status text; v_key text; v_round integer; v_seq bigint; v_try integer;
  v_dead integer; v_resume bigint;
BEGIN
  SELECT * INTO v_item FROM private.work_items WHERE id=p_work_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_generation:=COALESCE(v_item.payload->>'generation','');
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version)
    OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO active FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
    AND item.payload->>'sourcePublication'='true' AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_generation AND item.status IN ('pending','running','failed');
  IF active>0 THEN RETURN; END IF;
  FOR v_round IN 1..100 LOOP
    SELECT queued.league_id,queued.league_season_id,queued.version INTO scope
    FROM private.screen_refresh_queue queued
      JOIN public.league_seasons season ON season.id=queued.league_season_id
      JOIN public.leagues league ON league.id=season.league_id AND league.deleted_at IS NULL
    WHERE (v_run.downstream_cursor IS NULL OR queued.league_season_id>v_run.downstream_cursor)
      AND EXISTS(SELECT 1 FROM public.league_seasons current_season
        WHERE current_season.league_id=season.league_id AND current_season.is_current)
      AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
        AND trade.status IN ('pending','accepted'))
    ORDER BY queued.league_season_id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_key:=scope.league_season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text;
    -- Consumption evidence is this publication generation's own succeeded scan for the season, never a previous
    -- same-day success from another generation.
    SELECT item.id INTO v_scan FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'
        AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_generation
        AND item.payload->>'seasonId'=scope.league_season_id::text AND item.status='succeeded'
        AND EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
          JOIN private.trade_revaluation_scan_consumptions consumed ON consumed.league_season_id=scans.league_season_id
            AND consumed.source_version=scans.source_version AND consumed.model_version IS NOT DISTINCT FROM scans.model_version
            AND consumed.generation=v_generation
            AND consumed.pass=COALESCE(item.payload->>'scanPass','')
            AND consumed.model_version=COALESCE(NULLIF(item.payload->>'scanModel',''),consumed.model_version)
          WHERE scans.league_season_id=scope.league_season_id
            AND scans.next_change_at>now()
            AND scans.source_version=private.trade_revaluation_source_version(scope.league_season_id))
        AND NOT EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='trade-revaluation-scan'
          AND other.payload->>'sourcePublication'='true' AND other.payload->>'sourceVersion'=p_source_version
          AND COALESCE(other.payload->>'generation','')=v_generation
          AND other.payload->>'seasonId'=scope.league_season_id::text
          AND other.status IN ('pending','running','failed'))
      ORDER BY item.id DESC LIMIT 1;
    IF v_scan IS NOT NULL THEN
      UPDATE private.pick_refresh_runs SET downstream_cursor=scope.league_season_id,
        updated_at=now(),last_progress_at=now(),
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
      v_run.downstream_cursor:=scope.league_season_id;
      CONTINUE;
    END IF;
    SELECT count(*) INTO v_dead FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'
        AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_generation
        AND item.payload->>'seasonId'=scope.league_season_id::text AND item.status='dead';
    IF v_dead>=3 THEN
      UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation
          AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
      RETURN;
    END IF;
    v_scan:=private.work_enqueue('trade-revaluation-scan',v_key,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
        'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
        'sourceVersion',p_source_version,'generation',v_generation,
        'nextSeason',scope.league_season_id),scope.league_id);
    IF v_scan IS NULL THEN
      -- Retry keys include the publication generation and search past retained terminal keys instead of
      -- resetting the sequence per generation and silently colliding with an earlier attempt.
      FOR v_try IN 1..8 LOOP
        UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_generation
          RETURNING continuation_seq INTO v_seq;
        v_scan:=private.work_enqueue('trade-revaluation-scan',v_key||':retry:'||v_generation||':'||v_seq::text,now(),
          jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
            'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
            'sourceVersion',p_source_version,'generation',v_generation,
            'nextSeason',scope.league_season_id),scope.league_id);
        EXIT WHEN v_scan IS NOT NULL;
      END LOOP;
      IF v_scan IS NULL THEN
        UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_generation
            AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
        RETURN;
      END IF;
    END IF;
    -- Reserve the one extra analysis allowance per season and Eastern day atomically across modern, legacy,
    -- replacement and retry keys; a pending scan that already granted it cannot be granted twice.
    PERFORM private.reserve_trade_reanalysis_day(scope.league_season_id);
    RETURN;
  END LOOP;
  v_resume:=NULL;
  FOR v_try IN 1..3 LOOP
    UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation
      RETURNING continuation_seq INTO v_seq;
    v_resume:=private.work_enqueue('pick-source-completion',p_source_version||':'||v_generation||':resume:'||
      COALESCE(v_run.downstream_cursor::text,'00000000-0000-0000-0000-000000000000')||':'||v_seq::text,now(),
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
    EXIT WHEN v_resume IS NOT NULL;
  END LOOP;
  IF v_resume IS NULL THEN
    UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation
        AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
  END IF;
END;
$$;
