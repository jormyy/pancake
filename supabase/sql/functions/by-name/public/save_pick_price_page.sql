-- Publish one bounded historical-price page under the same source, membership, slot and lease guards as the atomic
-- current-pick refresh. Current forecasts and their matching prices remain one separate atomic publication.
CREATE OR REPLACE FUNCTION public.save_pick_price_page(
  p_league_id uuid,
  p_price_rows jsonb,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint,
  p_eligibility_revision bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE updated integer; priced_count integer; validated_count integer; validated_ids uuid[]; v_band_basis text; v_bands_stale boolean; current_membership text; v_revision bigint; v_next_cursor uuid;
  v_progress private.pick_refresh_league_progress%ROWTYPE; v_cursor uuid; v_submitted uuid[]; v_expected uuid[];
BEGIN
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A historical pick price page needs its input read time.' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_price_rows)>256 THEN
    RAISE EXCEPTION 'A historical pick price page holds at most 256 rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  -- Lock order: source publication, work lease, league, picks, eligibility revision.
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'priced',0); END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'priced',0);
  END IF;
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','membership','updated',0,'priced',0); END IF;
  SELECT private.pick_pricing_page_membership(p_league_id,
    ARRAY(SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_price_rows) row)) INTO current_membership;
  IF current_membership IS DISTINCT FROM p_membership THEN
    RETURN jsonb_build_object('stale','membership','updated',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
    WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
      OR (row->>'priced')::boolean AND (
        jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
        OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
        OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
        OR abs((row->'odds'->'early')::numeric+(row->'odds'->'mid')::numeric+(row->'odds'->'late')::numeric-1)>0.000001
        OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
        OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
        OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid historical pick price rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pick.id FROM public.draft_picks pick
    JOIN jsonb_array_elements(p_price_rows) input ON pick.id=(input->>'id')::uuid
    WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE OF pick;
  -- Lock the run after input rows and revision, before progress, matching saves and outcomes.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  -- The stored progress cursor is authoritative: accept only the next contiguous eligible history slice after it
  -- (or an idempotent replay of the slice ending at it), never an arbitrary or non-contiguous page.
  SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
    JOIN private.work_items item ON item.id=p_work_id AND item.league_id=p_league_id
    WHERE progress.league_id=p_league_id
      AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_cursor:=CASE WHEN FOUND AND v_progress.stage='history' THEN v_progress.stage_cursor ELSE NULL END;
  SELECT COALESCE(array_agg((row->>'id')::uuid ORDER BY (row->>'id')::uuid),'{}'::uuid[]) INTO v_submitted
    FROM jsonb_array_elements(p_price_rows) row;
  IF cardinality(v_submitted)>0 THEN
    SELECT COALESCE(array_agg(next_pick.id ORDER BY next_pick.id),'{}'::uuid[]) INTO v_expected FROM (
      SELECT pick.id FROM public.draft_picks pick
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND pick.id>COALESCE(v_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
      ORDER BY pick.id LIMIT cardinality(v_submitted)) next_pick;
    IF v_expected IS DISTINCT FROM v_submitted AND v_cursor IS NOT NULL THEN
      SELECT COALESCE(array_agg(replay.id ORDER BY replay.id),'{}'::uuid[]) INTO v_expected FROM (
        SELECT pick.id FROM public.draft_picks pick
        WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND pick.id<=v_cursor
        ORDER BY pick.id DESC LIMIT cardinality(v_submitted)) replay;
    END IF;
    IF v_expected IS DISTINCT FROM v_submitted THEN
      RETURN jsonb_build_object('stale','cursor','updated',0,'priced',0);
    END IF;
    v_next_cursor:=v_submitted[cardinality(v_submitted)];
  ELSE
    v_next_cursor:=v_cursor;
  END IF;
  INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(p_league_id,0) ON CONFLICT DO NOTHING;
  SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id FOR SHARE;
  IF p_eligibility_revision IS NOT NULL AND p_eligibility_revision IS DISTINCT FROM v_revision THEN
    RETURN jsonb_build_object('stale','revision','updated',0,'priced',0);
  END IF;
  IF EXISTS(
    WITH price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id AND pick.is_used
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR pick.slot_projected_at IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'priced',0);
  END IF;

  WITH bands AS MATERIALIZED (
    SELECT value.round,value.draft_year,value.tier,value.trade_value
    FROM public.get_dynasty_pick_values(p_league_id) value
  ), price_input AS MATERIALIZED (
    SELECT pick.id,pick.season_year AS draft_year,pick.round,row
    FROM jsonb_array_elements(p_price_rows) row
      JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
    WHERE (row->>'priced')::boolean
  ), targets AS MATERIALIZED (
    SELECT DISTINCT draft_year,round FROM price_input
  ), resolved_bands AS MATERIALIZED (
    SELECT target.draft_year,target.round,jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
    FROM targets target JOIN LATERAL (
      SELECT band.draft_year FROM bands band WHERE band.round=target.round
      ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
    ) nearest ON true
    JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
    GROUP BY target.draft_year,target.round
  )
  SELECT EXISTS(SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL),
    (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM bands)
    INTO v_bands_stale,v_band_basis;
  IF v_bands_stale THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'priced',0);
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  -- A page validated on another effective basis fences any open pass that priced this league earlier at a
  -- different basis, including the other path's pass, so mixed stored prices cannot certify the old mark.
  UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
    validated=0,validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,updated_at=now()
    WHERE progress.league_id=p_league_id AND progress.band_basis IS NOT NULL
      AND progress.band_basis NOT IN ('reset',v_band_basis)
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
        AND run.revision=progress.revision AND (progress.path<>'source' OR run.generation=progress.generation)
        AND run.completed_at IS NULL);
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_tier_odds END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_trade_value END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_value_bands END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_details END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_version END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_source_sha256 END AS next_source,
      price.row->>'priced'='true' AS is_priced,
      (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) AS is_removed,
      pick.predicted_tier_odds AS old_tier_odds,pick.predicted_trade_value AS old_value,
      pick.predicted_value_bands AS old_bands,pick.prediction_details AS old_details,
      pick.prediction_version AS old_prediction_version,pick.prediction_source_sha256 AS old_source,
      pick.predicted_at AS old_predicted_at
    FROM price_input price JOIN public.draft_picks pick ON pick.id=price.id AND pick.league_id=p_league_id AND pick.is_used
  ), prepared AS MATERIALIZED (
    SELECT calculated.*,
      CASE WHEN calculated.is_priced THEN
        CASE WHEN calculated.next_tier_odds IS DISTINCT FROM calculated.old_tier_odds
          OR calculated.next_value IS DISTINCT FROM calculated.old_value
          OR calculated.next_bands IS DISTINCT FROM calculated.old_bands
          OR calculated.next_details IS DISTINCT FROM calculated.old_details
          OR calculated.next_prediction_version IS DISTINCT FROM calculated.old_prediction_version
          OR calculated.next_source IS DISTINCT FROM calculated.old_source
          THEN now() ELSE calculated.old_predicted_at END
        WHEN p_source_version IS NULL OR calculated.is_removed THEN NULL
        ELSE calculated.old_predicted_at END AS next_predicted_at
    FROM calculated
  ), saved AS (
    UPDATE public.draft_picks pick SET
      predicted_tier_odds=prepared.next_tier_odds,predicted_trade_value=prepared.next_value,
      predicted_value_bands=prepared.next_bands,prediction_details=prepared.next_details,
      prediction_version=prepared.next_prediction_version,
      predicted_at=prepared.next_predicted_at,
      prediction_source_sha256=prepared.next_source
    FROM prepared WHERE pick.id=prepared.id AND (
      pick.predicted_tier_odds IS DISTINCT FROM prepared.next_tier_odds
      OR pick.predicted_trade_value IS DISTINCT FROM prepared.next_value
      OR pick.predicted_value_bands IS DISTINCT FROM prepared.next_bands
      OR pick.prediction_details IS DISTINCT FROM prepared.next_details
      OR pick.prediction_version IS DISTINCT FROM prepared.next_prediction_version
      OR pick.prediction_source_sha256 IS DISTINCT FROM prepared.next_source
      OR pick.predicted_at IS DISTINCT FROM prepared.next_predicted_at)
    RETURNING pick.id,prepared.is_priced
  )
  SELECT (SELECT count(*) FROM saved),(SELECT count(*) FILTER (WHERE is_priced) FROM saved),
    (SELECT count(*) FILTER (WHERE is_priced) FROM prepared),
    (SELECT COALESCE(array_agg(id),'{}') FROM prepared WHERE is_priced)
    INTO updated,priced_count,validated_count,validated_ids;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.note_pick_save(p_work_id,p_league_id,COALESCE(p_eligibility_revision,v_revision),updated,priced_count,validated_count,validated_ids,v_band_basis,'history','history',v_next_cursor,NULL,p_source_version);
  -- Record the completed-history basis only after the final page, and only while the whole pass stayed on one
  -- coherent pricing revision and basis. Any later slot, use, team, model, season, source or band change makes
  -- the digest differ, so the next daily run pages affected history again.
  IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id
    AND pick.round BETWEEN 1 AND 3 AND pick.is_used
    AND pick.id>COALESCE(v_next_cursor,'00000000-0000-0000-0000-000000000000'::uuid)) THEN
    -- A partial competing pass cannot leave an older completed proof behind.
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  ELSIF EXISTS(
      SELECT 1 FROM private.pick_refresh_league_progress progress
      JOIN private.work_items item ON item.id=p_work_id AND item.league_id=p_league_id
      WHERE progress.league_id=p_league_id AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
        AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END
        AND progress.saved AND progress.band_basis=v_band_basis
        AND progress.priced_revision_min IS NOT NULL AND progress.priced_revision_min=progress.priced_revision_max
        AND NOT EXISTS(
          SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
            SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
            WHERE draft_slot.draft_pick_id=pick.id
              AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
            ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
          WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
            AND slot.pick_in_round IS NOT NULL AND NOT (pick.id=ANY(progress.validated_ids))
            OR pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
              AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
                OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
                OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
                OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)))
    AND NOT EXISTS(
      SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
        SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
        WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
        ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND slot.pick_in_round IS NOT NULL
        AND (pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
          OR pick.prediction_version IS DISTINCT FROM 'slot-sim-v1')) THEN
    INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at,history_basis,history_count)
    SELECT p_league_id,COALESCE((SELECT mark.read_at FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id),'-infinity'::timestamptz),
      p_source_version,COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id),0),false,0,now(),
      md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
        'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
          ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
        v_band_basis)),
      (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3
        AND pick.is_used AND EXISTS(SELECT 1 FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)))
    ON CONFLICT(league_id) DO UPDATE SET history_basis=EXCLUDED.history_basis,history_count=EXCLUDED.history_count;
  ELSE
    -- A final page whose pass lost coherent coverage cannot publish or leave an older proof behind.
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  END IF;
  IF updated>0 THEN
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'priced',priced_count);
END;
$$;
