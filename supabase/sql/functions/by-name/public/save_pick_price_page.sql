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
DECLARE updated integer; priced_count integer; validated_count integer; validated_ids uuid[]; v_band_basis text; current_membership text; v_revision bigint;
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
  IF EXISTS(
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
    SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL) THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'priced',0);
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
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
      (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) AS is_removed
    FROM price_input price JOIN public.draft_picks pick ON pick.id=price.id AND pick.league_id=p_league_id AND pick.is_used
  ), saved AS (
    UPDATE public.draft_picks pick SET
      predicted_tier_odds=calculated.next_tier_odds,predicted_trade_value=calculated.next_value,
      predicted_value_bands=calculated.next_bands,prediction_details=calculated.next_details,
      prediction_version=calculated.next_prediction_version,
      predicted_at=CASE WHEN calculated.is_priced THEN now() WHEN p_source_version IS NULL OR calculated.is_removed THEN NULL ELSE pick.predicted_at END,
      prediction_source_sha256=calculated.next_source
    FROM calculated WHERE pick.id=calculated.id AND (
      pick.predicted_tier_odds IS DISTINCT FROM calculated.next_tier_odds
      OR pick.predicted_trade_value IS DISTINCT FROM calculated.next_value
      OR pick.predicted_value_bands IS DISTINCT FROM calculated.next_bands
      OR pick.prediction_details IS DISTINCT FROM calculated.next_details
      OR pick.prediction_version IS DISTINCT FROM calculated.next_prediction_version
      OR pick.prediction_source_sha256 IS DISTINCT FROM calculated.next_source)
    RETURNING pick.id,calculated.is_priced
  )
  SELECT (SELECT count(*) FROM saved),(SELECT count(*) FILTER (WHERE is_priced) FROM saved),
    (SELECT count(*) FILTER (WHERE is_priced) FROM calculated),
    (SELECT COALESCE(array_agg(id),'{}') FROM calculated WHERE is_priced)
    INTO updated,priced_count,validated_count,validated_ids;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(p_league_id) INTO v_band_basis;
  PERFORM private.note_pick_save(p_work_id,p_league_id,COALESCE(p_eligibility_revision,v_revision),updated,priced_count,validated_count,validated_ids,v_band_basis);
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
