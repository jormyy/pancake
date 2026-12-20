-- Bounded wakeup for open pick runs whose player-value inputs moved. Each wake advances a durable dirty sequence
-- on the run, then asks the shared flush to queue one coalesced coordinator when no league unit or coordinator is
-- active. A running coordinator leaves the sequence ahead so its finish schedules a successor without rearming any
-- league's three-attempt or nine-total recovery caps.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_recheck()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record;
BEGIN
  FOR v_run IN SELECT run.path,run.revision,run.generation FROM private.pick_refresh_runs run
    WHERE run.coordinator_failures<3 AND ((run.path='daily' AND (run.completed_at IS NULL
        OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=run.revision
          AND item.status IN ('pending','running','failed'))))
      OR (run.path='source' AND run.scan_complete AND run.rearmed_at IS NULL
        AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        AND run.generation=private.pick_source_generation()))
  LOOP
    UPDATE private.pick_refresh_runs run SET recheck_seq=run.recheck_seq+1
      WHERE run.path=v_run.path AND run.revision=v_run.revision;
    PERFORM private.flush_pick_refresh_recheck(v_run.path,v_run.revision,v_run.generation);
  END LOOP;
END;
$$;
