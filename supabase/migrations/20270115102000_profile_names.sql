BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.save_profile_names_atomic(p_display_name text, p_member_id uuid DEFAULT NULL, p_team_name text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  context jsonb;
  actor uuid := auth.uid();
BEGIN
  context := private.request_begin('public.save_profile_names_atomic', jsonb_build_array(p_display_name, p_member_id, p_team_name));
  IF (context->>'replay')::boolean THEN RETURN; END IF;
  IF actor IS NULL THEN RAISE EXCEPTION 'Authentication required.' USING ERRCODE='42501'; END IF;
  IF p_display_name IS NULL OR p_display_name !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'Display name cannot be empty.' USING ERRCODE='22023';
  END IF;
  -- The team write locks one league's row here and the display name locks every league's row at commit.
  -- Taking them all first, in one order, keeps two people who share leagues from waiting on each other.
  PERFORM 1 FROM private.screen_refresh_queue queued WHERE queued.league_id IN (SELECT member.league_id FROM public.league_members member WHERE member.user_id=actor)
    ORDER BY queued.league_id,queued.league_season_id FOR NO KEY UPDATE;
  UPDATE public.profiles SET display_name=p_display_name WHERE id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile required.' USING ERRCODE='42501'; END IF;
  IF p_member_id IS NOT NULL THEN
    UPDATE public.league_members SET team_name=p_team_name WHERE id=p_member_id AND user_id=actor;
    IF NOT FOUND THEN RAISE EXCEPTION 'Team membership required.' USING ERRCODE='42501'; END IF;
  END IF;
  PERFORM private.request_finish(context,'null'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.save_profile_names_atomic(text,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_profile_names_atomic(text,uuid,text) TO authenticated;

COMMIT;
