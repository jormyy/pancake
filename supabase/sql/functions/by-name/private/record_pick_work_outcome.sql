-- Record one outcome per queue attempt. Duplicate delivery and retries never inflate totals; committed save
-- changes are preserved across later errors; unchanged counts only a league's terminal transition from zero changes,
-- and a no-op final page leaves the league's changed total intact.
CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text,p_priced integer DEFAULT 0,p_continued boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text; covered_generation text;
  terminal boolean; stored private.pick_refresh_league_work%ROWTYPE; v_old_changed bigint:=0; v_old_state text;
  v_sum_changed bigint:=0; v_sum_priced bigint:=0; v_success boolean;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id FOR UPDATE;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') OR item.league_id IS NULL THEN RETURN; END IF;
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
  v_success:=p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL;
  IF v_success THEN
    SELECT * INTO stored FROM private.pick_refresh_league_work
      WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
        AND league_id=item.league_id FOR UPDATE;
    IF NOT FOUND THEN
      -- Legacy direct outcome calls have no committed-save note; record their changed totals once here.
      INSERT INTO private.pick_refresh_league_work(path,revision,generation,league_id,changed,priced)
        VALUES(covered_path,covered_revision,covered_generation,item.league_id,
          GREATEST(COALESCE(p_updated,0),0),GREATEST(COALESCE(p_priced,0),0));
      v_old_changed:=GREATEST(COALESCE(p_updated,0),0); v_old_state:=NULL;
      IF terminal THEN
        UPDATE private.pick_refresh_league_work SET terminal_state='processed',updated_at=now()
          WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
            AND league_id=item.league_id;
      END IF;
    ELSE
      v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
      IF terminal THEN
        UPDATE private.pick_refresh_league_work SET terminal_state='processed',updated_at=now()
          WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
            AND league_id=item.league_id AND terminal_state IS NULL;
      END IF;
    END IF;
  END IF;
  SELECT COALESCE(sum(work.changed),0),COALESCE(sum(work.priced),0) INTO v_sum_changed,v_sum_priced
    FROM private.pick_refresh_league_work work WHERE work.path=covered_path
      AND work.revision=covered_revision AND work.generation=covered_generation;
  UPDATE private.pick_refresh_runs run SET
    stages=run.stages+1,
    processed=run.processed+CASE WHEN terminal AND v_success AND v_old_state IS DISTINCT FROM 'processed' THEN 1 ELSE 0 END,
    unchanged=run.unchanged+CASE WHEN terminal AND v_success AND v_old_state IS DISTINCT FROM 'processed'
      AND v_old_changed=0 THEN 1 ELSE 0 END,
    stale=run.stale+CASE WHEN terminal AND p_stale IS NOT NULL THEN 1 ELSE 0 END,
    failed=run.failed+CASE WHEN terminal AND p_error IS NOT NULL THEN 1 ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN terminal AND p_unsupported IS NOT NULL THEN 1 ELSE 0 END,
    picks_changed=v_sum_changed,priced=v_sum_priced,
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=now(),updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision AND run.generation=covered_generation;
END;
$$;
