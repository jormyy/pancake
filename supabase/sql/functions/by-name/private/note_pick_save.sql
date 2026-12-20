-- Record a committed save's league-stage accounting before any later error can roll the caller's counters back.
CREATE OR REPLACE FUNCTION private.note_pick_save(
  p_work_id bigint,p_league_id uuid,p_input_revision bigint,p_changed integer,p_priced integer,p_validated integer DEFAULT 0
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_path text; v_revision text; v_generation text; v_reset boolean; v_has_current boolean;
  stored private.pick_refresh_league_work%ROWTYPE; v_old_changed bigint:=0; v_old_state text; v_changed_count bigint:=GREATEST(COALESCE(p_changed,0),0);
  v_priced_count bigint:=GREATEST(COALESCE(p_priced,0),0); v_validated_count bigint:=GREATEST(COALESCE(p_validated,0),0); v_was_saved boolean:=false;
BEGIN
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND league_id=p_league_id;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') THEN RETURN; END IF;
  v_was_saved:=item.pick_saved;
  v_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  v_revision:=CASE WHEN v_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  v_generation:=CASE WHEN v_path='source' THEN COALESCE(item.payload->>'generation','') ELSE '' END;
  IF v_revision IS NULL THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=v_path AND run.revision=v_revision
    AND (v_path<>'source' OR run.generation=v_generation)) THEN RETURN; END IF;
  UPDATE private.work_items SET pick_saved=true WHERE id=p_work_id;
  v_reset:=NOT v_was_saved AND (COALESCE(item.payload->>'historyStage','')<>'history'
    OR COALESCE(item.payload->>'historyAfter','') IN ('','00000000-0000-0000-0000-000000000000'));
  SELECT * INTO stored FROM private.pick_refresh_league_work
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation FOR UPDATE;
  v_has_current:=FOUND AND stored.priced_revision_min IS NOT NULL;
  -- A first history page may not replace the current stage's pricing basis with history evidence.
  v_reset:=v_reset AND (COALESCE(item.payload->>'historyStage','')<>'history' OR NOT v_has_current);
  IF FOUND THEN
    v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
    UPDATE private.pick_refresh_league_work SET changed=stored.changed+v_changed_count,
      priced=stored.priced+v_priced_count,
      validated=CASE WHEN v_reset THEN v_validated_count ELSE stored.validated+v_validated_count END,
      priced_revision_min=CASE WHEN p_input_revision IS NULL THEN stored.priced_revision_min
        WHEN v_reset THEN p_input_revision ELSE LEAST(COALESCE(stored.priced_revision_min,p_input_revision),p_input_revision) END,
      priced_revision_max=CASE WHEN p_input_revision IS NULL THEN stored.priced_revision_max
        WHEN v_reset THEN p_input_revision ELSE GREATEST(COALESCE(stored.priced_revision_max,p_input_revision),p_input_revision) END
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation;
  ELSE
    INSERT INTO private.pick_refresh_league_work(path,revision,league_id,generation,changed,priced,validated,terminal_state,
      priced_revision_min,priced_revision_max,updated_at)
    VALUES(v_path,v_revision,p_league_id,v_generation,v_changed_count,v_priced_count,v_validated_count,NULL,
      p_input_revision,p_input_revision,now());
  END IF;
  UPDATE private.pick_refresh_runs SET
    picks_changed=picks_changed+v_changed_count,priced=priced+v_priced_count,
    unchanged=unchanged-CASE WHEN v_old_state='processed' AND v_old_changed=0 AND v_changed_count>0 THEN 1 ELSE 0 END,
    updated_at=now()
  WHERE path=v_path AND revision=v_revision AND (v_path<>'source' OR generation=v_generation);
END;
$$;
