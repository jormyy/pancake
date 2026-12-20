-- Ensure the current publication generation's source run. Serialize publication checks with the source state lock;
-- a stale caller cannot retire a newer generation. Queued superseded work is retired in source-then-work lock
-- order while active shared leases drain.
CREATE OR REPLACE FUNCTION private.start_pick_source_run(p_source_version text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_generation text; v_generation_changed boolean:=false; v_inserted boolean:=false;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version) THEN
    RETURN NULL;
  END IF;
  v_generation:=private.pick_source_generation();
  INSERT INTO private.pick_refresh_runs(path,revision,generation) VALUES('source',p_source_version,v_generation)
    ON CONFLICT(path,revision) DO NOTHING;
  v_inserted:=FOUND;
  UPDATE private.pick_refresh_runs SET generation=v_generation,cursor=NULL,scan_after=NULL,scan_started=false,
    scan_wrapped=false,downstream_cursor=NULL,scan_complete=false,coordinator_failures=0,coordinator_retry_pending=false,continuation_seq=0,coverage_seq=0,
    queued=0,processed=0,unchanged=0,stale=0,failed=0,unsupported=0,
    picks_changed=0,priced=0,stages=0,bytes=0,duration_ms=0,cpu_ms=NULL,cpu_unavailable=0,retries=0,
    last_progress_at=now(),created_at=now(),updated_at=now(),completed_at=NULL,rearmed_at=NULL,
    alert_state=NULL,alerted_at=NULL,alert_notified_at=NULL,recheck_seq=0,recheck_scheduled_seq=0,
    reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,reconcile_seq=-1,reconcile_start_seq=0,
    entrant_after=NULL,entrants_complete=false
    WHERE path='source' AND revision=p_source_version AND generation IS DISTINCT FROM v_generation;
  v_generation_changed:=v_inserted OR FOUND;
  IF v_generation_changed THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
      lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication generation'
    WHERE status IN ('pending','failed')
      AND ((kind IN ('pick-predictions','pick-source-completion')
          AND COALESCE(payload->>'sourceVersion','')=p_source_version
          AND COALESCE(payload->>'generation','')<>''
          AND payload->>'generation' IS DISTINCT FROM v_generation)
        OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
          AND ((COALESCE(payload->>'sourceVersion','')=p_source_version
              AND COALESCE(payload->>'generation','')<>''
              AND payload->>'generation' IS DISTINCT FROM v_generation)
            OR (NULLIF(payload->>'legacySourceVersion','') IS NOT NULL
              AND (payload->>'legacySourceVersion'<>p_source_version
                OR COALESCE(payload->>'generation','') IS DISTINCT FROM v_generation))
            OR (NULLIF(payload->>'sourceVersion','') IS NULL
              AND NULLIF(payload->>'legacySourceVersion','') IS NULL))));
    -- Fence the prior generation immediately while keeping publication cost bounded; retention drains any remaining
    -- superseded-generation progress in indexed batches.
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path='source' AND candidate.revision=p_source_version
          AND candidate.generation IS DISTINCT FROM v_generation
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 1000);
  END IF;
  UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication version'
  WHERE status IN ('pending','failed')
    AND ((kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
        AND payload->>'sourceVersion' IS NOT NULL AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version)
      OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
        AND payload->>'sourceVersion' IS NOT NULL AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version));
  UPDATE private.pick_refresh_runs SET completed_at=COALESCE(completed_at,now()),
    rearmed_at=COALESCE(rearmed_at,now()),scan_complete=true,alert_state='superseded',updated_at=now()
    WHERE path='source' AND revision IS DISTINCT FROM p_source_version AND completed_at IS NULL;
  -- A genuine publication generation change can change the source a daily pass must commit; fence open daily
  -- passes once for that change without erasing clean progress on repeated admissions of the same generation.
  IF v_generation_changed THEN
    UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,reconcile_after=NULL,reconcile_dirty=false,
      reconcile_repair=false,reconcile_seq=-1,reconcile_start_seq=recheck_seq+1,updated_at=now()
      WHERE path='daily' AND completed_at IS NULL;
  END IF;
  RETURN v_generation;
END;
$$;
