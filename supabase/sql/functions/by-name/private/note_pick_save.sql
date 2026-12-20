-- Record a committed save's league-stage accounting before any later error can roll the caller's counters back.
CREATE OR REPLACE FUNCTION private.note_pick_save(
  p_work_id bigint,p_league_id uuid,p_input_revision bigint,p_changed integer,p_priced integer,p_validated integer DEFAULT 0,
  p_validated_ids uuid[] DEFAULT NULL,
  p_band_basis text DEFAULT NULL,p_save_kind text DEFAULT NULL,
  p_stage text DEFAULT NULL,p_cursor uuid DEFAULT NULL,p_validated_override integer DEFAULT NULL,
  p_source_version text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_path text; v_revision text; v_generation text; v_reset boolean; v_has_current boolean;
  v_found boolean; stored private.pick_refresh_league_progress%ROWTYPE;
  v_old_changed bigint:=0; v_old_state text; v_changed_count bigint:=GREATEST(COALESCE(p_changed,0),0);
  v_priced_count bigint:=GREATEST(COALESCE(p_priced,0),0); v_validated_count bigint:=GREATEST(COALESCE(p_validated,0),0);
  v_was_saved boolean:=false; v_stage text; v_stage_cursor uuid; v_ids uuid[]; v_band_changed boolean:=false; v_history_save boolean:=p_save_kind='history'; v_reset_basis boolean:=false; v_advanced boolean:=false;
  v_source text; v_source_changed boolean:=false;
BEGIN
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND league_id=p_league_id;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') THEN RETURN; END IF;
  v_was_saved:=item.pick_saved;
  v_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  v_revision:=CASE WHEN v_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  v_generation:=CASE WHEN v_path='source' THEN COALESCE(item.payload->>'generation','') ELSE '' END;
  v_source:=CASE WHEN v_path='source' THEN COALESCE(p_source_version,v_revision) ELSE p_source_version END;
  IF v_revision IS NULL THEN RETURN; END IF;
  -- Run before progress, matching outcome accounting and publication start order.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=v_path AND run.revision=v_revision
    AND (v_path<>'source' OR run.generation=v_generation) FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO stored FROM private.pick_refresh_league_progress
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation FOR UPDATE;
  v_found:=FOUND;
  v_source_changed:=v_found AND v_path='daily' AND stored.source_version IS DISTINCT FROM v_source;
  v_has_current:=v_found AND stored.priced_revision_min IS NOT NULL;
  v_stage:=CASE WHEN v_found AND stored.stage IS NOT NULL THEN stored.stage ELSE COALESCE(item.payload->>'historyStage','') END;
  v_stage_cursor:=CASE WHEN v_found AND stored.stage IS NOT NULL THEN stored.stage_cursor
    ELSE NULLIF(item.payload->>'historyAfter','')::uuid END;
  v_reset:=NOT v_was_saved AND (v_stage<>'history' OR v_stage_cursor IS NULL
    OR v_stage_cursor='00000000-0000-0000-0000-000000000000'::uuid);
  -- A first history page may not replace the current stage's pricing basis with history evidence.
  v_reset:=v_reset AND (v_stage<>'history' OR NOT v_has_current);
  IF v_source_changed THEN v_reset:=true; END IF;
  IF v_found THEN
    v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
    v_band_changed:=COALESCE(stored.band_basis='reset',false) OR (stored.band_basis IS NOT NULL AND p_band_basis IS NOT NULL
      AND stored.band_basis IS DISTINCT FROM p_band_basis);
    v_reset_basis:=COALESCE(v_band_changed,false) AND (v_history_save OR (v_path='daily' AND stored.band_basis IS DISTINCT FROM 'reset'));
    IF COALESCE(v_band_changed,false) THEN
      -- A change in effective bands (for example the replacement-player floor) restarts pricing evidence.
      -- History pages cannot clear the reset: only a fresh current save establishes the new basis.
      v_reset:=true;
    END IF;
    -- Clear no-progress deferral only when this save advances the verified position or completes a stage.
    v_advanced:=v_reset_basis OR COALESCE(v_band_changed,false) OR v_source_changed
      OR (p_stage='history' AND stored.stage IS DISTINCT FROM 'history')
      OR (p_stage='history' AND p_cursor IS NOT NULL AND (stored.stage_cursor IS NULL OR p_cursor>stored.stage_cursor))
      OR (p_stage='current' AND (stored.stage IS DISTINCT FROM 'current' OR stored.terminal_state IS NOT NULL
        OR p_input_revision > COALESCE(stored.priced_revision_max,0)));
    IF v_advanced THEN UPDATE private.work_items SET pick_saved=true WHERE id=p_work_id; END IF;
    -- Each proven pick id is credited once per progress row, so replaying a page cannot fill another pick's gap.
    v_ids:=CASE WHEN p_validated_ids IS NULL THEN stored.validated_ids
      WHEN v_reset THEN ARRAY(SELECT DISTINCT unnest(p_validated_ids))
      ELSE ARRAY(SELECT DISTINCT unnest(stored.validated_ids||p_validated_ids)) END;
    UPDATE private.pick_refresh_league_progress SET saved=true,
      decision=CASE WHEN v_reset THEN NULL ELSE decision END,
      stage=CASE WHEN v_reset_basis OR COALESCE(v_band_changed,false) THEN 'current'
        WHEN p_stage IS NOT NULL THEN p_stage WHEN v_reset THEN 'current' ELSE stage END,
      stage_cursor=CASE WHEN v_reset_basis OR COALESCE(v_band_changed,false) THEN NULL
        WHEN p_stage='history' THEN
          CASE WHEN v_reset THEN p_cursor
            WHEN p_cursor IS NULL THEN CASE WHEN stage='history' THEN stage_cursor ELSE NULL END
            WHEN stage='history' AND stage_cursor IS NOT NULL AND p_cursor<stage_cursor THEN stage_cursor
            ELSE p_cursor END
        WHEN p_stage='current' THEN NULL
        WHEN v_reset THEN NULL ELSE stage_cursor END,
      changed=stored.changed+v_changed_count,
      priced=stored.priced+v_priced_count,
      validated=CASE WHEN v_reset_basis THEN 0
        WHEN p_validated_override IS NOT NULL THEN GREATEST(p_validated_override,0)
        WHEN p_validated_ids IS NOT NULL THEN cardinality(v_ids)
        WHEN v_reset THEN v_validated_count ELSE stored.validated+v_validated_count END,
      validated_ids=CASE WHEN v_reset_basis THEN '{}'::uuid[] ELSE v_ids END,
      source_version=v_source,
      band_basis=CASE WHEN v_reset_basis THEN 'reset'
        WHEN p_band_basis IS NOT NULL THEN p_band_basis ELSE stored.band_basis END,
      priced_revision_min=CASE WHEN v_reset_basis THEN NULL WHEN p_input_revision IS NULL THEN stored.priced_revision_min
        WHEN v_reset THEN p_input_revision ELSE LEAST(COALESCE(stored.priced_revision_min,p_input_revision),p_input_revision) END,
      priced_revision_max=CASE WHEN v_reset_basis THEN NULL WHEN p_input_revision IS NULL THEN stored.priced_revision_max
        WHEN v_reset THEN p_input_revision ELSE GREATEST(COALESCE(stored.priced_revision_max,p_input_revision),p_input_revision) END,
      defer_stage=CASE WHEN v_advanced THEN NULL ELSE defer_stage END,
      defer_cursor=CASE WHEN v_advanced THEN NULL ELSE defer_cursor END,
      defer_count=CASE WHEN v_advanced THEN 0 ELSE defer_count END,
      defer_until=CASE WHEN v_advanced THEN NULL ELSE defer_until END,
      defer_exhausted=CASE WHEN v_advanced THEN false ELSE defer_exhausted END,
      defer_basis=CASE WHEN v_advanced THEN NULL ELSE defer_basis END,
      recovery_basis=CASE WHEN v_advanced AND recovery_basis IS NOT NULL
        AND array_length(string_to_array(recovery_basis,'|'),1)>3
        THEN split_part(recovery_basis,'|',1)||'|'||split_part(recovery_basis,'|',2)||'|'||split_part(recovery_basis,'|',3)
        ELSE recovery_basis END,
      updated_at=now()
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation;
  ELSE
    UPDATE private.work_items SET pick_saved=true WHERE id=p_work_id;
    v_ids:=CASE WHEN p_validated_ids IS NULL THEN '{}'::uuid[]
      ELSE ARRAY(SELECT DISTINCT unnest(p_validated_ids)) END;
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,source_version,league_id,scanned,saved,changed,priced,validated,
      validated_ids,band_basis,terminal_state,priced_revision_min,priced_revision_max,stage,stage_cursor,updated_at)
    VALUES(v_path,v_revision,v_generation,v_source,p_league_id,true,true,v_changed_count,v_priced_count,
      CASE WHEN p_validated_override IS NOT NULL THEN GREATEST(p_validated_override,0)
        WHEN p_validated_ids IS NOT NULL THEN cardinality(v_ids) ELSE v_validated_count END,
      v_ids,p_band_basis,NULL,p_input_revision,p_input_revision,
      CASE WHEN p_stage IN ('current','history') THEN p_stage ELSE NULL END,
      CASE WHEN p_stage='history' THEN p_cursor ELSE NULL END,now());
  END IF;
  UPDATE private.pick_refresh_runs SET
    picks_changed=picks_changed+v_changed_count,priced=priced+v_priced_count,
    unchanged=unchanged-CASE WHEN v_old_state='processed' AND v_old_changed=0 AND v_changed_count>0 THEN 1 ELSE 0 END,
    updated_at=now()
  WHERE path=v_path AND revision=v_revision AND (v_path<>'source' OR generation=v_generation);
  IF v_reset_basis THEN
    -- A changed pricing basis makes queued history successors obsolete; the running page converges on one
    -- current-stage successor from the start instead of replaying its old cursor.
    UPDATE private.work_items retired SET
      status=CASE WHEN retired.status='succeeded' THEN retired.status ELSE 'dead' END,
      completed_at=CASE WHEN retired.status='succeeded' THEN retired.completed_at ELSE now() END,
      last_error=CASE WHEN retired.status='succeeded' THEN retired.last_error ELSE 'Superseded by pricing basis reset' END,
      payload=CASE WHEN retired.status='succeeded' THEN retired.payload||jsonb_build_object('supersededByReset',true) ELSE retired.payload END
      WHERE retired.kind=CASE WHEN v_path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND retired.league_id=p_league_id AND retired.id<>p_work_id
        AND (retired.status IN ('pending','failed') OR (retired.status='succeeded'
          AND NOT COALESCE((retired.payload->>'supersededByReset')::boolean,false)))
        AND (retired.payload->>'day'=v_revision OR (retired.payload->>'sourceVersion'=v_revision
          AND COALESCE(retired.payload->>'generation','')=v_generation))
        AND (retired.payload->>'historyStage'='history' OR retired.payload ? 'historyAfter');
    UPDATE private.work_items resetting SET payload=resetting.payload||jsonb_build_object('supersededByReset',true)
      WHERE resetting.id=p_work_id;
  END IF;
  IF v_path='daily' AND v_source_changed THEN
    UPDATE private.work_items obsolete SET status='dead',completed_at=now(),
      lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error='Superseded by saved source version'
      WHERE obsolete.kind='pick-slot-projections' AND obsolete.league_id=p_league_id AND obsolete.id<>p_work_id
        AND obsolete.status IN ('pending','failed') AND obsolete.payload->>'day'=v_revision
        AND COALESCE(obsolete.payload->>'sourceVersion','') IS DISTINCT FROM v_source
        AND (obsolete.payload->>'historyStage'='history' OR obsolete.payload ? 'historyAfter');
  END IF;
END;
$$;
