-- Page source-publication trade scans with a durable season cursor, rather than looping every scope in the source barrier.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE scope record; last_id uuid; scanned integer:=0; has_more boolean:=false; scan bigint;
BEGIN
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  FOR scope IN
    WITH page AS (
      SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
      FROM private.screen_refresh_queue queued
      JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=p_source_version
      WHERE (run.downstream_cursor IS NULL OR queued.league_season_id>run.downstream_cursor)
        AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
          AND trade.status IN ('pending','accepted'))
      ORDER BY queued.league_season_id LIMIT 33
    ) SELECT * FROM page
  LOOP
    scanned:=scanned+1;
    IF scanned>32 THEN has_more:=true; EXIT; END IF;
    last_id:=scope.league_season_id;
    scan:=private.work_enqueue('trade-revaluation-scan',scope.league_season_id::text||':source:'||p_source_version,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,'seasonId',scope.league_season_id,
        'version',scope.version,'sourcePublication',true,'sourceVersion',p_source_version),scope.league_id);
    IF scan IS NOT NULL THEN
      UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=scope.league_season_id
        AND trade.status IN ('pending','accepted');
    END IF;
  END LOOP;
  UPDATE private.pick_refresh_runs SET downstream_cursor=COALESCE(last_id,downstream_cursor),updated_at=now()
    WHERE path='source' AND revision=p_source_version;
  IF has_more THEN
    PERFORM private.work_enqueue('pick-source-completion',p_source_version||':after:'||last_id::text||':'||p_work_id::text,now(),
      jsonb_build_object('sourceVersion',p_source_version,'fromWorkId',p_work_id));
  END IF;
END;
$$;
