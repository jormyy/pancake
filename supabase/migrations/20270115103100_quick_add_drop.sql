BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.drop_player_atomic(
  p_roster_player_id uuid, p_league_id uuid, p_member_id uuid, p_player_id uuid, p_drop_source text,
  p_activate_roster_player_id uuid DEFAULT NULL, p_activate_player_id uuid DEFAULT NULL, p_activate_source text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_request jsonb;
  v_draft uuid;
  v_season uuid;
  v_limit integer;
BEGIN
  v_request := private.request_begin('public.drop_player_atomic', jsonb_build_array(
    p_roster_player_id,p_league_id,p_member_id,p_player_id,p_drop_source,
    p_activate_roster_player_id,p_activate_player_id,p_activate_source));
  IF (v_request->>'replay')::boolean THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM public.league_members
      WHERE id=p_member_id AND league_id=p_league_id AND user_id=auth.uid()) THEN
    RAISE EXCEPTION 'Not authorized to modify this roster.' USING ERRCODE='42501';
  END IF;
  IF num_nonnulls(p_activate_roster_player_id,p_activate_player_id,p_activate_source) NOT IN (0,3)
     OR p_activate_source NOT IN ('ir','taxi') OR p_drop_source NOT IN ('active','ir','taxi') OR p_drop_source IS NULL THEN
    RAISE EXCEPTION 'Invalid roster resolution.' USING ERRCODE='22023';
  END IF;

  -- Match the draft, member, player and row lock order of the writes below. The roster
  -- can change while a confirmed request waits in the client queue or for these locks.
  SELECT draft.id INTO v_draft FROM public.drafts draft
    JOIN public.league_seasons season ON season.id=draft.league_season_id AND season.is_current
    JOIN public.leagues league ON league.id=draft.league_id AND league.status='drafting'
    WHERE draft.league_id=p_league_id AND draft.draft_type='snake' AND NOT draft.is_mock
      AND draft.status IN ('completed','cancelled') ORDER BY draft.created_at DESC LIMIT 1;
  PERFORM private.lock_roster_scope(p_league_id,ARRAY[p_member_id],ARRAY[p_player_id,p_activate_player_id],v_draft);
  IF v_draft IS NOT NULL THEN PERFORM FROM public.drafts WHERE id=v_draft FOR UPDATE; END IF;
  PERFORM FROM public.roster_players WHERE league_id=p_league_id AND member_id=p_member_id
    AND id IN (p_roster_player_id,p_activate_roster_player_id) ORDER BY id FOR UPDATE;
  SELECT COALESCE(roster_size,20) INTO v_limit FROM public.leagues WHERE id=p_league_id FOR UPDATE;
  SELECT id INTO v_season FROM public.league_seasons WHERE league_id=p_league_id AND is_current FOR UPDATE;

  -- A superseded decision is a completed no-op. A retry must not turn it into a drop
  -- if the roster fills up again after the first reply was lost.
  <<resolution>>
  BEGIN
    IF NOT EXISTS (SELECT FROM public.roster_players WHERE league_id=p_league_id AND league_season_id=v_season
        AND member_id=p_member_id AND id=p_roster_player_id AND player_id=p_player_id
        AND is_on_ir=(p_drop_source='ir') AND is_on_taxi=(p_drop_source='taxi')) THEN EXIT resolution; END IF;
    IF p_activate_roster_player_id IS NOT NULL THEN
      IF p_drop_source<>'active' OR NOT EXISTS (SELECT FROM public.roster_players
          WHERE league_id=p_league_id AND league_season_id=v_season AND member_id=p_member_id
            AND id=p_activate_roster_player_id AND player_id=p_activate_player_id)
         OR (SELECT count(*) FROM public.roster_players WHERE league_id=p_league_id AND league_season_id=v_season
            AND member_id=p_member_id AND NOT is_on_ir AND NOT is_on_taxi) < v_limit THEN EXIT resolution; END IF;
    END IF;
    IF p_activate_player_id IS NOT NULL OR p_drop_source<>'active' THEN
      PERFORM FROM public.players WHERE id=COALESCE(p_activate_player_id,p_player_id) FOR SHARE;
      IF NOT EXISTS (SELECT FROM private.roster_problems(p_league_id,v_season,p_member_id)
          WHERE kind=COALESCE(p_activate_source,p_drop_source)
            AND roster_player_id=COALESCE(p_activate_roster_player_id,p_roster_player_id)) THEN
        EXIT resolution;
      END IF;
    ELSIF NOT EXISTS (SELECT FROM private.roster_problems(p_league_id,v_season,p_member_id)
        WHERE kind='active_limit') THEN
      EXIT resolution;
    END IF;
    IF p_activate_roster_player_id IS NULL THEN
      PERFORM public.drop_player_atomic(p_roster_player_id,v_season);
    ELSE
      PERFORM public.activate_roster_player_with_overflow_atomic(p_activate_roster_player_id,p_activate_source,p_roster_player_id,'drop');
    END IF;
  END resolution;
  PERFORM private.request_finish(v_request,'null'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.drop_player_atomic(uuid,uuid,uuid,uuid,text,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.drop_player_atomic(uuid,uuid,uuid,uuid,text,uuid,uuid,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
