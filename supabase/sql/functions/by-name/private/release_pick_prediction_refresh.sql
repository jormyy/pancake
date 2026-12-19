-- Release trade re-analysis once per completed publication, only after the indexed scan, every league unit and all
-- current per-league coverage evidence are done. The run row makes the release once-only.
CREATE OR REPLACE FUNCTION private.release_pick_prediction_refresh(p_source_version text,p_legacy boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_generation text:=private.pick_source_generation();
  v_enqueued bigint; target uuid;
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
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL
    AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_run.generation AND item.status<>'succeeded') THEN
    RETURN false;
  END IF;
  IF NOT p_legacy THEN
    IF EXISTS(SELECT 1 FROM private.pick_refresh_coverage coverage WHERE coverage.path='source'
      AND coverage.revision=p_source_version AND coverage.generation=v_run.generation AND coverage.decision='unresolved') THEN
      RETURN false;
    END IF;
    FOR target IN
      SELECT league.id FROM public.leagues league
      WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
        AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_coverage coverage WHERE coverage.path='source'
          AND coverage.revision=p_source_version AND coverage.generation=v_run.generation
          AND coverage.league_id=league.id AND coverage.decision IN ('priced','ineligible'))
      ORDER BY league.id LIMIT 32
    LOOP
      PERFORM private.work_enqueue('pick-predictions',
        'source:'||p_source_version||':'||v_run.generation||':recover:'||target::text,now(),
        jsonb_build_object('leagueId',target,'sourceVersion',p_source_version,'generation',v_run.generation),target);
    END LOOP;
    IF EXISTS(SELECT 1 FROM public.leagues league
      WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
        AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_coverage coverage WHERE coverage.path='source'
          AND coverage.revision=p_source_version AND coverage.generation=v_run.generation
          AND coverage.league_id=league.id AND coverage.decision IN ('priced','ineligible'))) THEN
      RETURN false;
    END IF;
  END IF;
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  UPDATE private.pick_refresh_runs SET rearmed_at=now(),completed_at=COALESCE(completed_at,now()),updated_at=now()
    WHERE path='source' AND revision=p_source_version AND generation=v_run.generation AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  PERFORM private.work_enqueue('pick-source-completion',p_source_version||':'||v_run.generation,now(),
    jsonb_build_object('sourceVersion',p_source_version,'generation',v_run.generation));
  RETURN true;
END;
$$;
