-- Advance one ordered season of source-publication trade revaluation at a time. The released trade scan refreshes
-- the whole season and publishes its cache once; this completion item waits while that scan is active and then
-- carries the run's durable season cursor to the next queued season.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_item private.work_items%ROWTYPE; scope record;
  v_generation text; active integer; v_scan bigint;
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
  IF active>0 THEN
    PERFORM private.work_enqueue('pick-source-completion',
      p_source_version||':'||v_generation||':wait:'||(v_run.continuation_seq+1)::text,now()+interval '20 seconds',
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
    UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    RETURN;
  END IF;
  SELECT queued.league_id,queued.league_season_id,queued.version INTO scope
  FROM private.screen_refresh_queue queued
  WHERE (v_run.downstream_cursor IS NULL OR queued.league_season_id>v_run.downstream_cursor)
    AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
      AND trade.status IN ('pending','accepted'))
  ORDER BY queued.league_season_id LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE private.pick_refresh_runs SET downstream_cursor=scope.league_season_id,
    downstream_trade_cursor=NULL,updated_at=now(),last_progress_at=now()
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  v_scan:=private.work_enqueue('trade-revaluation-scan',
    scope.league_season_id::text||':source:'||p_source_version||':'||v_generation,
    now(),jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
      'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
      'sourceVersion',p_source_version,'generation',v_generation,
      'nextSeason',scope.league_season_id),scope.league_id);
  IF v_scan IS NOT NULL THEN
    UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
      FROM public.trades trade WHERE trade.id=schedule.trade_id
        AND trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted');
    PERFORM private.work_enqueue('pick-source-completion',
      p_source_version||':'||v_generation||':wait:'||(v_run.continuation_seq+1)::text,
      now()+interval '20 seconds',jsonb_build_object('sourceVersion',p_source_version,
        'generation',v_generation,'fromWorkId',p_work_id));
    UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1
      WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  END IF;
END;
$$;
