-- Canonical SQL source for public.save_pick_slot_projections.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.save_pick_slot_projections(p_league_id uuid,p_rows jsonb,p_version text,p_read_at timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE team_count integer; updated integer; current_source text;
BEGIN
  -- p_read_at is the readAt of the get_pick_slot_inputs reading the rows were projected from. Returns how many picks
  -- were saved, or NULL with nothing changed when a projection read after it is already saved.
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  -- The daily job and the pricing job can project one league at once. Saves of a league take turns, and each pick's
  -- slot_projected_at holds the read time of the projection saved on it, so a slower save of an older reading
  -- leaves the newer projection, its omissions and its prices as they are.
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  -- FOR KEY SHARE still conflicts with joins and season advances, but allows FAAB-only league edits.
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  -- The shared mark covers omissions removed from per-pick timestamps. It also fences an equal-time legacy replay
  -- after a no-op, without changing the released replay behavior when the latest write really changed picks.
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id
      AND (mark.read_at>p_read_at OR (mark.read_at=p_read_at AND NOT mark.updated)))
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN NULL;
  END IF;
  PERFORM pick.id FROM public.draft_picks pick WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE;
  SELECT count(*) INTO team_count FROM public.league_members WHERE league_id=p_league_id;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    WHERE jsonb_typeof(row->'slot') IS DISTINCT FROM 'number' OR (row->>'slot')::numeric NOT BETWEEN 1 AND team_count
      OR (row->>'slot')::numeric<>trunc((row->>'slot')::numeric)
      OR jsonb_typeof(row->'odds') IS DISTINCT FROM 'array' OR jsonb_array_length(row->'odds')<>team_count
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(row->'odds') odds WHERE jsonb_typeof(odds) IS DISTINCT FROM 'number'
        OR (odds#>>'{}')::numeric NOT BETWEEN 0 AND 1)
      OR abs((SELECT sum((odds#>>'{}')::numeric) FROM jsonb_array_elements(row->'odds') odds)-1)>0.000001) THEN
    RAISE EXCEPTION 'Invalid projected pick slots or odds.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    LEFT JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id AND NOT pick.is_used
    GROUP BY row->>'id' HAVING count(*)>1 OR bool_or(pick.id IS NULL)) THEN
    RAISE EXCEPTION 'Projected slots name a pick this league cannot project.' USING ERRCODE='22023';
  END IF;
  -- One team per slot: within a draft year and round, no two picks may share a projected slot.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid
    GROUP BY pick.season_year,pick.round,(row->>'slot')::integer HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Two picks of one draft round share a projected slot.' USING ERRCODE='22023';
  END IF;
  -- A price stands on the slot odds it was made from, so new or dropped odds also drop it and its details. The job
  -- prices the league again right after this save; if that fails, readers use the round's value bands, never old odds.
  UPDATE public.draft_picks pick SET projected_slot=(row->>'slot')::smallint,
    projected_slot_odds=ARRAY(SELECT (odds#>>'{}')::real FROM jsonb_array_elements(row->'odds') WITH ORDINALITY entry(odds,ordinal) ORDER BY ordinal),
    slot_projection_version=p_version,slot_projected_at=p_read_at,
    predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,prediction_details=NULL,prediction_version=NULL,
    predicted_at=NULL,prediction_source_sha256=NULL
    FROM jsonb_array_elements(p_rows) row WHERE pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id;
  GET DIAGNOSTICS updated=ROW_COUNT;
  UPDATE public.draft_picks pick SET projected_slot=NULL,projected_slot_odds=NULL,slot_projection_version=NULL,slot_projected_at=NULL,
    predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,prediction_details=NULL,prediction_version=NULL,
    predicted_at=NULL,prediction_source_sha256=NULL
    WHERE pick.league_id=p_league_id AND NOT pick.is_used AND pick.slot_projection_version IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row WHERE (row->>'id')::uuid=pick.id);
  INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    VALUES(p_league_id,p_read_at,current_source,1,updated>0,updated,now())
    ON CONFLICT(league_id) DO UPDATE SET read_at=EXCLUDED.read_at,source_version=EXCLUDED.source_version,
      revision=mark.revision+1,updated=EXCLUDED.updated,picks_changed=EXCLUDED.picks_changed,refreshed_at=EXCLUDED.refreshed_at;
  RETURN updated;
END;
$$;
