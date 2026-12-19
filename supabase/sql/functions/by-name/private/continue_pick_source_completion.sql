-- Advance one ordered season of source-publication trade revaluation at a time. The released whole-season
-- scan publishes its cache once and work_finish calls back here when it succeeds, so the cursor advances only
-- after confirmed consumption and no polling work accumulates while a scan is active.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_item private.work_items%ROWTYPE; scope record;
  v_generation text; active integer; v_scan bigint; v_status text; v_key text; v_round integer;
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
    WHERE (v_run.downstream_cursor IS NULL OR queued.league_season_id>v_run.downstream_cursor)
      AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
        AND trade.status IN ('pending','accepted'))
    ORDER BY queued.league_season_id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_key:=scope.league_season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text;
    SELECT item.status INTO v_status FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.key=v_key ORDER BY item.id DESC LIMIT 1;
    IF v_status='succeeded' THEN
      UPDATE private.pick_refresh_runs SET downstream_cursor=scope.league_season_id,
        updated_at=now(),last_progress_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
      v_run.downstream_cursor:=scope.league_season_id;
      CONTINUE;
    END IF;
    v_scan:=private.work_enqueue('trade-revaluation-scan',v_key,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
        'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
        'sourceVersion',p_source_version,'generation',v_generation,
        'nextSeason',scope.league_season_id),scope.league_id);
    IF v_scan IS NOT NULL THEN
      UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM public.trades trade WHERE trade.id=schedule.trade_id
          AND trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted');
    END IF;
    RETURN;
  END LOOP;
END;
$$;
