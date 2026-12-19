CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE count bigint;
BEGIN
  WITH victims AS (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE COALESCE(run.completed_at,run.created_at)<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion') AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY COALESCE(run.completed_at,run.created_at),run.path,run.revision
      LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  ) DELETE FROM private.pick_refresh_runs run USING victims WHERE run.path=victims.path AND run.revision=victims.revision;
  GET DIAGNOSTICS count=ROW_COUNT;
  RETURN jsonb_build_object('private.pick_refresh_runs',count);
END;
$$;
