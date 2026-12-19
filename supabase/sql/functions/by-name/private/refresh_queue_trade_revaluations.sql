-- Process one bounded page of open trades and reject obsolete source publication work before it acts. Pages are
-- bound to their exact trade ids and scan cycle; a season cache is published only after every page drains, and a
-- changed input/response or stale generation never certifies an incomplete fingerprint set.
CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(
  p_season_id uuid,p_version bigint,p_model text,p_after uuid DEFAULT NULL,
  p_source_version text DEFAULT NULL,p_generation text DEFAULT NULL,
  p_trade_ids uuid[] DEFAULT NULL,p_final boolean DEFAULT false,p_cycle_key text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; calculated_version text; fingerprints jsonb;
  page_count integer; last_trade uuid; has_more boolean:=false; previous private.trade_revaluation_scans%ROWTYPE;
  merged jsonb; v_cycle text; v_pending_key text; v_pending_fingerprints jsonb; v_pending_source text;
  v_pending_generation text; v_final boolean; v_result jsonb;
BEGIN
  IF p_source_version IS NOT NULL AND (
    NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state
      WHERE state.id AND state.content_sha256=p_source_version)
    OR p_generation IS NULL OR p_generation IS DISTINCT FROM private.pick_source_generation()) THEN
    RETURN CASE WHEN p_source_version IS NULL THEN jsonb_build_object('queued',0)
      ELSE jsonb_build_object('queued',0,'hasMore',false,'stale',true) END;
  END IF;
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  IF selected_league IS NULL THEN
    RETURN CASE WHEN p_source_version IS NULL THEN jsonb_build_object('queued',0)
      ELSE jsonb_build_object('queued',0,'hasMore',false) END;
  END IF;
  WITH inputs AS MATERIALIZED (
    SELECT input.* FROM private.trade_revaluation_input_versions(selected_league,
      p_after,200,p_season_id,p_trade_ids) input
    JOIN public.trades trade ON trade.id=input.trade_id WHERE trade.league_season_id=p_season_id
      AND (p_trade_ids IS NULL OR input.trade_id=ANY(p_trade_ids))
  )
  SELECT count(*),count(*) FILTER (WHERE private.refresh_queue_trade_revaluation(input.trade_id,input.input_version,p_model)),
    COALESCE(jsonb_object_agg(input.trade_id,input.input_version),'{}'),
    (array_agg(input.trade_id ORDER BY input.trade_id DESC))[1]
    INTO page_count,queued,fingerprints,last_trade FROM inputs input;
  v_cycle:=COALESCE(p_cycle_key,
    CASE WHEN p_source_version IS NOT NULL THEN 'source:'||p_source_version||':'||COALESCE(p_generation,'')
    ELSE 'ordinary:'||p_season_id::text||':'||COALESCE(p_model,'')||':'||p_version::text||':'
      ||(now() AT TIME ZONE 'America/New_York')::date::text END);
  IF p_source_version IS NULL AND p_model IS NOT NULL AND p_trade_ids IS NULL THEN
    has_more:=last_trade IS NOT NULL AND EXISTS(SELECT 1 FROM public.trades trade
      WHERE trade.league_season_id=p_season_id AND trade.status IN ('pending','accepted') AND trade.id>last_trade);
  ELSIF p_source_version IS NOT NULL THEN
    has_more:=NOT p_final;
  END IF;
  IF p_model IS NOT NULL THEN
    SELECT * INTO previous FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO private.trade_revaluation_scans(league_season_id,source_version,model_version,next_change_at,fingerprints)
        VALUES(p_season_id,'',p_model,now()-interval '1 second','{}'::jsonb)
        ON CONFLICT(league_season_id) DO NOTHING;
      SELECT * INTO previous FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id FOR UPDATE;
    END IF;
    v_pending_key:=previous.pending_scan_key; v_pending_fingerprints:=COALESCE(previous.pending_fingerprints,'{}'::jsonb);
    v_pending_source:=previous.pending_source_version; v_pending_generation:=previous.pending_generation;
    IF v_pending_key IS DISTINCT FROM v_cycle OR v_pending_source IS DISTINCT FROM p_source_version
      OR COALESCE(v_pending_generation,'') IS DISTINCT FROM COALESCE(p_generation,'') THEN
      v_pending_fingerprints:='{}'::jsonb;
    END IF;
    merged:=v_pending_fingerprints||fingerprints;
    v_final:=NOT has_more;
    IF v_final THEN
      calculated_version:=private.trade_revaluation_source_version(p_season_id);
      IF calculated_version IS NOT NULL THEN
        UPDATE private.trade_revaluation_scans SET source_version=calculated_version,model_version=p_model,
          next_change_at=private.trade_revaluation_next_change(),fingerprints=merged,
          pending_scan_key=NULL,pending_model=NULL,pending_source_version=NULL,pending_generation=NULL,
          pending_fingerprints=NULL,pending_trades=0
        WHERE league_season_id=p_season_id;
      ELSE
        DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
      END IF;
    ELSE
      UPDATE private.trade_revaluation_scans SET source_version='',model_version=p_model,
        next_change_at=now()-interval '1 second',pending_scan_key=v_cycle,pending_model=p_model,
        pending_source_version=p_source_version,pending_generation=p_generation,pending_fingerprints=merged,
        pending_trades=COALESCE(pending_trades,0)+page_count
      WHERE league_season_id=p_season_id;
      -- Payload includes cycleKey; keep legacy page work key derived from the cycle's member.
      IF p_source_version IS NULL THEN
        PERFORM private.work_enqueue('trade-revaluation-scan',
          p_season_id::text||':page:'||last_trade::text||':'||p_model||':'||p_version::text||':'
            ||(now() AT TIME ZONE 'America/New_York')::date::text,
          now(),
          jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,
            'version',p_version,'modelVersion',p_model,'after',last_trade,'cycleKey',v_cycle),selected_league);
      END IF;
    END IF;
  ELSIF page_count=0 THEN
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
  END IF;
  IF p_source_version IS NULL THEN
    RETURN jsonb_build_object('queued',queued);
  END IF;
  RETURN jsonb_build_object('queued',queued,'hasMore',has_more);
END;
$$;
