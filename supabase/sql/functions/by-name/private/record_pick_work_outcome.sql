CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') OR item.league_id IS NULL THEN RETURN; END IF;
  covered_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  covered_revision:=CASE WHEN covered_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  IF covered_revision IS NULL THEN RETURN; END IF;
  PERFORM private.ensure_pick_refresh_run(covered_path,covered_revision);
  UPDATE private.pick_refresh_runs run SET
    processed=run.processed+1,
    unchanged=run.unchanged+CASE WHEN COALESCE(p_updated,0)=0 AND p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL THEN 1 ELSE 0 END,
    stale=run.stale+CASE WHEN p_stale IS NOT NULL THEN 1 ELSE 0 END,
    failed=run.failed+CASE WHEN p_error IS NOT NULL THEN 1 ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN p_unsupported IS NOT NULL THEN 1 ELSE 0 END,
    picks_changed=run.picks_changed+GREATEST(COALESCE(p_updated,0),0),
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    -- Null and nonpositive CPU are unavailable, not zero-work evidence, including legacy direct calls.
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=now(),updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision;

END;
$$;
