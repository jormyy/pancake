-- Complete a source only after its indexed scan, every league unit and its coverage evidence finish. The durable run
-- row makes the release once-only. Old workers still call this with no work id and keep their released full barrier.
CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text,p_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_legacy boolean:=p_work_id IS NULL; v_generation text;
BEGIN
  -- Lock publication state before checking the work lease or source run rows.
  PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  IF p_work_id IS NOT NULL AND (NOT private.pick_work_lease_current(p_work_id)
    OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.kind='pick-predictions'))
    THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version) THEN
    RETURN false;
  END IF;
  IF v_legacy THEN
    v_generation:=private.start_pick_source_run(p_source_version);
    IF v_generation IS NULL OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=p_source_version
        AND run.generation=v_generation AND run.scan_started)
      OR EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress WHERE progress.path='source'
        AND progress.revision=p_source_version AND progress.generation=v_generation) THEN
      -- A started modern scan or modern progress owns terminal eligibility and recovery for this run. An old caller
      -- without a work id must go through the modern gap checks rather than certifying scan completion and releasing
      -- directly, even when the admitted leagues were deleted before any progress row survived.
      v_legacy:=false;
    ELSE
      UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=p_source_version
        AND generation=v_generation;
      IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
        AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
        AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
        AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
          OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
            AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
        RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
      END IF;
      RETURN private.release_pick_prediction_refresh(p_source_version,true,p_work_id);
    END IF;
  END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND OR v_run.generation IS DISTINCT FROM private.pick_source_generation() THEN
    RETURN false;
  END IF;
  RETURN private.release_pick_prediction_refresh(p_source_version,false,p_work_id);
END;
$$;
