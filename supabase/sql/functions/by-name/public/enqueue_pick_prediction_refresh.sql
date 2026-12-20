-- Create or continue one source publication generation's scan. Publication state is locked before any
-- generation/coordinator mutation; stale coordinators cannot retire a newer generation, and coordinators share
-- the same bounded active window with league units.
CREATE OR REPLACE FUNCTION public.enqueue_pick_prediction_refresh(p_source_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; new_units integer := 0; active integer; path_active integer; coord_active integer; available integer;
  parent bigint; work bigint; has_more boolean; current_source text; v_generation text; page jsonb;
  targets uuid[]; run private.pick_refresh_runs%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  IF current_source IS NULL OR current_source IS DISTINCT FROM p_source_version THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','source');
  END IF;
  v_generation:=private.start_pick_source_run(p_source_version);
  IF v_generation IS NULL OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','generation');
  END IF;
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','generation'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF run.scan_complete THEN RETURN jsonb_build_object('queued',0,'scanComplete',true); END IF;
  -- Coordinators count only a bounded share of the global window, so overdue day/publication roots can never
  -- consume every league slot; league leaves keep their full 32-unit path capacity.
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind='pick-predictions'),
    count(*) FILTER (WHERE item.league_id IS NULL) INTO active,path_active,coord_active
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32-path_active,GREATEST(64-active-coord_active-(CASE WHEN coord_active>0 THEN 1 ELSE 0 END),0)));
  page:=private.pick_refresh_next_page('source',p_source_version,v_generation,available);
  targets:=ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
  FOREACH target IN ARRAY targets LOOP
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
      VALUES('source',p_source_version,v_generation,target,true)
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true;
    work:=private.pick_work_enqueue('pick-predictions','source:'||p_source_version||':'||v_generation||':'||target::text,now(),
      jsonb_build_object('leagueId',target,'sourceVersion',p_source_version,'generation',v_generation),target);
    IF work IS NOT NULL THEN
      new_units:=new_units+1;
      UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    END IF;
  END LOOP;
  has_more:=(page->>'more')::boolean;
  UPDATE private.pick_refresh_runs SET scan_complete=NOT has_more,continuation_seq=continuation_seq+1,updated_at=now(),
    coordinator_failures=CASE WHEN new_units>0 THEN 0 ELSE coordinator_failures END,
    coordinator_retry_pending=CASE WHEN new_units>0 THEN false ELSE coordinator_retry_pending END,
    alert_state=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
    alerted_at=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
    alert_notified_at=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
    last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  -- Keep coordinator work inside its reserved share of the window; older queued coordinators for other
  -- revisions coalesce away so a backlog of delayed days cannot grow the queue or starve league leaves.
  IF coord_active>=16 THEN
    -- Keep one durable coordinator per unfinished publication generation; coalesce only duplicates or
    -- coordinators for superseded generations whose run has already been retired.
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,last_error='Coalesced duplicate pick coordinator'
    WHERE id IN (SELECT item.id FROM private.work_items item
      WHERE item.kind='pick-predictions' AND item.league_id IS NULL AND item.status='pending'
        AND (
          (COALESCE(item.payload->>'generation','')=v_generation AND item.payload->>'sourceVersion'=p_source_version
            AND EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='pick-predictions'
              AND other.league_id IS NULL AND other.id<>item.id AND other.status IN ('pending','running','failed')
              AND other.payload->>'sourceVersion'=p_source_version
              AND COALESCE(other.payload->>'generation','')=v_generation
              AND (other.status='running' OR other.id>item.id)))
          OR NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs candidate_run WHERE candidate_run.path='source'
            AND candidate_run.revision=item.payload->>'sourceVersion'
            AND candidate_run.generation=COALESCE(item.payload->>'generation','')
            AND candidate_run.completed_at IS NULL))
      ORDER BY item.id LIMIT coord_active-15);
  END IF;
  IF has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.league_id IS NULL AND item.status IN ('pending','failed') AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_generation) THEN
    SELECT id INTO parent FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NULL
      AND item.status='running' ORDER BY item.id DESC LIMIT 1;
    work:=private.pick_work_enqueue('pick-predictions',
      'source:'||p_source_version||':'||v_generation||':coordinator:'||(run.continuation_seq+1)::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'coordinator',true,
        'fromWorkId',COALESCE(parent,0),'after',run.scan_after),NULL::uuid);
    IF work IS NULL THEN
      UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    END IF;
  END IF;
  RETURN jsonb_build_object('queued',new_units,'scanComplete',NOT has_more);
END;
$$;
