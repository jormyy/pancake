-- Page source-publication trade scans with a durable season and trade cursor, backpressure and a current-generation
-- check. Each queued scan covers at most 200 trades and the consumer rejects obsolete publication work.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; scope record; last_season uuid; trade_cursor uuid;
  next_season uuid; trade_ids uuid[]; last_trade uuid; page_count integer; scanned integer:=0;
  has_more boolean:=false; scan bigint; active integer; capacity integer; v_generation text; step integer;
BEGIN
  SELECT COALESCE(item.payload->>'generation','') INTO v_generation FROM private.work_items item WHERE item.id=p_work_id;
  v_generation:=COALESCE(v_generation,'');
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version)
    OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  last_season:=v_run.downstream_cursor; trade_cursor:=v_run.downstream_trade_cursor;
  SELECT count(*) INTO active FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
    AND item.status IN ('pending','running','failed');
  capacity:=GREATEST(0,LEAST(8,8-active));
  IF capacity>0 THEN
    FOR step IN 1..capacity LOOP
      SELECT queued.league_id,queued.league_season_id,queued.version INTO scope
      FROM private.screen_refresh_queue queued
      WHERE (last_season IS NULL OR queued.league_season_id>last_season)
        AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
          AND trade.status IN ('pending','accepted'))
      ORDER BY queued.league_season_id LIMIT 1;
      EXIT WHEN NOT FOUND;
      SELECT array_agg(page.id ORDER BY page.id) INTO trade_ids FROM (
        SELECT trade.id FROM public.trades trade
        WHERE trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted')
          AND (trade_cursor IS NULL OR trade.id>trade_cursor)
        ORDER BY trade.id LIMIT 200
      ) page;
      IF trade_ids IS NULL THEN
        last_season:=scope.league_season_id; trade_cursor:=NULL;
        CONTINUE;
      END IF;
      page_count:=array_length(trade_ids,1);
      last_trade:=trade_ids[page_count];
      scan:=private.work_enqueue('trade-revaluation-scan',
        scope.league_season_id::text||':source:'||p_source_version||':'||v_generation||':'
          ||COALESCE(trade_cursor::text,'00000000-0000-0000-0000-000000000000')::text,now(),
        jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,'seasonId',scope.league_season_id,
          'version',scope.version,'sourcePublication',true,'sourceVersion',p_source_version,
          'generation',v_generation,'after',trade_cursor),
        scope.league_id);
      IF scan IS NOT NULL THEN
        UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
          WHERE schedule.trade_id=ANY(trade_ids) AND schedule.next_allowed_at>now();
        scanned:=scanned+1;
      END IF;
      IF page_count<200 OR NOT EXISTS(SELECT 1 FROM public.trades trade
        WHERE trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted')
          AND trade.id>last_trade) THEN
        last_season:=scope.league_season_id; trade_cursor:=NULL;
      ELSE
        trade_cursor:=last_trade;
      END IF;
    END LOOP;
  END IF;
  IF capacity>0 THEN
    SELECT queued.league_season_id INTO next_season
    FROM private.screen_refresh_queue queued
    WHERE (last_season IS NULL OR queued.league_season_id>last_season)
      AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
        AND trade.status IN ('pending','accepted'))
    ORDER BY queued.league_season_id LIMIT 1;
    IF next_season IS NOT NULL THEN
      has_more:=EXISTS(SELECT 1 FROM public.trades trade
        WHERE trade.league_season_id=next_season AND trade.status IN ('pending','accepted')
          AND (trade_cursor IS NULL OR trade.id>trade_cursor));
    END IF;
  ELSE
    has_more:=true;
  END IF;
  UPDATE private.pick_refresh_runs SET downstream_cursor=COALESCE(last_season,downstream_cursor),
    downstream_trade_cursor=trade_cursor,updated_at=now(),
    last_progress_at=CASE WHEN scanned>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  IF has_more THEN
    -- Bounded pending scans: a full window defers the next page instead of stacking another page now.
    PERFORM private.work_enqueue('pick-source-completion',
      p_source_version||':'||v_generation||':after:'||COALESCE(last_season,'00000000-0000-0000-0000-000000000000')::text
        ||':'||COALESCE(trade_cursor,'00000000-0000-0000-0000-000000000000')::text||':'||p_work_id::text,
      CASE WHEN capacity=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
  END IF;
END;
$$;
