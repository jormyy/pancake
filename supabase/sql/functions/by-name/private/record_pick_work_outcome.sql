-- Record one outcome per queue attempt. Duplicate delivery and retries never inflate totals; committed save
-- changes are preserved across later errors; unchanged counts only a league's terminal transition from zero changes,
-- and a no-op final page leaves the league's changed total intact.
CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text,p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,
  p_unsupported_revision bigint DEFAULT NULL,
  p_reclaimed_token uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text; covered_generation text;
  terminal boolean; stored private.pick_refresh_league_progress%ROWTYPE; v_old_changed bigint:=0; v_old_state text;
  v_success boolean; v_new_state text; v_transition boolean:=false; v_revision bigint;
  v_added_changed bigint:=0; v_added_priced bigint:=0;
  v_d_processed integer:=0; v_d_unchanged integer:=0; v_d_stale integer:=0; v_d_failed integer:=0; v_d_unsupported integer:=0;
BEGIN
  -- Expiry accounting runs after work_claim locked the expired row under its original lease token; external
  -- calls must still authenticate a current lease through the header-aware check.
  IF p_reclaimed_token IS NULL THEN
    IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM private.work_items candidate WHERE candidate.id=p_work_id
    AND candidate.status='running' AND candidate.lease_token=p_reclaimed_token) THEN
    RETURN;
  END IF;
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
  -- Match start_pick_source_run's run-before-progress lock order so a standalone outcome cannot deadlock a publication.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=covered_path AND run.revision=covered_revision
    AND run.generation=covered_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO stored FROM private.pick_refresh_league_progress
    WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
      AND league_id=item.league_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Legacy direct outcome calls have no committed-save note; record their changed totals once here.
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,changed,priced)
      VALUES(covered_path,covered_revision,covered_generation,item.league_id,true,
        CASE WHEN v_success THEN GREATEST(COALESCE(p_updated,0),0) ELSE 0 END,
        CASE WHEN v_success THEN GREATEST(COALESCE(p_priced,0),0) ELSE 0 END);
    v_old_changed:=CASE WHEN v_success THEN GREATEST(COALESCE(p_updated,0),0) ELSE 0 END;
    v_old_state:=NULL; v_added_changed:=v_old_changed;
    v_added_priced:=CASE WHEN v_success THEN GREATEST(COALESCE(p_priced,0),0) ELSE 0 END;
  ELSE
    v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
    IF v_success AND NOT stored.saved AND (COALESCE(p_updated,0)>0 OR COALESCE(p_priced,0)>0) THEN
      v_added_changed:=GREATEST(COALESCE(p_updated,0),0); v_added_priced:=GREATEST(COALESCE(p_priced,0),0);
      UPDATE private.pick_refresh_league_progress SET changed=changed+v_added_changed,
        priced=priced+v_added_priced,updated_at=now()
        WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
          AND league_id=item.league_id;
      v_old_changed:=stored.changed+v_added_changed;
    END IF;
  END IF;
  IF v_added_changed>0 OR v_added_priced>0 THEN
    UPDATE private.pick_refresh_runs SET picks_changed=picks_changed+v_added_changed,
      priced=priced+v_added_priced
      WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation;
  END IF;
  IF p_unsupported IS NOT NULL THEN
    -- Deterministic unsupported inputs stay bound to the revision the worker actually rejected so a correction
    -- committed before reporting is not stamped with the corrected revision.
    SELECT COALESCE(p_unsupported_revision,rev.revision,0) INTO v_revision
      FROM (SELECT 1) marker LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=item.league_id;
    UPDATE private.pick_refresh_league_progress SET decision='unresolved',unsupported=true,
      eligibility=v_revision::text,eligibility_revision=v_revision,verified_at=now(),updated_at=now()
      WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
        AND league_id=item.league_id;
  END IF;
  IF terminal THEN
    v_new_state:=CASE WHEN v_success THEN 'processed' WHEN p_error IS NOT NULL THEN 'failed'
      WHEN p_stale IS NOT NULL THEN 'stale' WHEN p_unsupported IS NOT NULL THEN 'unsupported' END;
    IF v_new_state IS NOT NULL AND v_old_state IS DISTINCT FROM v_new_state THEN
      UPDATE private.pick_refresh_league_progress SET terminal_state=v_new_state,updated_at=now()
        WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
          AND league_id=item.league_id;
      v_transition:=true;
      -- Move one league's terminal state instead of counting each later state again; unchanged tracks the
      -- final processed state with zero committed changes.
      v_d_processed:=CASE WHEN v_new_state='processed' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='processed' THEN 1 ELSE 0 END;
      v_d_unchanged:=CASE WHEN v_new_state='processed' AND v_old_changed=0 THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='processed' AND v_old_changed=0 THEN 1 ELSE 0 END;
      v_d_stale:=CASE WHEN v_new_state='stale' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='stale' THEN 1 ELSE 0 END;
      v_d_failed:=CASE WHEN v_new_state='failed' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='failed' THEN 1 ELSE 0 END;
      v_d_unsupported:=CASE WHEN v_new_state='unsupported' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='unsupported' THEN 1 ELSE 0 END;
    END IF;
  END IF;
  UPDATE private.pick_refresh_runs run SET
    stages=run.stages+1,
    processed=run.processed+CASE WHEN terminal AND v_transition THEN v_d_processed ELSE 0 END,
    unchanged=run.unchanged+CASE WHEN terminal AND v_transition THEN v_d_unchanged ELSE 0 END,
    stale=run.stale+CASE WHEN terminal AND v_transition THEN v_d_stale ELSE 0 END,
    failed=run.failed+CASE WHEN terminal AND v_transition THEN v_d_failed ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN terminal AND v_transition THEN v_d_unsupported ELSE 0 END,
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=CASE WHEN COALESCE(p_updated,0)>0 OR COALESCE(p_priced,0)>0
      OR NOT COALESCE(p_continued,false) THEN now() ELSE run.last_progress_at END,
    updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision AND run.generation=covered_generation;
END;
$$;
