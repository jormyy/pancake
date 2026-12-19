-- Canonical SQL source for private.refresh_queue_trade_revaluations.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.
-- Process one bounded page of open trades and reject obsolete source publication work before it acts.
CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(
  p_season_id uuid,p_version bigint,p_model text,p_after uuid DEFAULT NULL,
  p_source_version text DEFAULT NULL,p_generation text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; source_version text; fingerprints jsonb;
  page_count integer; last_trade uuid; has_more boolean; previous private.trade_revaluation_scans%ROWTYPE;
  merged jsonb;
BEGIN
  IF p_source_version IS NOT NULL AND (
    NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state
      WHERE state.id AND state.content_sha256=p_source_version)
    OR p_generation IS NULL OR p_generation IS DISTINCT FROM private.pick_source_generation()) THEN
    RETURN jsonb_build_object('queued',0,'stale',true);
  END IF;
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  WITH inputs AS MATERIALIZED (
    SELECT input.* FROM private.trade_revaluation_input_versions(selected_league,p_after,200,p_season_id) input
    JOIN public.trades trade ON trade.id=input.trade_id WHERE trade.league_season_id=p_season_id
  )
  SELECT count(*),count(*) FILTER (WHERE private.refresh_queue_trade_revaluation(input.trade_id,input.input_version,p_model)),
    COALESCE(jsonb_object_agg(input.trade_id,input.input_version),'{}'),
    (array_agg(input.trade_id ORDER BY input.trade_id DESC))[1]
    INTO page_count,queued,fingerprints,last_trade FROM inputs input;
  IF p_model IS NOT NULL THEN
    SELECT * INTO previous FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id FOR UPDATE;
    merged:=COALESCE(previous.fingerprints,'{}'::jsonb)||fingerprints;
    has_more:=last_trade IS NOT NULL AND EXISTS(SELECT 1 FROM public.trades trade
      WHERE trade.league_season_id=p_season_id AND trade.status IN ('pending','accepted') AND trade.id>last_trade);
    IF NOT has_more THEN
      source_version:=private.trade_revaluation_source_version(p_season_id);
      IF source_version IS NOT NULL THEN
        INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
          VALUES(p_season_id,source_version,p_model,private.trade_revaluation_next_change(),merged)
        ON CONFLICT(league_season_id) DO UPDATE SET source_version=EXCLUDED.source_version,model_version=EXCLUDED.model_version,
          next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
      ELSE
        DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
      END IF;
    ELSE
      -- Keep merged fingerprints but a non-matching marker until the last page completes the season.
      INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
        VALUES(p_season_id,'',p_model,now()-interval '1 second',merged)
      ON CONFLICT(league_season_id) DO UPDATE SET source_version='',model_version=EXCLUDED.model_version,
        next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
      IF p_source_version IS NULL THEN
        PERFORM private.work_enqueue('trade-revaluation-scan',
          p_season_id::text||':page:'||last_trade::text||':'||p_model,now(),
          jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,
            'version',p_version,'modelVersion',p_model,'after',last_trade),selected_league);
      END IF;
    END IF;
  ELSIF page_count=0 THEN
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
  END IF;
  RETURN jsonb_build_object('queued',queued,'hasMore',has_more);
END;
$$;
