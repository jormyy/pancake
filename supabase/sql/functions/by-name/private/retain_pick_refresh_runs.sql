CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE progress_count bigint:=0; run_count bigint; v_run record; v_deleted bigint;
BEGIN
  -- Only completed generations older than 90 days are pruned. Incomplete runs and runs with live work stay for
  -- monitoring and repair; each pass removes up to 20,000 progress rows (superseded generations first) and 1,000 emptied completed runs.
  DELETE FROM private.pick_refresh_league_progress progress
    WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
      JOIN private.pick_refresh_runs run ON run.path=candidate.path AND run.revision=candidate.revision
      WHERE candidate.path='source' AND candidate.generation<>run.generation
      ORDER BY candidate.updated_at,candidate.league_id LIMIT 20000);
  GET DIAGNOSTICS progress_count=ROW_COUNT;
  FOR v_run IN SELECT run.path,run.revision FROM private.pick_refresh_runs run
    WHERE run.completed_at IS NOT NULL AND run.completed_at<p_now-interval '90 days'
      AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
        AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
          OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
            AND item.payload->>'sourceVersion'=run.revision)))
    ORDER BY run.completed_at,run.path,run.revision
    LIMIT 1000
  LOOP
    EXIT WHEN progress_count>=20000;
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path=v_run.path AND candidate.revision=v_run.revision
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 20000-progress_count);
    GET DIAGNOSTICS v_deleted=ROW_COUNT;
    progress_count:=progress_count+v_deleted;
  END LOOP;
  WITH old_runs AS MATERIALIZED (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE run.completed_at IS NOT NULL AND run.completed_at<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
              AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY run.completed_at,run.path,run.revision
      LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  ), victims AS (
    SELECT run.ctid AS row_id FROM old_runs old
      JOIN private.pick_refresh_runs run ON run.path=old.path AND run.revision=old.revision
      WHERE NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
          WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation=run.generation)
      LIMIT 1000
  )
  DELETE FROM private.pick_refresh_runs run WHERE run.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS run_count=ROW_COUNT;
  RETURN jsonb_build_object('private.pick_refresh_runs',run_count,
    'private.pick_refresh_league_progress',progress_count);
END;
$$;
