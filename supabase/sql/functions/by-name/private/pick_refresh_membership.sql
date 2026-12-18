-- Canonical SQL source for private.pick_refresh_membership.
-- This digest fences both the team roster and projection/pricing pick snapshots, including trades and real draft slots.
-- Mock draft slots never participate, matching the two compact readers.

CREATE OR REPLACE FUNCTION private.pick_refresh_membership(p_league_id uuid)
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
    WHERE pick.league_id=p_league_id AND (NOT pick.is_used OR slot.pick_in_round IS NOT NULL))
  );
$$;
