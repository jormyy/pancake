-- Complete a source only after its indexed scan and every league unit finish. A durable run row makes the release once-only.
CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text,p_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_legacy boolean:=false; v_enqueued bigint;
BEGIN
  IF p_work_id IS NOT NULL AND (NOT private.pick_work_lease_current(p_work_id)
    OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.kind='pick-predictions'))
    THEN RETURN false; END IF;
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND THEN
    v_legacy:=true;
    PERFORM private.ensure_pick_refresh_run('source',p_source_version);
    UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=p_source_version;
  ELSE
    IF NOT v_run.scan_complete THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL
      AND item.payload->>'sourceVersion'=p_source_version AND item.status<>'succeeded'
      AND (p_work_id IS NULL OR item.id<>p_work_id)) THEN
      RETURN false;
    END IF;
  END IF;
  IF v_run.rearmed_at IS NOT NULL THEN RETURN true; END IF;
  IF v_legacy AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
    AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
    AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
    AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
      OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
        AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
    RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
  END IF;
  -- The old worker has no run row or unit cursor, so its released full barrier remains the compatibility path.
  -- New workers prove coverage from their committed indexed units instead of rescanning every pick here.
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  UPDATE private.pick_refresh_runs SET rearmed_at=now(),completed_at=COALESCE(completed_at,now()),updated_at=now()
    WHERE path='source' AND revision=p_source_version AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  PERFORM private.work_enqueue('pick-source-completion',p_source_version,now(),jsonb_build_object('sourceVersion',p_source_version));
  RETURN true;
END;
$$;
