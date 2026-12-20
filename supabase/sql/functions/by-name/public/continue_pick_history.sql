-- Commit the next stage cursor and bounded retry count as a durable distinct unit before the current item succeeds.
-- The bounded predecessor-and-retry identity keeps a second yield at the same stage and cursor distinct from its
-- predecessor and resolves a retained terminal key through the exact same successor.
CREATE OR REPLACE FUNCTION public.continue_pick_history(
  p_work_id bigint,p_after uuid,p_source_version text DEFAULT NULL,
  p_stage text DEFAULT 'history',p_retries integer DEFAULT 0
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_source text; v_stage text:=COALESCE(p_stage,'history'); v_retries integer;
  v_revision text; v_generation text; v_key text; v_payload jsonb; v_id bigint;
  v_after_text text;
BEGIN
  IF v_stage NOT IN ('current','history') THEN
    RAISE EXCEPTION 'Unknown pick continuation stage.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND OR NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  v_source:=COALESCE(item.payload->>'sourceVersion',p_source_version,
    (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id));
  v_retries:=GREATEST(COALESCE(p_retries,0),0);
  v_revision:=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE v_source END;
  v_generation:=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_after_text:=CASE WHEN v_stage='history' AND p_after IS NOT NULL THEN p_after::text ELSE '00000000-0000-0000-0000-000000000000' END;
  v_payload:=item.payload||jsonb_build_object('fromWorkId',p_work_id,'historyStage',v_stage,'historyRetries',v_retries)
    ||CASE WHEN v_stage='history' AND p_after IS NOT NULL THEN jsonb_build_object('historyAfter',p_after) ELSE '{}'::jsonb END;
  IF v_stage='current' THEN v_payload:=v_payload-'historyAfter'; END IF;
  IF v_source IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('sourceVersion',v_source); END IF;
  -- The league progress record is the durable stage position; the successor payload only carries it to the worker.
  IF v_revision IS NOT NULL AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=v_revision
      AND (item.kind='pick-slot-projections' OR run.generation=v_generation)) THEN
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,stage,stage_cursor,updated_at)
      VALUES(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,v_revision,v_generation,
        item.league_id,true,v_stage,CASE WHEN v_stage='history' THEN p_after ELSE NULL END,now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET
        stage=CASE WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN 'history' ELSE EXCLUDED.stage END,
        stage_cursor=CASE WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='history'
          THEN GREATEST(COALESCE(pick_refresh_league_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid),
            COALESCE(EXCLUDED.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid))
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN pick_refresh_league_progress.stage_cursor
          ELSE EXCLUDED.stage_cursor END,
        updated_at=now();
  END IF;
  v_key:='pick-cont:'||item.kind||':'||item.league_id::text||':'||COALESCE(v_revision,'')||':'
    ||v_generation||':'||v_stage||':'||v_after_text||':'||p_work_id::text||':'||v_retries::text;
  v_id:=private.work_enqueue(item.kind,v_key,now(),v_payload,item.league_id);
  IF v_id IS NOT NULL AND v_id<>p_work_id THEN RETURN v_id; END IF;
  SELECT existing.id INTO v_id FROM private.work_items existing
    WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
      AND existing.key=v_key AND existing.status IN ('pending','running','failed')
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NULL THEN
    -- A retained succeeded successor is reusable only when durable progress proves it moved past this cursor.
    SELECT existing.id INTO v_id FROM private.work_items existing
      JOIN private.pick_refresh_league_progress progress ON progress.league_id=existing.league_id
        AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND progress.revision=v_revision AND progress.generation=v_generation
      WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
        AND existing.key=v_key AND existing.status='succeeded'
        AND (progress.stage IS DISTINCT FROM 'history'
          OR progress.stage_cursor IS DISTINCT FROM p_after
          OR COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)>COALESCE(p_after,'00000000-0000-0000-0000-000000000000'::uuid))
      ORDER BY existing.id DESC LIMIT 1;
  END IF;
  IF v_id IS NULL THEN
    IF EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind=item.kind
      AND existing.league_id=item.league_id AND existing.id<>p_work_id AND existing.key=v_key AND existing.status='dead') THEN
      RAISE EXCEPTION 'Pick continuation recovery is exhausted.' USING ERRCODE='PT409';
    END IF;
    RAISE EXCEPTION 'Pick continuation could not persist a durable successor.' USING ERRCODE='PT409';
  END IF;
  RETURN v_id;
END;
$$;
