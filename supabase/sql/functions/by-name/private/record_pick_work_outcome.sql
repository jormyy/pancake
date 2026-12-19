-- Record one outcome per queue attempt. Duplicate delivery adds nothing; stage costs stay separate from terminal
-- outcomes, and committed changed/priced counts aggregate once per league revision across attempts and continuation
-- units while a no-op terminal page leaves the league's unchanged total intact.
CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text,p_priced integer DEFAULT 0,p_continued boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text; covered_generation text;
  terminal boolean;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id FOR UPDATE;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') OR item.league_id IS NULL THEN RETURN; END IF;
  -- A duplicate delivery of the same attempt is ignored; a retry has a new attempt number.
  UPDATE private.work_items SET pick_metrics_attempt=item.attempts,
    pick_unsupported=item.pick_unsupported OR p_unsupported IS NOT NULL,
    pick_continued=item.pick_continued OR COALESCE(p_continued,false)
    WHERE id=item.id AND pick_metrics_attempt IS DISTINCT FROM item.attempts
    RETURNING * INTO item;
  IF NOT FOUND THEN RETURN; END IF;
  covered_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  covered_revision:=CASE WHEN covered_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  covered_generation:=CASE WHEN covered_path='daily' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  IF covered_revision IS NULL THEN RETURN; END IF;
  IF covered_path='daily' THEN
    PERFORM private.ensure_pick_refresh_run('daily',covered_revision);
  ELSIF NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source'
    AND run.revision=covered_revision AND run.generation=covered_generation) THEN
    RETURN;
  END IF;
  terminal:=NOT p_continued;
  IF p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL THEN
    INSERT INTO private.pick_refresh_league_work(path,revision,generation,league_id,changed,priced)
      VALUES(covered_path,covered_revision,covered_generation,item.league_id,
        GREATEST(COALESCE(p_updated,0),0),GREATEST(COALESCE(p_priced,0),0))
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET
        changed=private.pick_refresh_league_work.changed+GREATEST(COALESCE(p_updated,0),0),
        priced=private.pick_refresh_league_work.priced+GREATEST(COALESCE(p_priced,0),0);
  END IF;
  UPDATE private.pick_refresh_runs run SET
    stages=run.stages+1,
    processed=run.processed+CASE WHEN terminal AND p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL THEN 1 ELSE 0 END,
    unchanged=run.unchanged+CASE WHEN terminal AND p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL
      AND COALESCE(p_updated,0)=0 THEN 1 ELSE 0 END,
    stale=run.stale+CASE WHEN terminal AND p_stale IS NOT NULL THEN 1 ELSE 0 END,
    failed=run.failed+CASE WHEN terminal AND p_error IS NOT NULL THEN 1 ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN terminal AND p_unsupported IS NOT NULL THEN 1 ELSE 0 END,
    picks_changed=CASE WHEN p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL
      THEN (SELECT COALESCE(sum(work.changed),0) FROM private.pick_refresh_league_work work
        WHERE work.path=covered_path AND work.revision=covered_revision AND work.generation=covered_generation)
      ELSE run.picks_changed END,
    priced=CASE WHEN p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL
      THEN (SELECT COALESCE(sum(work.priced),0) FROM private.pick_refresh_league_work work
        WHERE work.path=covered_path AND work.revision=covered_revision AND work.generation=covered_generation)
      ELSE run.priced END,
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    -- Null and nonpositive CPU are unavailable, not zero-work evidence, including legacy direct calls.
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=now(),updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision AND run.generation=covered_generation;
END;
$$;
