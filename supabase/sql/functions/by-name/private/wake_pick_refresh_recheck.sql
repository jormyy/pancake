-- Bounded wakeup for open pick runs whose player-value inputs moved while no league unit is active. One coalesced
-- coordinator per drained run asks the shared completion rule to notice a new band floor without widening recovery limits.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_recheck()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record; v_source text; v_generation text;
BEGIN
  SELECT state.content_sha256,to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')
    INTO v_source,v_generation FROM private.trade_value_sync_state state WHERE state.id;
  IF v_source IS NOT NULL THEN
    FOR v_run IN SELECT run.revision,run.generation FROM private.pick_refresh_runs run
      WHERE run.path='source' AND run.revision=v_source AND run.generation=v_generation
        AND run.scan_complete AND run.rearmed_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
          AND item.league_id IS NOT NULL AND item.payload->>'sourceVersion'=run.revision
          AND COALESCE(item.payload->>'generation','')=run.generation
          AND item.status IN ('pending','running','failed'))
      LOOP
      PERFORM private.work_enqueue('pick-predictions',
        'source:'||v_run.revision||':'||v_run.generation||':recheck:'||txid_current()::text,now(),
        jsonb_build_object('sourceVersion',v_run.revision,'generation',v_run.generation,'coordinator',true),NULL);
    END LOOP;
  END IF;
  FOR v_run IN SELECT run.revision FROM private.pick_refresh_runs run
    WHERE run.path='daily' AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NOT NULL AND item.payload->>'day'=run.revision
        AND item.status IN ('pending','running','failed'))
    LOOP
    PERFORM private.work_enqueue('pick-slot-projections',
      v_run.revision||':recheck:'||txid_current()::text,now(),
      jsonb_build_object('day',v_run.revision,'coordinator',true),NULL);
  END LOOP;
END;
$$;
