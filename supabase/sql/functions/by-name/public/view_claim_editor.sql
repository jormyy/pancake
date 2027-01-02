-- Canonical SQL source for public.view_claim_editor.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_claim_editor(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; roster jsonb; ownership jsonb; waivers jsonb; v_player public.players%ROWTYPE; player_json jsonb;
  v_season_id uuid; v_is_current boolean;
BEGIN
  -- view_roster authorizes the reader and returns the context this screen needs.
  roster := public.view_roster(p_league_id, p_member_id, p_params - 'targetMemberId' - 'inventoryOnly' - 'section');
  context := roster->'context';
  IF p_params->>'playerId' IS NULL THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_player FROM public.players WHERE id = (p_params->>'playerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  v_season_id := (context->>'seasonId')::uuid;
  v_is_current := (context->'season'->>'is_current')::boolean;
  SELECT jsonb_set(roster, '{roster}', COALESCE(jsonb_agg(row_data || jsonb_build_object('assetLocks',
    COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(row_data->'assetLocks') lock
      WHERE lock->>'sourceKind'<>'claim' OR lock->>'sourceId' IS DISTINCT FROM p_params->>'claimId'), '[]'::jsonb))), '[]'::jsonb))
    INTO roster FROM jsonb_array_elements(roster->'roster') row_data;
  SELECT COALESCE(jsonb_object_agg(r.player_id::text, jsonb_build_object('teamName', COALESCE(m.team_name, 'Team'),
    'memberId', r.member_id, 'isOnIR', r.is_on_ir, 'isOnTaxi', r.is_on_taxi)), '{}') INTO ownership
    FROM public.roster_players r JOIN public.league_members m ON m.id = r.member_id
    WHERE r.league_id = p_league_id AND r.league_season_id = v_season_id;
  SELECT COALESCE(jsonb_object_agg(player_id::text, clears_at), '{}') INTO waivers FROM (
    SELECT player_id, max(clears_at) AS clears_at FROM public.waiver_wire_log WHERE league_id = p_league_id
      AND league_season_id = v_season_id AND cleared_at IS NULL AND clears_at > now()
      AND v_is_current GROUP BY player_id) logs;
  player_json := to_jsonb(v_player) || jsonb_build_object(
    'display_name', COALESCE(v_player.display_name, concat_ws(' ', v_player.first_name, v_player.last_name)),
    'five_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id = v_player.id
      AND ranking.source = 'hashtagbasketball.com' ORDER BY ranking.fetched_at DESC, ranking.source_rank, ranking.id LIMIT 1),
    'three_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id = v_player.id
      AND ranking.source = 'hashtagbasketball.com/points-3' ORDER BY ranking.fetched_at DESC, ranking.source_rank, ranking.id LIMIT 1));
  RETURN jsonb_build_object('context', context, 'player', player_json, 'roster', roster->'roster',
    'claims', roster->'claims', 'transactionState', roster->'transactionState', 'waiverPriority', roster->'waiverPriority',
    'waiverClearsAt', waivers, 'ownedMap', ownership, 'slotPlan', roster->'slotPlan',
    'priority', roster->'waiverPriority', 'clearsAt', waivers->(p_params->>'playerId'),
    'taxiExitIds', roster->'taxiExitPlayerIds', 'members', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', member.id, 'user_id', member.user_id, 'team_name', member.team_name, 'role', member.role))
      FROM public.league_members member WHERE member.league_id = p_league_id), '[]'));
END;
$$;
