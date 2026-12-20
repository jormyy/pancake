-- Schedule one scan coordinator for a run's pending recheck once no league work or coordinator is active for it.
-- The run row serializes this with wakeups: a change that commits while a coordinator is running leaves the dirty
-- sequence ahead of the scheduled one so the coordinator's finish queues a successor. Recovery attempts and totals
-- on league progress are never touched here, so the three-attempt and nine-total caps stay in force.
CREATE OR REPLACE FUNCTION private.flush_pick_refresh_recheck(p_path text,p_revision text,p_generation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_active boolean; v_pending boolean; v_work bigint;
BEGIN
  SELECT * INTO v_run FROM private.pick_refresh_runs run
    WHERE run.path=p_path AND run.revision=p_revision
      AND (p_path='daily' OR run.generation=COALESCE(p_generation,''))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_path='daily' THEN
    IF v_run.completed_at IS NOT NULL THEN
      -- A change that lands after the closing reconciliation RPC while its coordinator is still running reopens
      -- the day; otherwise a completed day is never reopened by this helper.
      IF v_run.recheck_seq<=v_run.recheck_scheduled_seq
        OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=v_run.revision
          AND item.status IN ('pending','running','failed')) THEN
        RETURN false;
      END IF;
      UPDATE private.pick_refresh_runs SET completed_at=NULL,updated_at=now()
        WHERE path='daily' AND revision=v_run.revision;
      v_run.completed_at:=NULL;
    END IF;
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.payload->>'day'=v_run.revision AND item.status IN ('pending','running','failed')),
      EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NULL AND item.payload->>'day'=v_run.revision
        AND item.status IN ('pending','failed'))
      INTO v_active,v_pending;
  ELSE
    IF v_run.rearmed_at IS NOT NULL
      OR v_run.generation IS DISTINCT FROM private.pick_source_generation()
      OR v_run.revision IS DISTINCT FROM (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id) THEN
      RETURN false;
    END IF;
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
        AND item.payload->>'sourceVersion'=v_run.revision
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','running','failed')),
      EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
        AND item.league_id IS NULL AND item.payload->>'sourceVersion'=v_run.revision
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','failed'))
      INTO v_active,v_pending;
  END IF;
  IF v_run.recheck_seq<=v_run.recheck_scheduled_seq AND NOT v_run.coordinator_retry_pending THEN RETURN false; END IF;
  IF v_active THEN
    -- A pending or retrying coordinator already covers every committed change; a running one may have passed its
    -- read, so leave the dirty sequence for its finish to pick up and schedule a successor.
    IF v_pending THEN
      UPDATE private.pick_refresh_runs SET recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),
        coordinator_retry_pending=false WHERE path=v_run.path AND revision=v_run.revision;
    END IF;
    RETURN false;
  END IF;
  IF p_path='daily' THEN
    v_work:=private.pick_work_enqueue('pick-slot-projections',
      v_run.revision||':recheck:'||txid_current()::text||':'||v_run.recheck_seq::text,
      CASE WHEN v_run.coordinator_failures>0 THEN now()+make_interval(secs=>60*power(2,least(v_run.coordinator_failures,4))::int) ELSE now() END,
      jsonb_build_object('day',v_run.revision,'coordinator',true,'recheckSeq',v_run.recheck_seq),NULL);
  ELSE
    v_work:=private.pick_work_enqueue('pick-predictions',
      'source:'||v_run.revision||':'||v_run.generation||':recheck:'||txid_current()::text||':'||v_run.recheck_seq::text,
      CASE WHEN v_run.coordinator_failures>0 THEN now()+make_interval(secs=>60*power(2,least(v_run.coordinator_failures,4))::int) ELSE now() END,
      jsonb_build_object('sourceVersion',v_run.revision,'generation',v_run.generation,'coordinator',true,
        'recheckSeq',v_run.recheck_seq),NULL);
  END IF;
  IF v_work IS NOT NULL THEN
    UPDATE private.pick_refresh_runs SET recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),
      coordinator_retry_pending=false WHERE path=v_run.path AND revision=v_run.revision;
    RETURN true;
  END IF;
  RETURN false;
END;
$$;
