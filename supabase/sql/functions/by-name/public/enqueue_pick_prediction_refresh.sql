-- Create or continue one source publication generation's scan. Per-league items share the same queue and one
-- background pick lease; units of a superseded generation are retired when the digest is published again.
CREATE OR REPLACE FUNCTION public.enqueue_pick_prediction_refresh(p_source_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; new_units integer := 0; active integer; path_active integer; available integer; last_id uuid; scanned integer := 0;
  parent bigint; work bigint; has_more boolean; current_source text; v_generation text;
BEGIN
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  IF current_source IS NULL OR current_source IS DISTINCT FROM p_source_version THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','source');
  END IF;
  v_generation:=private.start_pick_source_run(p_source_version);
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation FOR UPDATE;
  IF EXISTS(SELECT 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation AND scan_complete) THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',true);
  END IF;
  SELECT count(*) INTO active FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.league_id IS NOT NULL
      AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO path_active FROM private.work_items item
    WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32,64-active,32-path_active));
  IF available>0 THEN
    FOR target IN
      WITH page AS (
        SELECT league.id FROM public.leagues league
        JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=p_source_version
          AND run.generation=v_generation
        WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND (run.cursor IS NULL OR league.id>run.cursor)
        ORDER BY league.id LIMIT available+1
      ) SELECT id FROM page
    LOOP
      scanned:=scanned+1;
      EXIT WHEN scanned>available;
      last_id:=target;
      work:=private.work_enqueue('pick-predictions',
        'source:'||p_source_version||':'||v_generation||':'||target::text,now(),
        jsonb_build_object('leagueId',target,'sourceVersion',p_source_version,'generation',v_generation),target);
      IF work IS NOT NULL THEN
        new_units:=new_units+1;
        UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_generation;
      END IF;
    END LOOP;
    has_more:=scanned>available;
  ELSE
    has_more:=true;
  END IF;
  UPDATE private.pick_refresh_runs SET cursor=COALESCE(last_id,cursor),scan_complete=NOT has_more,
    continuation_seq=continuation_seq+1,updated_at=now(),last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  IF has_more THEN
    SELECT id INTO parent FROM private.work_items item
      WHERE item.kind='pick-predictions' AND item.league_id IS NULL AND item.status='running'
      ORDER BY item.id DESC LIMIT 1;
    PERFORM private.work_enqueue('pick-predictions',
      'source:'||p_source_version||':'||v_generation||':coordinator:'||COALESCE(parent,0)::text||':'||COALESCE(last_id,'00000000-0000-0000-0000-000000000000')::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'coordinator',true,
        'fromWorkId',COALESCE(parent,0),'after',last_id));
  END IF;
  RETURN jsonb_build_object('queued',new_units,'scanComplete',NOT has_more);
END;
$$;
