-- Canonical SQL source for public.view_picks.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_picks(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; picks jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', pick.id, 'seasonYear', pick.season_year, 'round', pick.round,
    'isUsed', pick.is_used, 'originalOwnerMemberId', pick.original_owner_id, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
    'currentOwnerMemberId', pick.current_owner_id, 'currentTeamName', COALESCE(owner.team_name, 'Unknown'),
    'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) ORDER BY pick.season_year, pick.round, pick.id), '[]')
  INTO picks FROM public.draft_picks pick LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    LEFT JOIN public.league_members owner ON owner.id = pick.current_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
  WHERE pick.league_id = p_league_id AND NOT pick.is_used
    AND pick.season_year BETWEEN (context->'season'->>'season_year')::int - 1
      AND (context->'season'->>'season_year')::int + (context->'league'->>'future_pick_years')::int - 1
    AND (p_params->>'targetMemberId' IS NULL OR pick.current_owner_id = (p_params->>'targetMemberId')::uuid);
  RETURN jsonb_build_object('context', context, 'picks', picks);
END;
$$;
