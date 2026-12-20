CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE progress_count bigint:=0; run_count bigint; v_run record; v_deleted bigint; scan_progress_count bigint:=0; scan_pages_count bigint:=0;
BEGIN
  -- Superseded generation progress is drained first in bounded batches, locking its parent run row before rows;
  -- remaining progress of runs completed more than 90 days ago is drained next under the same locked parent.
  -- A parent is deleted only after no progress of any generation remains, so cascades never exceed the count.
  FOR v_run IN SELECT run.path,run.revision FROM private.pick_refresh_runs run
    WHERE EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
      WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation<>run.generation)
    ORDER BY run.completed_at NULLS FIRST,run.path,run.revision
    LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  LOOP
    EXIT WHEN progress_count>=20000;
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path=v_run.path AND candidate.revision=v_run.revision
          AND candidate.generation<>(SELECT run.generation FROM private.pick_refresh_runs run
            WHERE run.path=v_run.path AND run.revision=v_run.revision)
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 20000-progress_count);
    GET DIAGNOSTICS v_deleted=ROW_COUNT;
    progress_count:=progress_count+v_deleted;
  END LOOP;
  FOR v_run IN SELECT run.path,run.revision FROM private.pick_refresh_runs run
    WHERE run.completed_at IS NOT NULL AND run.completed_at<p_now-interval '90 days'
      AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
        AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
          OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
            AND item.payload->>'sourceVersion'=run.revision)))
    ORDER BY run.completed_at,run.path,run.revision
    LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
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
          WHERE progress.path=run.path AND progress.revision=run.revision)
      LIMIT 1000
  )
  DELETE FROM private.pick_refresh_runs run WHERE run.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS run_count=ROW_COUNT;
  -- Idle cleanup removes only abandoned scan prefixes; season-lifetime consumption rows are excluded here and
  -- leave through the league_seasons cascade.
  DELETE FROM private.trade_revaluation_scan_progress progress
    WHERE progress.ctid IN (SELECT candidate.ctid FROM private.trade_revaluation_scan_progress candidate
      WHERE candidate.updated_at<p_now-interval '1 day'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
          AND item.status IN ('pending','running','failed')
          AND item.payload->>'seasonId'=candidate.league_season_id::text)
      ORDER BY candidate.updated_at LIMIT 1000);
  GET DIAGNOSTICS scan_progress_count=ROW_COUNT;
  DELETE FROM private.trade_revaluation_scan_pages pages
    WHERE pages.ctid IN (SELECT candidate.ctid FROM private.trade_revaluation_scan_pages candidate
      WHERE candidate.created_at<p_now-interval '1 day'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
          AND item.status IN ('pending','running','failed')
          AND item.payload->>'seasonId'=candidate.league_season_id::text)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_scan_progress progress
          WHERE progress.league_season_id=candidate.league_season_id AND progress.updated_at>=p_now-interval '1 day')
      ORDER BY candidate.created_at LIMIT 1000);
  GET DIAGNOSTICS scan_pages_count=ROW_COUNT;
  -- Scoped scan revisions for removed or deleted leagues do not accumulate forever.
  DELETE FROM private.trade_input_revisions revisions
    WHERE revisions.scope LIKE 'scan:%'
      AND NOT EXISTS(SELECT 1 FROM public.leagues league
        WHERE 'scan:'||league.id::text=revisions.scope AND league.deleted_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM public.league_seasons season JOIN public.leagues league ON league.id=season.league_id
        WHERE 'scan:'||season.id::text=revisions.scope AND league.deleted_at IS NULL);
  -- Consumption rows are season-lifetime evidence and leave only through the league_seasons cascade.
  RETURN jsonb_build_object('private.pick_refresh_runs',run_count,
    'private.pick_refresh_league_progress',progress_count,
    'private.trade_revaluation_scan_progress',scan_progress_count,
    'private.trade_revaluation_scan_pages',scan_pages_count);
END;
$$;
