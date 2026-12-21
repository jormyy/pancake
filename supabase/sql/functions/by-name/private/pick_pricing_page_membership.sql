-- Page-scoped membership guard for historical repricing: the league's roster, this page's picks and the league's
-- slot-refresh revision. It bounds the slot lookup to the page instead of every pick in the league.
CREATE OR REPLACE FUNCTION private.pick_pricing_page_membership(p_league_id uuid,p_pick_ids uuid[])
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT md5(
    (SELECT COALESCE(string_agg(member.id::text,',' ORDER BY member.id),'')
      FROM public.league_members member WHERE member.league_id=p_league_id)
    || '|' ||
    (SELECT COALESCE(string_agg(concat_ws(':',pick.id,pick.season_year,pick.round,pick.original_owner_id,
      pick.current_owner_id,pick.is_used,slot.pick_in_round),',' ORDER BY pick.id),'')
    FROM public.draft_picks pick
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
      WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) slot ON true
    WHERE pick.league_id=p_league_id AND pick.id=ANY(p_pick_ids))
    || '|' || COALESCE((SELECT mark.revision::text FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id),'0')
  );
$$;
