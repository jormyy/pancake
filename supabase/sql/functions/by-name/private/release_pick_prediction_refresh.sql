-- Release trade re-analysis once per completed publication, only after the indexed scan, every league unit and all
-- current per-league coverage evidence are done. The run row makes the release once-only; each recoverable gap
-- gets its own bounded sequence key so a second invalidation has a runnable idempotent successor.
CREATE OR REPLACE FUNCTION private.release_pick_prediction_refresh(p_source_version text,p_legacy boolean DEFAULT false,p_exclude_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_generation text:=private.pick_source_generation();
  v_enqueued bigint; v_scope record; v_scan bigint; v_entered integer; v_last uuid; v_more boolean; v_more_count integer; v_try integer; v_payload jsonb; v_scan_key text;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND THEN
    IF NOT p_legacy THEN RETURN false; END IF;
    INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
      VALUES('source',p_source_version,v_generation,true)
      ON CONFLICT(path,revision) DO UPDATE SET generation=EXCLUDED.generation,scan_complete=true,rearmed_at=NULL;
    SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version;
  ELSIF v_run.generation IS DISTINCT FROM v_generation THEN
    RETURN false;
  END IF;
  IF v_run.rearmed_at IS NOT NULL THEN RETURN true; END IF;
  IF NOT v_run.scan_complete THEN RETURN false; END IF;
  -- League units and any other coordinator for the run block release; the coordinator calling this release is
  -- excluded so its own running row does not deadlock the handoff.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.id IS DISTINCT FROM p_exclude_work_id
    AND (NOT p_legacy OR item.league_id IS NOT NULL
      OR (NOT (item.league_id IS NULL AND item.status='running' AND item.invocation_key IS NOT NULL)
        AND (item.status<>'pending' OR COALESCE((item.payload->>'coordinator')::boolean,false))))
    AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_run.generation AND item.status IN ('pending','running','failed')) THEN
    RETURN false;
  END IF;
  IF p_legacy THEN
    -- Old callers keep the pre-queue publication behavior: rearm the open trades' nightly schedule and queue their
    -- indexed scan for today before the completion marker is written.
    FOR v_scope IN SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
      FROM private.screen_refresh_queue queued JOIN public.trades trade ON trade.league_season_id=queued.league_season_id
      WHERE trade.status IN ('pending','accepted') LOOP
      v_scan_key:=v_scope.league_season_id::text||':source:'||
        (now() AT TIME ZONE 'America/New_York')::date::text;
      v_payload:=jsonb_build_object('revaluationScan',true,'leagueId',v_scope.league_id,'seasonId',v_scope.league_season_id,
        'version',v_scope.version,'sourcePublication',true,'legacySourceVersion',p_source_version,
        'generation',private.pick_source_generation());
      v_scan:=private.work_enqueue('trade-revaluation-scan',v_scan_key,now(),v_payload,v_scope.league_id);
      IF v_scan IS NULL THEN
        UPDATE private.work_items item SET status='pending',due_at=now(),completed_at=NULL,attempts=0,
          payload=v_payload,last_error=NULL,lease_token=NULL,lease_until=NULL,invocation_key=NULL
          WHERE item.kind='trade-revaluation-scan' AND item.key=v_scan_key AND item.status='dead'
            AND item.payload->>'seasonId'=v_scope.league_season_id::text
            AND item.last_error='Ambiguous unlabelled source publication scan retired at upgrade'
          RETURNING item.id INTO v_scan;
      END IF;
      IF v_scan IS NOT NULL THEN
        PERFORM private.reserve_trade_reanalysis_day(v_scope.league_season_id);
      END IF;
    END LOOP;
  ELSE
    -- Late eligible entrants behind the completed cursor are checked in durable indexed pages; only a complete
    -- entrant pass advances to the bounded completion rule so a 10,000-league release never scans them all at once.
    IF NOT v_run.entrants_complete THEN
      -- Page eligible candidate IDs first (bounded by examined leagues, not by missing progress rows), then
      -- insert missing progress and advance the cursor to the last examined ID even when every row already existed.
      -- Page raw indexed league IDs first so sparse eligibility never scans an unbounded range; advance across
      -- rows even when none of them is eligible.
      WITH raw AS MATERIALIZED (
        SELECT league.id FROM public.leagues league
        WHERE league.id > COALESCE(v_run.entrant_after,'00000000-0000-0000-0000-000000000000'::uuid)
        ORDER BY league.id LIMIT 1000
      ), candidate AS MATERIALIZED (
        SELECT raw.id FROM raw
        WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=raw.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=raw.id AND pick.round BETWEEN 1 AND 3)
      ), added AS (
        INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
        SELECT 'source',p_source_version,v_run.generation,candidate.id,true FROM candidate
        ON CONFLICT(path,revision,generation,league_id) DO NOTHING
        RETURNING league_id)
      SELECT (SELECT count(*) FROM added),
        (SELECT raw.id FROM raw ORDER BY raw.id DESC LIMIT 1),
        (SELECT count(*) FROM raw)
        INTO v_entered,v_last,v_more_count;
      v_last:=COALESCE(v_last,v_run.entrant_after);
      v_more:=v_more_count>=1000;
      IF v_more THEN
        UPDATE private.pick_refresh_runs SET entrant_after=v_last,recheck_seq=recheck_seq+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_run.generation;
        PERFORM private.flush_pick_refresh_recheck('source',p_source_version,v_run.generation);
        RETURN false;
      END IF;
      UPDATE private.pick_refresh_runs SET entrant_after=v_last,entrants_complete=true,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_run.generation;
    END IF;
    IF NOT private.pick_reconcile_page('source',p_source_version,v_run.generation,32) THEN
      RETURN false;
    END IF;
  END IF;
  -- A wake that landed during reconciliation or left a pending coordinator must be served before rearming;
  -- otherwise it would be ignored once rearmed_at is final. Flush schedules one when drained and the active check
  -- rejects rearming while any other unit or coordinator remains.
  PERFORM private.flush_pick_refresh_recheck('source',p_source_version,v_run.generation);
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation FOR UPDATE;
  IF NOT FOUND OR v_run.recheck_seq>v_run.recheck_scheduled_seq
    OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.id IS DISTINCT FROM p_exclude_work_id
      AND (NOT p_legacy OR item.league_id IS NOT NULL
      OR (NOT (item.league_id IS NULL AND item.status='running' AND item.invocation_key IS NOT NULL)
        AND (item.status<>'pending' OR COALESCE((item.payload->>'coordinator')::boolean,false))))
      AND item.payload->>'sourceVersion'=p_source_version
      AND COALESCE(item.payload->>'generation','')=v_run.generation AND item.status IN ('pending','running','failed')) THEN
    RETURN false;
  END IF;
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  IF v_enqueued<0 THEN
    -- Record exhaustion durably without throwing away work_finish or expiry cleanup; leave the run unrearmed so the
    -- alert stays visible until missing trade targets become runnable again.
    UPDATE private.pick_refresh_runs SET alert_state='trade-reanalysis-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'trade-reanalysis-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
        AND alert_state IS DISTINCT FROM 'trade-reanalysis-exhausted';
    RETURN false;
  END IF;
  UPDATE private.pick_refresh_runs SET alert_state=CASE WHEN alert_state IN ('trade-reanalysis-exhausted','coordinator-exhausted') THEN NULL ELSE alert_state END,
    rearmed_at=now(),completed_at=COALESCE(completed_at,now()),alert_notified_at=CASE WHEN alert_state IN ('trade-reanalysis-exhausted','coordinator-exhausted') THEN NULL ELSE alert_notified_at END,updated_at=now()
    WHERE path='source' AND revision=p_source_version AND generation=v_run.generation AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  -- Legacy completion already queued today's source scan for every open scope; only the per-generation modern path
  -- fans out into the paged source completion work so the daily trade analysis is not queued twice.
  IF NOT p_legacy THEN
    FOR v_try IN 1..3 LOOP
      v_enqueued:=private.work_enqueue('pick-source-completion',p_source_version||':'||v_run.generation||
          CASE WHEN v_try=1 THEN '' ELSE ':handoff:'||txid_current()::text||':'||v_try::text END,now(),
        jsonb_build_object('sourceVersion',p_source_version,'generation',v_run.generation));
      EXIT WHEN v_enqueued IS NOT NULL;
    END LOOP;
    IF v_enqueued IS NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item
      WHERE item.kind='pick-source-completion' AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','running','failed')) THEN
      UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
          AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
    END IF;
  END IF;
  RETURN true;
END;
$$;
