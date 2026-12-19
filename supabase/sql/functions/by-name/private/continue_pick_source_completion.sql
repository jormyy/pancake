-- Page source-publication trade scans with a durable season cursor, backpressure and a current-generation check.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE scope record; last_id uuid; scanned integer:=0; has_more boolean:=false; scan bigint; active integer; capacity integer;
  v_generation text;
BEGIN
  SELECT COALESCE(item.payload->>'generation','') INTO v_generation FROM private.work_items item WHERE item.id=p_work_id;
  v_generation:=COALESCE(v_generation,'');
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version)
    OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN; END IF;
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO active FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
    AND item.status IN ('pending','running','failed');
  capacity:=GREATEST(0,LEAST(8,8-active));
  IF capacity>0 THEN
    FOR scope IN
      WITH page AS (
        SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
        FROM private.screen_refresh_queue queued
        JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=p_source_version
          AND run.generation=v_generation
        WHERE (run.downstream_cursor IS NULL OR queued.league_season_id>run.downstream_cursor)
          AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
            AND trade.status IN ('pending','accepted'))
        ORDER BY queued.league_season_id LIMIT capacity+1
      ) SELECT * FROM page
    LOOP
      scanned:=scanned+1;
      IF scanned>capacity THEN has_more:=true; EXIT; END IF;
      last_id:=scope.league_season_id;
      scan:=private.work_enqueue('trade-revaluation-scan',
        scope.league_season_id::text||':source:'||p_source_version||':'||v_generation,now(),
        jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,'seasonId',scope.league_season_id,
          'version',scope.version,'sourcePublication',true,'sourceVersion',p_source_version,'generation',v_generation),
        scope.league_id);
      IF scan IS NOT NULL THEN
        UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM (SELECT trade.id FROM public.trades trade
          JOIN private.trade_revaluation_schedule pending ON pending.trade_id=trade.id
          WHERE trade.league_season_id=scope.league_season_id AND trade.status IN ('pending','accepted')
            AND pending.next_allowed_at>now() ORDER BY trade.id LIMIT 200) victims
        WHERE schedule.trade_id=victims.id;
      END IF;
    END LOOP;
  ELSE
    has_more:=true;
  END IF;
  UPDATE private.pick_refresh_runs SET downstream_cursor=COALESCE(last_id,downstream_cursor),updated_at=now(),
    last_progress_at=CASE WHEN scanned>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  IF has_more THEN
    -- Bounded pending scans: a full window defers the next page instead of stacking another page now.
    PERFORM private.work_enqueue('pick-source-completion',
      p_source_version||':'||v_generation||':after:'||COALESCE(last_id,'00000000-0000-0000-0000-000000000000')::text||':'||p_work_id::text,
      CASE WHEN capacity=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
  END IF;
END;
$$;
