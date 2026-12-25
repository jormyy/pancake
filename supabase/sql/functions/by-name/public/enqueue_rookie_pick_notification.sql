-- Canonical SQL source for public.enqueue_rookie_pick_notification.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.enqueue_rookie_pick_notification(p_draft_id uuid,p_member_id uuid,p_player_id uuid,p_pick_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='250ms' SET statement_timeout='3s' AS $$
DECLARE
  v_league_id uuid;
  v_draft_league_id uuid;
BEGIN
  SELECT member.league_id INTO v_league_id
  FROM public.league_members member
  WHERE member.id = p_member_id;
  IF v_league_id IS NULL THEN
    RETURN;
  END IF;
  SELECT draft.league_id INTO v_draft_league_id
  FROM public.drafts draft
  WHERE draft.id = p_draft_id;
  IF v_draft_league_id IS NOT NULL AND v_draft_league_id <> v_league_id THEN
    RETURN;
  END IF;
  PERFORM private.enqueue_notifications(jsonb_build_array(jsonb_build_object(
    'dedupe_key','rookie-pick:'||p_pick_id::text||':'||p_member_id::text,
    'member_id',p_member_id,'event_type','rookie_draft_pick','title','Rookie pick made',
    'body','You drafted a player.',
    'data',jsonb_build_object('draftId',p_draft_id,'playerId',p_player_id,'pickId',p_pick_id,'leagueId',v_league_id),
    'category','draft')));
END;
$$;
