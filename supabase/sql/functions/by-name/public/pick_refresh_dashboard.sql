-- Bounded operational totals and explicit coverage state; individual simulation draws are never stored.
CREATE OR REPLACE FUNCTION public.pick_refresh_dashboard(p_open_only boolean DEFAULT false)
RETURNS TABLE(path text,revision text,generation text,queued bigint,processed bigint,unchanged bigint,stale bigint,overdue bigint,failed bigint,
  unsupported bigint,picks_changed bigint,priced bigint,stages bigint,bytes bigint,duration_ms bigint,cpu_ms bigint,cpu_unavailable bigint,retries bigint,queue_age_seconds double precision,
  scan_complete boolean,completed_at timestamptz,rearmed_at timestamptz,alert text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Future deferrals stay visible in queue age, but only ready past-due work is overdue.
  SELECT run.path,run.revision,run.generation,run.queued,run.processed,run.unchanged,run.stale,
    (SELECT count(*) FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
      AND item.status IN ('pending','failed') AND item.due_at<=now()
      AND (run.path='daily' AND item.payload->>'day'=run.revision
        OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
          AND COALESCE(item.payload->>'generation','')=run.generation)),
    -- cpu_ms sums only known measurements; cpu_unavailable counts units without a supported reading.
    run.failed,run.unsupported,run.picks_changed,run.priced,run.stages,run.bytes,run.duration_ms,run.cpu_ms,run.cpu_unavailable,run.retries,
    COALESCE((SELECT max(extract(epoch FROM now()-item.created_at)) FROM private.work_items item
      WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND item.league_id IS NOT NULL AND item.status IN ('pending','failed')
        AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
          AND COALESCE(item.payload->>'generation','')=run.generation)),0),
    run.scan_complete,run.completed_at,run.rearmed_at,
    CASE
      WHEN run.path='source' AND (run.alert_state='superseded'
        OR run.revision IS DISTINCT FROM (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        OR run.generation IS DISTINCT FROM private.pick_source_generation()) THEN NULL
      WHEN run.alert_state IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted') THEN run.alert_state
      WHEN run.completed_at IS NOT NULL THEN NULL
      WHEN EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.defer_exhausted) THEN 'deferral-exhausted'
      WHEN EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.band_basis='reset')
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.status IN ('pending','running') AND item.league_id IS NOT NULL
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation)) THEN 'unpriced-coverage'
      WHEN run.unsupported>0 OR EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path='source' AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.decision='unresolved' AND progress.unsupported) THEN 'unsupported-coverage'
      WHEN run.completed_at IS NULL AND run.created_at<now()-interval '20 hours' THEN 'missed-coverage'
      WHEN run.completed_at IS NULL AND run.last_progress_at<now()-interval '30 minutes' AND NOT EXISTS(
        SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.status='running' AND item.lease_until>now()
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation))
        THEN 'stalled-coverage'
      WHEN run.completed_at IS NULL AND (SELECT count(*) FROM private.work_items item
        WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.league_id IS NOT NULL AND item.status IN ('pending','running','failed')
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation))>=32 THEN 'approaching-limit'
    END
  FROM private.pick_refresh_runs run
  -- The minute alert pass reads only runs it can still act on: open ones, and an exhaustion not yet recorded.
  WHERE NOT p_open_only OR run.completed_at IS NULL OR (run.alert_notified_at IS NULL
    AND run.alert_state IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted'))
  ORDER BY run.completed_at IS NOT NULL,run.created_at DESC LIMIT 100;
$$;
