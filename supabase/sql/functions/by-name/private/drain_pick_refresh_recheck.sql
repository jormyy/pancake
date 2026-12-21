-- Drain a bounded indexed group of durable pick recheck corrections. Each flushed run queues at most one coalesced
-- coordinator through shared admission, so foreground writes only record corrections and dispatch/work finish
-- continue the rest on later turns without holding run locks beyond the group.
CREATE OR REPLACE FUNCTION private.drain_pick_refresh_recheck(p_limit integer DEFAULT 8)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record; v_count integer:=0;
BEGIN
  FOR v_run IN SELECT run.path,run.revision,run.generation FROM private.pick_refresh_runs run
    WHERE (run.recheck_seq>run.recheck_scheduled_seq OR run.coordinator_retry_pending)
      AND ((run.path='daily' AND (run.completed_at IS NULL
          OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
            AND item.league_id IS NULL AND item.payload->>'day'=run.revision
            AND item.status IN ('pending','running','failed'))))
        OR (run.path='source' AND run.completed_at IS NULL AND run.rearmed_at IS NULL
          AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
          AND run.generation=private.pick_source_generation()))
    ORDER BY run.path,run.revision,run.generation
    LIMIT LEAST(GREATEST(COALESCE(p_limit,8),1),32)
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM private.flush_pick_refresh_recheck(v_run.path,v_run.revision,v_run.generation);
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$$;
