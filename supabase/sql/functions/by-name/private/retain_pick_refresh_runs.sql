CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE coverage_count bigint; work_count bigint; run_count bigint;
BEGIN
  -- Completed generations are independent of parent reuse: even a digest published again creates a fresh run row
  -- whose age resets. Each pass removes up to 2,000 evidence rows and 1,000 completed runs, enough for sustained intake.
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
    SELECT coverage.ctid AS row_id FROM private.pick_refresh_coverage coverage
      JOIN old_runs old ON old.path=coverage.path AND old.revision=coverage.revision
      ORDER BY coverage.verified_at,coverage.league_id LIMIT 2000
  )
  DELETE FROM private.pick_refresh_coverage coverage WHERE coverage.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS coverage_count=ROW_COUNT;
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
    SELECT work.ctid AS row_id FROM private.pick_refresh_league_work work
      JOIN old_runs old ON old.path=work.path AND old.revision=work.revision
      ORDER BY work.league_id LIMIT 2000
  )
  DELETE FROM private.pick_refresh_league_work work WHERE work.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS work_count=ROW_COUNT;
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
      WHERE NOT EXISTS(SELECT 1 FROM private.pick_refresh_coverage coverage
          WHERE coverage.path=run.path AND coverage.revision=run.revision)
        AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_work work
          WHERE work.path=run.path AND work.revision=run.revision)
      LIMIT 1000
  )
  DELETE FROM private.pick_refresh_runs run WHERE run.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS run_count=ROW_COUNT;
  RETURN jsonb_build_object('private.pick_refresh_runs',run_count,
    'private.pick_refresh_coverage',coverage_count,'private.pick_refresh_league_work',work_count);
END;
$$;
