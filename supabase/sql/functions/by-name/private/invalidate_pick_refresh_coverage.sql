-- Any membership, season, draft, pick or real-slot change advances that league's durable revision and retires its
-- coverage evidence until it is re-verified. Slot rows resolve their league through the affected draft or pick,
-- never through an unqualified outer column.
CREATE OR REPLACE FUNCTION private.invalidate_pick_refresh_coverage()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_leagues uuid[];
BEGIN
  -- The atomic pricing saves set this flag while writing only derived draft-pick columns; those outputs are not pricing inputs.
  IF TG_TABLE_NAME='draft_picks' AND TG_OP='UPDATE'
    AND NULLIF(current_setting('pancake.pick_slot_refresh',true),'') IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='snake_draft_picks' THEN
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM public.draft_picks pick JOIN public.leagues league ON league.id=pick.league_id
          WHERE pick.id IN (SELECT nr.draft_pick_id FROM new_rows nr WHERE nr.draft_pick_id IS NOT NULL)
        UNION
        SELECT league.id AS league_id FROM public.drafts draft JOIN public.leagues league ON league.id=draft.league_id
          WHERE draft.id IN (SELECT nr.draft_id FROM new_rows nr)
      ) affected;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM public.draft_picks pick JOIN public.leagues league ON league.id=pick.league_id
          WHERE pick.id IN (SELECT old_row.draft_pick_id FROM old_rows old_row WHERE old_row.draft_pick_id IS NOT NULL)
        UNION
        SELECT league.id AS league_id FROM public.drafts draft JOIN public.leagues league ON league.id=draft.league_id
          WHERE draft.id IN (SELECT old_row.draft_id FROM old_rows old_row)
      ) affected;
    ELSE
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM public.draft_picks pick JOIN public.leagues league ON league.id=pick.league_id
          WHERE pick.id IN (
            SELECT nr.draft_pick_id FROM new_rows nr WHERE nr.draft_pick_id IS NOT NULL
            UNION SELECT old_row.draft_pick_id FROM old_rows old_row WHERE old_row.draft_pick_id IS NOT NULL)
        UNION
        SELECT league.id AS league_id FROM public.drafts draft JOIN public.leagues league ON league.id=draft.league_id
          WHERE draft.id IN (
            SELECT nr.draft_id FROM new_rows nr UNION SELECT old_row.draft_id FROM old_rows old_row)
      ) affected;
    END IF;
  ELSIF TG_TABLE_NAME IN ('draft_picks','drafts','league_members','league_seasons') THEN
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT nr.league_id) INTO v_leagues FROM new_rows nr WHERE nr.league_id IS NOT NULL;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT old_row.league_id) INTO v_leagues FROM old_rows old_row WHERE old_row.league_id IS NOT NULL;
    ELSE
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT nr.league_id FROM new_rows nr WHERE nr.league_id IS NOT NULL
        UNION SELECT old_row.league_id FROM old_rows old_row WHERE old_row.league_id IS NOT NULL) affected;
    END IF;
  END IF;
  IF v_leagues IS NOT NULL AND cardinality(v_leagues)>0 THEN
    -- Cascading parent deletion can also remove these evidence rows without a parent league left to revise.
    DELETE FROM private.pick_refresh_coverage coverage WHERE coverage.league_id=ANY(v_leagues);
    INSERT INTO private.pick_refresh_league_revisions(league_id,revision)
      SELECT league.id,1 FROM public.leagues league WHERE league.id=ANY(v_leagues)
      ON CONFLICT(league_id) DO UPDATE SET revision=private.pick_refresh_league_revisions.revision+1;
  END IF;
  RETURN NULL;
END;
$$;
