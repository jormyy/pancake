-- Bounded wakeup for open pick runs whose player-value inputs moved. Each wake advances a durable dirty sequence
-- on the run, then asks the shared flush to queue one coalesced coordinator when no league unit or coordinator is
-- active. A running coordinator leaves the sequence ahead so its finish schedules a successor without rearming any
-- league's three-attempt or nine-total recovery caps.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_recheck()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Record the durable correction only; dispatch and work finish drain bounded groups outside foreground writes.
  UPDATE private.pick_refresh_runs run SET recheck_seq=run.recheck_seq+1,
    completed_at=CASE WHEN run.path='daily' AND run.completed_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NULL AND item.payload->>'day'=run.revision
        AND item.status IN ('pending','running','failed')) THEN NULL ELSE run.completed_at END
    WHERE run.coordinator_failures<3 AND ((run.path='daily' AND (run.completed_at IS NULL
        OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=run.revision
          AND item.status IN ('pending','running','failed'))))
      OR (run.path='source' AND run.scan_complete AND run.rearmed_at IS NULL
        AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        AND run.generation=private.pick_source_generation()));
END;
$$;
