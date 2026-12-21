-- Canonical SQL source for public.save_pick_slot_refresh.
-- One accepted call atomically publishes changed slot odds and the prices based on them, then records a no-op-safe
-- league watermark. The legacy two-save RPCs remain for the previous Edge worker during release and rollback.
CREATE OR REPLACE FUNCTION public.save_pick_slot_refresh(
  p_league_id uuid,
  p_project boolean,
  p_projection_rows jsonb,
  p_price_rows jsonb,
  p_version text,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint,
  p_eligibility_revision bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE validated integer; validated_ids uuid[]; v_band_basis text; v_bands_stale boolean; v_history_current boolean:=false;
 v_history_written boolean:=false; v_history_count integer:=0;
 team_count integer; updated integer; projected integer; priced integer; current_membership text; v_revision bigint; v_basis bigint;
BEGIN
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  -- Lock order: source publication, work lease, league, picks, eligibility revision (same as page saves).
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'projected',0,'priced',0); END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true,p_eligibility_revision IS NULL) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'projected',0,'priced',0);
  END IF;
  -- League-before-picks follows member joins, drafts and trades. FOR KEY SHARE fences joins and season advances
  -- without rejecting a FAAB-only trade's FOR NO KEY UPDATE; its membership and slots still gate the publication.
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0); END IF;
  -- Lock only the picks this publication can touch: current projected picks and every named projection or price row.
  -- A legacy full read names every pick it writes, so its protection is unchanged while a paged row set stays small.
  PERFORM pick.id FROM public.draft_picks pick
    WHERE pick.league_id=p_league_id AND (
      (NOT pick.is_used AND pick.slot_projection_version IS NOT NULL)
      OR pick.id IN (
        SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_projection_rows) row
        UNION SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_price_rows) row))
    ORDER BY pick.id FOR SHARE;
  INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(p_league_id,0) ON CONFLICT DO NOTHING;
  SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id FOR SHARE;
  IF p_eligibility_revision IS NOT NULL AND p_eligibility_revision IS DISTINCT FROM v_revision THEN
    RETURN jsonb_build_object('stale','revision','updated',0,'projected',0,'priced',0);
  END IF;
  SELECT count(*) INTO team_count FROM public.league_members member WHERE member.league_id=p_league_id;
  -- Modern reads carry the durable league revision, which every effective input trigger advances, so they guard
  -- membership with that compact revision. Released callers without it keep the full membership digest check.
  IF p_eligibility_revision IS NULL THEN
    current_membership:=private.pick_refresh_membership(p_league_id);
    IF current_membership IS DISTINCT FROM p_membership THEN
      RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0);
    END IF;
  END IF;
  IF jsonb_typeof(p_projection_rows) IS DISTINCT FROM 'array' OR jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
      WHERE jsonb_typeof(row->'slot') IS DISTINCT FROM 'number' OR (row->>'slot')::numeric NOT BETWEEN 1 AND team_count
        OR (row->>'slot')::numeric<>trunc((row->>'slot')::numeric)
        OR jsonb_typeof(row->'odds') IS DISTINCT FROM 'array' OR jsonb_array_length(row->'odds')<>team_count
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(row->'odds') odds WHERE jsonb_typeof(odds) IS DISTINCT FROM 'number'
          OR (odds#>>'{}')::numeric NOT BETWEEN 0 AND 1)
        OR abs((SELECT sum((odds#>>'{}')::numeric) FROM jsonb_array_elements(row->'odds') odds)-1)>0.000001)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
      WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
        OR (row->>'priced')::boolean AND (
          jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
          OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
          OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
          OR abs((row->'odds'->>'early')::numeric+(row->'odds'->>'mid')::numeric+(row->'odds'->>'late')::numeric-1)>0.000001
          OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
          OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
          OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_projection_rows) row) ids
      GROUP BY id HAVING count(*)>1)
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid pick slot refresh rows.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    LEFT JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id AND NOT pick.is_used
    WHERE pick.id IS NULL) THEN
    RAISE EXCEPTION 'Projected slots name a pick this league cannot project.' USING ERRCODE='22023';
  END IF;
  IF p_project AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid
    GROUP BY pick.season_year,pick.round,(row->>'slot')::integer HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Two picks of one draft round share a projected slot.' USING ERRCODE='22023';
  END IF;
  -- Reject the whole publication if a real draft slot or projection basis moved after the compact read. A selected
  -- pick retains its historical projection basis; its real slot, rather than a fresh simulation, determines its price.
  IF EXISTS(
    WITH projection_input AS (
      SELECT (row->>'id')::uuid AS id FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
    ), price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=input.id
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR (CASE WHEN p_project AND NOT pick.is_used THEN CASE WHEN projection.id IS NOT NULL THEN p_read_at END
        ELSE pick.slot_projected_at END) IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'projected',0,'priced',0);
  END IF;

  -- A successful legacy price save has no compact-read timestamp to advance this watermark. Revalidate bands under
  -- the same lock so an earlier optimized read cannot restore them; float8 matches the workers' JavaScript wire values.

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
    RETURN jsonb_build_object('stale','bands','updated',0,'projected',0,'priced',0);
  END IF;

  -- Locks can wait behind a user trade, so the lease that admitted this call is checked again before publication.
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true,p_eligibility_revision IS NULL) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH projection_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,(row->>'slot')::smallint AS slot,
      ARRAY(SELECT (odds#>>'{}')::real FROM jsonb_array_elements(row->'odds') WITH ORDINALITY entry(odds,ordinal) ORDER BY ordinal) AS odds
    FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
  ), price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), ids AS (
    SELECT id FROM projection_input UNION SELECT id FROM price_input
    UNION SELECT pick.id FROM public.draft_picks pick WHERE p_project AND pick.league_id=p_league_id
      AND NOT pick.is_used AND pick.slot_projection_version IS NOT NULL
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.slot ELSE pick.projected_slot END AS next_slot,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.odds ELSE pick.projected_slot_odds END AS next_odds,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN p_version
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projection_version END AS next_version,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL
          AND (pick.projected_slot IS DISTINCT FROM projection.slot
            OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
            OR pick.slot_projection_version IS DISTINCT FROM p_version) THEN p_read_at
        WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN pick.slot_projected_at
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projected_at END AS next_projected_at,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_tier_odds END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_trade_value END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_value_bands END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_details END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_version END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_source_sha256 END AS next_source,
      (p_project AND NOT pick.is_used AND (pick.projected_slot IS DISTINCT FROM projection.slot
        OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
        OR pick.slot_projection_version IS DISTINCT FROM CASE WHEN projection.id IS NOT NULL THEN p_version END)) AS projection_changed,
      (pick.predicted_tier_odds IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_tier_odds END)
        OR pick.predicted_trade_value IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_trade_value END)
        OR pick.predicted_value_bands IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_value_bands END)
        OR pick.prediction_details IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_details END)
        OR pick.prediction_version IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_version END)
        OR pick.prediction_source_sha256 IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_source_sha256 END)) AS price_changed,
      price.row->>'priced'='true' AS price_priced
    FROM ids JOIN public.draft_picks pick ON pick.id=ids.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=pick.id
    LEFT JOIN price_input price ON price.id=pick.id
  ), changed AS MATERIALIZED (
    SELECT * FROM calculated WHERE projection_changed OR price_changed
  ), saved AS (
    UPDATE public.draft_picks pick SET projected_slot=changed.next_slot,projected_slot_odds=changed.next_odds,
      slot_projection_version=changed.next_version,slot_projected_at=changed.next_projected_at,
      predicted_tier_odds=changed.next_tier_odds,predicted_trade_value=changed.next_value,
      predicted_value_bands=changed.next_bands,prediction_details=changed.next_details,
      prediction_version=changed.next_prediction_version,
      predicted_at=CASE WHEN changed.price_changed THEN CASE WHEN p_source_version IS NULL OR changed.next_prediction_version IS NULL THEN NULL ELSE now() END ELSE pick.predicted_at END,
      prediction_source_sha256=changed.next_source
    FROM changed WHERE pick.id=changed.id
    RETURNING changed.projection_changed,changed.price_changed,pick.is_used
  )
  SELECT count(*),count(*) FILTER(WHERE projection_changed),count(*) FILTER(WHERE price_changed),
    (SELECT count(*) FROM calculated WHERE price_priced),
    (SELECT COALESCE(array_agg(id),'{}') FROM calculated WHERE price_priced),
    COALESCE(bool_or(price_changed AND is_used),false)
    INTO updated,projected,priced,validated,validated_ids,v_history_written FROM saved;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  -- Take the run lock before any progress write, matching outcome and finish order.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  -- A legacy full write can rewrite historical prices without a page pass; fence competing open evidence and the
  -- completed-history proof before recording this save.
  IF v_history_written THEN
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  END IF;
  -- Any conflicting write at another effective basis invalidates open pricing evidence on the other path too,
  -- even when no used pick changed, so current price evidence cannot outlive a floor change and revert.
  IF v_history_written OR updated>0 OR projected>0 THEN
    UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
      validated=0,validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,updated_at=now()
      WHERE progress.league_id=p_league_id AND progress.band_basis IS NOT NULL
        AND progress.band_basis NOT IN ('reset',v_band_basis)
        AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
          AND run.revision=progress.revision AND (progress.path<>'source' OR run.generation=progress.generation)
          AND run.completed_at IS NULL);
  END IF;
  -- This save wrote projections (and possibly validated prices) against them, so their resulting input revision is
  -- the basis; a projection-only save with no published source still advances the revision it records.
  v_basis:=CASE WHEN projected>0
    THEN (SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id)
    ELSE COALESCE(p_eligibility_revision,v_revision) END;
  -- Authorize unchanged-history reuse against the exact band basis validated above, not an earlier read, so a
  -- floor change committed after the worker read cannot certify stale historical prices as current.
  IF NOT v_history_written AND EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark
    WHERE mark.league_id=p_league_id AND mark.history_basis IS NOT NULL) THEN
    SELECT COALESCE(max(mark.history_count),0) INTO v_history_count FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id
        AND mark.history_basis=md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
          'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
            ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
          v_band_basis));
    v_history_current:=v_history_count>0 OR EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id
        AND mark.history_basis=md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
          'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
            ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
          v_band_basis)));
  END IF;
  -- A proven completed history pass credits only the used real-slot picks it actually covered, alongside the current
  -- rows this save validated; current-only rows never receive historical credit.
  IF v_history_current THEN
    validated:=validated+GREATEST(0,v_history_count-(SELECT count(*) FROM public.draft_picks pick
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND pick.id=ANY(COALESCE(validated_ids,'{}'::uuid[]))
        AND EXISTS(SELECT 1 FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock))));
  END IF;
  -- Take the run lock before any progress write, matching outcome and finish order.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  PERFORM private.note_pick_save(p_work_id,p_league_id,v_basis,updated,priced,validated,validated_ids,v_band_basis,'current',
    CASE WHEN p_source_version IS NOT NULL AND NOT v_history_current THEN 'history' ELSE 'current' END,NULL,
    CASE WHEN v_history_current THEN validated ELSE NULL END,p_source_version);
  -- A guarded projection-only save (no published trade values yet) completes the released daily behavior without
  -- pretending it validated prices; a later source or basis change still returns this progress to pending.
  IF p_source_version IS NULL THEN
    UPDATE private.pick_refresh_league_progress progress SET decision='projection-only',updated_at=now()
      WHERE progress.path='daily' AND progress.revision=(SELECT item.payload->>'day' FROM private.work_items item
          WHERE item.id=p_work_id AND item.league_id=p_league_id)
        AND progress.generation='' AND progress.league_id=p_league_id;
  END IF;
  INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    VALUES(p_league_id,p_read_at,p_source_version,1,updated>0,updated,now())
    ON CONFLICT(league_id) DO UPDATE SET read_at=EXCLUDED.read_at,source_version=EXCLUDED.source_version,
      revision=mark.revision+1,updated=EXCLUDED.updated,picks_changed=EXCLUDED.picks_changed,refreshed_at=EXCLUDED.refreshed_at;
  IF updated>0 THEN
    -- One empty draft_picks payload joins the transaction's deferred batch, preserving inventory/version ordering
    -- and the same coalescing as an ordinary per-row draft_picks change.
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'projected',projected,'priced',priced,'historyCurrent',v_history_current);
END;
$$;
