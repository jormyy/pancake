-- Canonical SQL source for public.view_league.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_league(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE result jsonb; draft public.drafts%ROWTYPE; active_draft jsonb;
BEGIN
  CASE COALESCE(p_params->>'tab', 'results')
    WHEN 'results' THEN result := public.view_standings(p_league_id, p_member_id, p_params);
    WHEN 'seasons' THEN RETURN public.view_league_history(p_league_id, p_member_id, p_params);
    WHEN 'history' THEN result := public.view_activity(p_league_id, p_member_id, p_params);
    WHEN 'picks' THEN result := public.view_picks(p_league_id, p_member_id, p_params);
    WHEN 'draftBoard' THEN result := public.view_picks(p_league_id, p_member_id, p_params);
    WHEN 'settings' THEN result := public.view_settings(p_league_id, p_member_id, p_params);
    WHEN 'draft' THEN result := public.view_draft_rooms(p_league_id, p_member_id, p_params);
    WHEN 'mockRooms' THEN result := public.view_draft_rooms(p_league_id, p_member_id, p_params);
    ELSE RAISE EXCEPTION 'Unknown league tab.' USING ERRCODE = '22023';
  END CASE;
  SELECT * INTO draft FROM public.drafts WHERE league_id = p_league_id AND NOT is_mock
    AND league_season_id = (result->'context'->>'seasonId')::uuid
    AND (status IN ('pending', 'in_progress', 'paused') OR (draft_type = 'snake' AND status IN ('completed', 'cancelled')))
    ORDER BY CASE WHEN status IN ('in_progress', 'paused') THEN 0 WHEN status = 'pending' THEN 1 ELSE 2 END, created_at DESC LIMIT 1;
  IF FOUND THEN
    SELECT jsonb_build_object('id', draft.id, 'leagueId', draft.league_id,
      'leagueSeasonId', draft.league_season_id, 'seasonYear', s.season_year,
      'isCurrentSeason', COALESCE(s.is_current, false),
      'status', draft.status, 'draftType', draft.draft_type, 'isMock', draft.is_mock, 'currentNominationOrder', draft.current_nomination_order,
      'nominationOrderMode', draft.nomination_order_mode, 'budgetPerTeam', draft.budget_per_team, 'scheduledAt', draft.scheduled_at,
      'roomName', draft.room_name, 'createdByMemberId', draft.created_by_member_id, 'pickTimerSeconds', draft.pick_timer_seconds,
      'timerExpiryBehavior', draft.timer_expiry_behavior, 'rounds', draft.rounds, 'startedAt', draft.started_at, 'completedAt', draft.completed_at,
      'pauseReason', draft.pause_reason, 'pausedAt', draft.paused_at, 'pausedRemainingSeconds', draft.timer_paused_remaining_seconds)
    INTO active_draft
    FROM (SELECT season_year, is_current FROM public.league_seasons WHERE id = draft.league_season_id) s;
    IF active_draft IS NULL THEN
      active_draft := jsonb_build_object('id', draft.id, 'leagueId', draft.league_id,
        'leagueSeasonId', draft.league_season_id, 'seasonYear', NULL, 'isCurrentSeason', false,
        'status', draft.status, 'draftType', draft.draft_type, 'isMock', draft.is_mock, 'currentNominationOrder', draft.current_nomination_order,
        'nominationOrderMode', draft.nomination_order_mode, 'budgetPerTeam', draft.budget_per_team, 'scheduledAt', draft.scheduled_at,
        'roomName', draft.room_name, 'createdByMemberId', draft.created_by_member_id, 'pickTimerSeconds', draft.pick_timer_seconds,
        'timerExpiryBehavior', draft.timer_expiry_behavior, 'rounds', draft.rounds, 'startedAt', draft.started_at, 'completedAt', draft.completed_at,
        'pauseReason', draft.pause_reason, 'pausedAt', draft.paused_at, 'pausedRemainingSeconds', draft.timer_paused_remaining_seconds);
    END IF;
  END IF;
  RETURN result || jsonb_build_object('activeDraft', active_draft);
END;
$$;
