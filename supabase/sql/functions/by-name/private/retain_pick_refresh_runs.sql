CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE progress_count bigint; run_count bigint;
BEGIN
  -- Completed generations are independent of parent reuse: even a digest published again creates a fresh run row
  -- whose age resets. Each pass removes up to 2,000 progress rows and 1,000 emptied completed runs.
  WITH old_runs AS MATERIALIZED (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE COALESCE(run.completed_at,run.created_at)<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
              AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY COALESCE(run.completed_at,run.created_at),run.path,run.revision
      LIMIT 1000
  ), victims AS (
    SELECT progress.ctid AS row_id FROM private.pick_refresh_league_progress progress
      JOIN old_runs old ON old.path=progress.path AND old.revision=progress.revision
      ORDER BY progress.updated_at,progress.league_id LIMIT 2000
  )
  DELETE FROM private.pick_refresh_league_progress progress WHERE progress.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS progress_count=ROW_COUNT;
  WITH old_runs AS MATERIALIZED (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE COALESCE(run.completed_at,run.created_at)<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
              AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY COALESCE(run.completed_at,run.created_at),run.path,run.revision
      LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  ), victims AS (
    SELECT run.ctid AS row_id FROM private.pick_refresh_runs run JOIN old_runs old ON old.path=run.path AND old.revision=run.revision
      WHERE NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
          WHERE progress.path=run.path AND progress.revision=run.revision)
      LIMIT 1000
  )
  DELETE FROM private.pick_refresh_runs run WHERE run.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS run_count=ROW_COUNT;
  -- The one scheduled worker prunes its child progress rows with the runs; only the registered relation reports a
  -- count so run_retention cannot invoke it repeatedly or overwrite another relation's summary.
  RETURN jsonb_build_object('private.pick_refresh_runs',run_count);
END;
$$;
