-- Canonical SQL source for public.save_pick_predictions.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.save_pick_predictions(p_league_id uuid,p_rows jsonb,p_source_version text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE updated integer;
BEGIN
  -- Serialize with the optimized publication. The signature and count of saved rows remain unchanged, so a stale
  -- read is skipped and the existing worker rereads rather than treating it as a completed league.
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN 0; END IF;
  PERFORM pick.id FROM public.draft_picks pick WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    WHERE jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
      OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
      OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
      OR abs((row->'odds'->>'early')::numeric+(row->'odds'->>'mid')::numeric+(row->'odds'->>'late')::numeric-1)>0.000001
      OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
      OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
      OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'Invalid predicted pick values or odds.' USING ERRCODE='22023';
  END IF;
  -- Slot and projection checks alone miss a changed band floor when the source hash is unchanged. Compare the
  -- captured bands with a fresh read under the publication lock; a late older value then returns a skipped-row count.
  -- Both workers parse PostgREST numbers as JavaScript numbers, so float8 compares their wire values without
  -- rounding the higher-precision bands that remain stored in the database.
  WITH bands AS MATERIALIZED (
    SELECT value.round,value.draft_year,value.tier,value.trade_value
    FROM public.get_dynasty_pick_values(p_league_id) value
  ), price_input AS MATERIALIZED (
    SELECT row FROM jsonb_array_elements(p_rows) row
  ), targets AS MATERIALIZED (
    SELECT DISTINCT pick.season_year AS draft_year,pick.round FROM price_input input
      JOIN public.draft_picks pick ON pick.id=(input.row->>'id')::uuid AND pick.league_id=p_league_id
  ), resolved_bands AS MATERIALIZED (
    SELECT target.draft_year,target.round,jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
    FROM targets target JOIN LATERAL (
      SELECT band.draft_year FROM bands band WHERE band.round=target.round
      ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
    ) nearest ON true
    JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
    GROUP BY target.draft_year,target.round
  )
  UPDATE public.draft_picks pick SET predicted_tier_odds=row->'odds',predicted_trade_value=(row->>'value')::numeric,
    predicted_value_bands=row->'bands',prediction_details=row->'details',prediction_version=row->'details'->>'model',
    predicted_at=now(),prediction_source_sha256=p_source_version
    FROM price_input row JOIN resolved_bands band ON
      (band.values->>'early')::float8=(row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(row->'bands'->>'late')::float8
    WHERE band.round=pick.round AND band.draft_year=pick.season_year
      AND pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
      AND pick.slot_projected_at IS NOT DISTINCT FROM (row->>'slotProjectedAt')::timestamptz
      -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
      AND (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) IS NOT DISTINCT FROM (row->>'slot')::integer;
  GET DIAGNOSTICS updated=ROW_COUNT;
  RETURN updated;
END;
$$;
