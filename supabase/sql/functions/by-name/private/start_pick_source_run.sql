-- Ensure the current publication generation's source run. A new generation resets the run, retires superseded
-- work and drops coverage from the old generation so republishing an earlier digest prices it again. A digest
-- published while old work is still active retires that other source's coordinator and leaves too.
CREATE OR REPLACE FUNCTION private.start_pick_source_run(p_source_version text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_generation text:=private.pick_source_generation();
BEGIN
  INSERT INTO private.pick_refresh_runs(path,revision,generation) VALUES('source',p_source_version,v_generation)
    ON CONFLICT(path,revision) DO NOTHING;
  UPDATE private.pick_refresh_runs SET generation=v_generation,cursor=NULL,downstream_cursor=NULL,
    downstream_trade_cursor=NULL,scan_complete=false,continuation_seq=0,coverage_seq=0,
    queued=0,processed=0,unchanged=0,stale=0,failed=0,unsupported=0,
    picks_changed=0,priced=0,stages=0,bytes=0,duration_ms=0,cpu_ms=NULL,cpu_unavailable=0,retries=0,
    last_progress_at=now(),created_at=now(),updated_at=now(),completed_at=NULL,rearmed_at=NULL,
    alert_state=NULL,alerted_at=NULL
    WHERE path='source' AND revision=p_source_version AND generation IS DISTINCT FROM v_generation;
  IF FOUND THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
      lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication generation'
    WHERE status IN ('pending','running','failed')
      AND ((kind IN ('pick-predictions','pick-source-completion')
          AND COALESCE(payload->>'sourceVersion','')=p_source_version
          AND COALESCE(payload->>'generation','')<>''
          AND payload->>'generation' IS DISTINCT FROM v_generation)
        OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
          AND COALESCE(payload->>'sourceVersion','')=p_source_version
          AND COALESCE(payload->>'generation','')<>''
          AND payload->>'generation' IS DISTINCT FROM v_generation));
    DELETE FROM private.pick_refresh_coverage WHERE path='source' AND revision=p_source_version
      AND generation IS DISTINCT FROM v_generation;
  END IF;
  -- A later publication digest supersedes work queued for an older digest as well as its run.
  UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication version'
  WHERE status IN ('pending','running','failed')
    AND ((kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
        AND payload->>'sourceVersion' IS NOT NULL AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version)
      OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
        AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version));
  UPDATE private.pick_refresh_runs SET completed_at=COALESCE(completed_at,now()),
    rearmed_at=COALESCE(rearmed_at,now()),scan_complete=true,alert_state='superseded',updated_at=now()
    WHERE path='source' AND revision IS DISTINCT FROM p_source_version AND completed_at IS NULL;
  RETURN v_generation;
END;
$$;
