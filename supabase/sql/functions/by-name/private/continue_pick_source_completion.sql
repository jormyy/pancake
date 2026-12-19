-- Advance one bounded source-publication trade page at a time. A page carries its exact trade ids and range to the
-- consumer; another page waits while a scan is active, and only a successful scan advances the durable cursor.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_item private.work_items%ROWTYPE; scope record; last_season uuid;
  trade_cursor uuid; trade_ids uuid[]; last_trade uuid; page_count integer; active integer; v_generation text;
  v_next_season uuid; v_next_trade uuid; v_seq bigint; v_key text;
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
    IF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-source-completion' AND item.id<>p_work_id
      AND item.status IN ('pending','failed') AND item.payload->>'sourceVersion'=p_source_version
      AND COALESCE(item.payload->>'generation','')=v_generation) THEN
      PERFORM private.work_enqueue('pick-source-completion',
        p_source_version||':'||v_generation||':wait:'||(v_run.continuation_seq+1)::text,now()+interval '20 seconds',
        jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
      UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    END IF;
    RETURN;
  END IF;
  last_season:=v_run.downstream_cursor; trade_cursor:=v_run.downstream_trade_cursor;
  SELECT queued.league_id,queued.league_season_id,queued.version INTO scope
  FROM private.screen_refresh_queue queued
  WHERE ((trade_cursor IS NOT NULL AND queued.league_season_id=last_season)
      OR (trade_cursor IS NULL AND (last_season IS NULL OR queued.league_season_id>last_season)))
    AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
      AND trade.status IN ('pending','accepted'))
  ORDER BY queued.league_season_id LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT array_agg(page.id ORDER BY page.id) INTO trade_ids FROM (
    SELECT trade.id FROM public.trades trade
    WHERE trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted')
      AND (trade_cursor IS NULL OR trade.id>trade_cursor) ORDER BY trade.id LIMIT 200
  ) page;
  IF trade_ids IS NULL THEN
    UPDATE private.pick_refresh_runs SET downstream_cursor=scope.league_season_id,downstream_trade_cursor=NULL,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    PERFORM private.work_enqueue('pick-source-completion',
      p_source_version||':'||v_generation||':wait:'||(v_run.continuation_seq+1)::text,now(),
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
    RETURN;
  END IF;
  page_count:=array_length(trade_ids,1); last_trade:=trade_ids[page_count];
  v_next_season:=scope.league_season_id;
  v_next_trade:=CASE WHEN EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=scope.league_season_id
      AND trade.status IN ('pending','accepted') AND trade.id>last_trade) THEN last_trade ELSE NULL END;
  v_key:=scope.league_season_id::text||':source:'||p_source_version||':'||v_generation||':'
    ||COALESCE(trade_cursor::text,'00000000-0000-0000-0000-000000000000')::text;
  PERFORM private.work_enqueue('trade-revaluation-scan',v_key,now(),
    jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,'seasonId',scope.league_season_id,
      'version',scope.version,'sourcePublication',true,'sourceVersion',p_source_version,
      'generation',v_generation,'after',trade_cursor,'tradeIds',to_jsonb(trade_ids),
      'nextSeason',v_next_season,'nextTrade',v_next_trade,'finalPage',v_next_trade IS NULL),
    scope.league_id);
  UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
    WHERE schedule.trade_id=ANY(trade_ids) AND schedule.next_allowed_at>now();
  UPDATE private.pick_refresh_runs SET updated_at=now() WHERE path='source' AND revision=p_source_version AND generation=v_generation;
END;
$$;
