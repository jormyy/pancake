-- Select one stable indexed page of eligible leagues for a daily or source scan. The scan rotates around a
-- persistent per-path resume point so a new publication or day cannot repeatedly starve the same high ids.
CREATE OR REPLACE FUNCTION private.pick_refresh_next_page(
  p_path text,p_revision text,p_generation text,p_limit integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run private.pick_refresh_runs%ROWTYPE; v_after uuid; v_cursor uuid; v_wrapped boolean;
  v_ids uuid[]; v_more boolean:=false; v_global uuid; v_limit integer:=GREATEST(COALESCE(p_limit,0),0);
  v_part uuid[]; v_last uuid; v_start uuid; v_exists boolean; v_high integer; v_low integer;
BEGIN
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path=p_path AND revision=p_revision FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ids','[]'::jsonb,'more',false); END IF;
  IF NOT run.scan_started THEN
    SELECT cursor INTO v_global FROM private.pick_refresh_scan_cursors WHERE path=p_path;
    v_after:=v_global; v_cursor:=NULL; v_wrapped:=false;
    UPDATE private.pick_refresh_runs SET scan_started=true,scan_after=v_after,cursor=NULL,scan_wrapped=false
      WHERE path=p_path AND revision=p_revision;
  ELSE
    v_after:=run.scan_after; v_cursor:=run.cursor; v_wrapped:=run.scan_wrapped;
  END IF;
  IF v_limit=0 THEN
    IF v_wrapped THEN
      IF p_path='daily' THEN
        SELECT EXISTS(SELECT 1 FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_cursor IS NULL OR league.id>v_cursor) AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)) INTO v_exists;
      ELSE
        SELECT EXISTS(SELECT 1 FROM public.leagues league
          WHERE (v_cursor IS NULL OR league.id>v_cursor) AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3
            AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
                AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
              OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
                AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id))))) INTO v_exists;
      END IF;
    ELSE
      v_start:=COALESCE(v_cursor,v_after);
      IF p_path='daily' THEN
        SELECT EXISTS(SELECT 1 FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_start IS NULL OR league.id>v_start OR (v_after IS NOT NULL AND league.id<=v_after))
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)) INTO v_exists;
      ELSE
        SELECT EXISTS(SELECT 1 FROM public.leagues league
          WHERE (v_start IS NULL OR league.id>v_start OR (v_after IS NOT NULL AND league.id<=v_after))
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3
            AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
                AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
              OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
                AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id))))) INTO v_exists;
      END IF;
    END IF;
    RETURN jsonb_build_object('ids','[]'::jsonb,'more',v_exists);
  END IF;
  IF NOT v_wrapped THEN
    v_start:=COALESCE(v_cursor,v_after);
    IF p_path='daily' THEN
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_start IS NULL OR league.id>v_start)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
        ORDER BY league.id LIMIT v_limit+1) page;
    ELSE
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league
          WHERE (v_start IS NULL OR league.id>v_start)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3
            AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
                AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
              OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
                AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id))))
        ORDER BY league.id LIMIT v_limit+1) page;
    END IF;
    IF cardinality(v_ids)>v_limit THEN
      v_ids:=v_ids[1:v_limit]; v_more:=true;
      SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
      v_cursor:=v_last;
    ELSIF v_after IS NOT NULL THEN
      v_wrapped:=true; v_high:=cardinality(v_ids);
      IF p_path='daily' THEN
        SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_part FROM (
          SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL AND league.id<=v_after
            AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
            AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
          ORDER BY league.id LIMIT GREATEST(1,v_limit-v_high+1)) page;
      ELSE
        SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_part FROM (
          SELECT league.id FROM public.leagues league WHERE league.id<=v_after
            AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3
            AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
                AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
              OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
                AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id))))
          ORDER BY league.id LIMIT GREATEST(1,v_limit-v_high+1)) page;
      END IF;
      v_ids:=v_ids||v_part;
      v_more:=cardinality(v_ids)>v_limit;
      IF v_more THEN v_ids:=v_ids[1:v_limit]; END IF;
      -- Rotated order emits the high segment first, then the low segment, so the resume point is the last
      -- emitted low id when any low id fits; a full high page leaves the low segment unstarted (NULL seek).
      v_low:=LEAST(cardinality(v_part),GREATEST(0,v_limit-v_high));
      IF v_low>0 THEN v_cursor:=v_ids[v_high+v_low];
      ELSIF cardinality(v_part)>0 THEN v_cursor:=NULL; v_more:=true;
      ELSE v_cursor:=NULL;
      END IF;
    ELSE
      IF cardinality(v_ids)>0 THEN
        SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
        v_cursor:=v_last;
      END IF;
    END IF;
  ELSE
    IF p_path='daily' THEN
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_cursor IS NULL OR league.id>v_cursor)
          AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
        ORDER BY league.id LIMIT v_limit+1) page;
    ELSE
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league
          WHERE (v_cursor IS NULL OR league.id>v_cursor)
          AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3
            AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
                AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
              OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
                AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id))))
        ORDER BY league.id LIMIT v_limit+1) page;
    END IF;
    IF cardinality(v_ids)>v_limit THEN
      v_ids:=v_ids[1:v_limit]; v_more:=true;
    END IF;
    IF cardinality(v_ids)>0 THEN
      SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
      v_cursor:=v_last;
    END IF;
  END IF;
  UPDATE private.pick_refresh_runs SET cursor=v_cursor,scan_after=v_after,scan_wrapped=v_wrapped
    WHERE path=p_path AND revision=p_revision;
  IF cardinality(v_ids)>0 THEN
    SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
    INSERT INTO private.pick_refresh_scan_cursors(path,cursor) VALUES(p_path,COALESCE(v_cursor,v_last))
      ON CONFLICT(path) DO UPDATE SET cursor=EXCLUDED.cursor;
  END IF;
  RETURN jsonb_build_object('ids',to_jsonb(COALESCE(v_ids,'{}'::uuid[])),'more',v_more);
END;
$$;
