BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS
  public.idx_draft_picks_league_year,
  public.idx_league_members_league,
  public.idx_league_members_user,
  public.idx_lineups_league_week,
  public.idx_matchups_league_season_week,
  public.idx_nominations_draft,
  public.idx_players_nba_team,
  public.idx_roster_players_league_season,
  public.idx_season_weeks_year,
  public.idx_slot_templates_league,
  public.idx_snake_picks_draft,
  public.idx_standings_league_season_id,
  public.idx_transactions_player,
  public.idx_waiver_claims_league_season,
  public.idx_waiver_claims_member,
  public.idx_waiver_priorities_league_season,
  public.idx_weekly_lineups_league_season_id;

CREATE OR REPLACE FUNCTION public.view_claim_editor(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; roster jsonb; ownership jsonb; waivers jsonb; v_player public.players%ROWTYPE; player_json jsonb;
  v_season_id uuid; v_is_current boolean;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  IF p_params->>'playerId' IS NULL THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_player FROM public.players WHERE id = (p_params->>'playerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  v_season_id := (context->>'seasonId')::uuid;
  v_is_current := (context->'season'->>'is_current')::boolean;
  roster := public.view_roster(p_league_id, p_member_id, p_params - 'targetMemberId');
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

CREATE OR REPLACE FUNCTION public.view_draft_room(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE context jsonb; draft public.drafts%ROWTYPE; orders jsonb; budgets jsonb; nominations jsonb; picks jsonb;
  open_nomination jsonb; active_bids jsonb; current_member uuid; prospects jsonb; search_results jsonb; class_year int; class_status jsonb; picked_ids uuid[];
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT * INTO draft FROM public.drafts WHERE id = (p_params->>'draftId')::uuid AND league_id = p_league_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('context', context, 'draft', NULL); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('position', entry.position, 'memberId', entry.member_id,
    'teamName', COALESCE(member.team_name, 'Unknown')) ORDER BY entry.position), '[]') INTO orders
    FROM public.draft_orders entry LEFT JOIN public.league_members member ON member.id = entry.member_id WHERE entry.draft_id = draft.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId', budget.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'),
    'remaining', budget.remaining, 'initialBudget', budget.initial_budget) ORDER BY entry.position), '[]') INTO budgets
    FROM public.draft_budgets budget LEFT JOIN public.league_members member ON member.id = budget.member_id
      LEFT JOIN public.draft_orders entry ON entry.draft_id = budget.draft_id AND entry.member_id = budget.member_id WHERE budget.draft_id = draft.id;
  IF draft.draft_type = 'snake'::public.draft_type THEN
    nominations := '[]'::jsonb;
    open_nomination := NULL;
    active_bids := '[]'::jsonb;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('overallPick', pick.overall_pick, 'round', pick.round, 'pickInRound', pick.pick_in_round,
      'memberId', pick.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'), 'pickedAt', pick.picked_at,
      'skippedAt', pick.skipped_at, 'skipReason', pick.skip_reason, 'timerExpiresAt', pick.timer_expires_at,
      'player', CASE WHEN player.id IS NOT NULL THEN jsonb_build_object('id', player.id, 'displayName', COALESCE(player.display_name, 'Unknown'),
        'nbaTeam', player.nba_team, 'position', player.position, 'nbaId', player.nba_id, 'yearsExp', player.years_exp,
        'careerGames', player.career_regular_season_games, 'injuryStatus', player.injury_status) END,
      'originalMemberId', asset.original_owner_id, 'originalTeamName', original_member.team_name,
      'swap', (SELECT jsonb_build_object('status', swap.status, 'holderMemberId', swap.holder_member_id,
          'holderTeamName', holder.team_name, 'counterpartyMemberId', swap.counterparty_member_id,
          'counterpartyTeamName', counterparty.team_name,
          'side', CASE WHEN swap.holder_overall_pick = pick.overall_pick THEN 'holder' ELSE 'counterparty' END)
        FROM public.draft_pick_swaps swap
        LEFT JOIN public.league_members holder ON holder.id = swap.holder_member_id
        LEFT JOIN public.league_members counterparty ON counterparty.id = swap.counterparty_member_id
        WHERE swap.draft_id = draft.id AND pick.overall_pick IN (swap.holder_overall_pick, swap.counterparty_overall_pick)
        ORDER BY swap.created_at LIMIT 1)) ORDER BY pick.overall_pick), '[]') INTO picks
      FROM public.snake_draft_picks pick LEFT JOIN public.league_members member ON member.id = pick.member_id
        LEFT JOIN public.players player ON player.id = pick.player_id
        LEFT JOIN public.draft_picks asset ON asset.id = pick.draft_pick_id
        LEFT JOIN public.league_members original_member ON original_member.id = asset.original_owner_id
      WHERE pick.draft_id = draft.id;
  ELSE
    picks := '[]'::jsonb;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', nomination.id, 'status', nomination.status,
      'nominatingMemberId', nomination.nominating_member_id, 'currentBidAmount', nomination.current_bid_amount,
      'currentBidderId', nomination.current_bidder_id, 'currentBidToTaxi', nomination.current_bid_to_taxi,
      'countdownExpiresAt', nomination.countdown_expires_at, 'winningMemberId', nomination.winning_member_id,
      'finalPrice', nomination.final_price, 'nominatedAt', nomination.nominated_at, 'nominationOrder', nomination.nomination_order,
      'player', jsonb_build_object('displayName', COALESCE(player.display_name, 'Unknown'), 'nbaTeam', player.nba_team,
        'position', player.position, 'nbaId', player.nba_id, 'yearsExp', player.years_exp,
        'careerGames', player.career_regular_season_games, 'injuryStatus', player.injury_status,
        'age', (SELECT age FROM public.dynasty_rankings WHERE player_id = player.id AND source = 'hashtagbasketball.com' AND age IS NOT NULL ORDER BY fetched_at DESC NULLS LAST LIMIT 1)))
      ORDER BY nomination.nomination_order, nomination.id), '[]') INTO nominations
    FROM (SELECT * FROM public.nominations WHERE draft_id = draft.id ORDER BY nomination_order DESC LIMIT 500) nomination
      LEFT JOIN public.players player ON player.id = nomination.player_id;
    SELECT item INTO open_nomination FROM jsonb_array_elements(nominations) item WHERE item->>'status' = 'open' LIMIT 1;
    IF open_nomination IS NOT NULL THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', bid.id, 'nominationId', bid.nomination_id, 'memberId', bid.member_id,
        'teamName', COALESCE(member.team_name, 'Unknown'), 'amount', bid.amount, 'placedAt', bid.placed_at)
        ORDER BY bid.placed_at DESC, bid.id), '[]') INTO active_bids
      FROM (SELECT * FROM public.bids WHERE nomination_id = (open_nomination->>'id')::uuid ORDER BY placed_at DESC LIMIT 100) bid
        LEFT JOIN public.league_members member ON member.id = bid.member_id;
    ELSE
      active_bids := '[]'::jsonb;
    END IF;
  END IF;
  IF jsonb_array_length(orders) > 0 THEN current_member := (orders->((draft.current_nomination_order - 1) % jsonb_array_length(orders))->>'memberId')::uuid; END IF;
  IF draft.draft_type = 'snake'::public.draft_type THEN
    class_year := private.draft_class_year(draft.id);
    class_status := private.rookie_class_status(class_year) || jsonb_build_object(
      'availableCount', (SELECT count(*) FROM private.rookie_draft_pool(draft.id)));
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', player.id, 'display_name', player.display_name, 'nba_team', player.nba_team,
      'position', player.position, 'nba_id', player.nba_id, 'injury_status', player.injury_status, 'years_exp', player.years_exp,
      'career_regular_season_games', player.career_regular_season_games, 'draft_year', class_year,
      'draft_round', pool.draft_round, 'draft_overall_pick', pool.draft_overall_pick,
      'taxi_eligible', COALESCE(private.taxi_player_eligible(draft.league_id, player.id), false))
      ORDER BY pool.draft_overall_pick, player.id), '[]') INTO prospects
      FROM private.rookie_draft_pool(draft.id) pool JOIN public.players player ON player.id = pool.player_id
     WHERE COALESCE(p_params->>'query', '') = '' OR player.display_name ILIKE '%' || (p_params->>'query') || '%';
  ELSE
    prospects := '[]'::jsonb;
  END IF;
  IF draft.nomination_order_mode IS NULL OR draft.nomination_order_mode = 'alphabetical' THEN
    SELECT array_agg(p.id ORDER BY p.last_name, p.display_name, p.id) INTO picked_ids
      FROM (SELECT p2.id, p2.last_name, p2.display_name
        FROM public.players p2 WHERE NOT EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = draft.id AND player_id = p2.id)
          AND (COALESCE(p_params->>'query', '') = '' OR p2.display_name ILIKE '%' || (p_params->>'query') || '%')
        ORDER BY p2.last_name, p2.display_name, p2.id LIMIT 20) p;
  ELSE
    SELECT array_agg(p.id ORDER BY p.dynasty_rank NULLS LAST, p.last_name, p.display_name, p.id) INTO picked_ids
      FROM (SELECT p2.id, p2.dynasty_rank, p2.last_name, p2.display_name
        FROM public.players p2 WHERE NOT EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = draft.id AND player_id = p2.id)
          AND (COALESCE(p_params->>'query', '') = '' OR p2.display_name ILIKE '%' || (p_params->>'query') || '%')
        ORDER BY p2.dynasty_rank NULLS LAST, p2.last_name, p2.display_name, p2.id LIMIT 20) p;
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(player) || jsonb_build_object('age', (SELECT age FROM public.dynasty_rankings
    WHERE player_id = player.id AND source = 'hashtagbasketball.com' AND age IS NOT NULL ORDER BY fetched_at DESC NULLS LAST LIMIT 1)) ORDER BY player.ordinal), '[]') INTO search_results
    FROM (SELECT p.id, p.display_name, p.nba_team, p.position, p.nba_id, p.injury_status, p.years_exp,
      p.career_regular_season_games, p.dynasty_rank, p.dynasty_rank_source, p.dynasty_rank_fetched_at,
      picked.ordinal
      FROM unnest(picked_ids) WITH ORDINALITY AS picked(id, ordinal)
      JOIN public.players p ON p.id = picked.id) player;
  RETURN jsonb_build_object('context', context, 'draft', jsonb_build_object('id', draft.id, 'leagueId', draft.league_id,
    'leagueSeasonId', draft.league_season_id, 'seasonYear', (SELECT season_year FROM public.league_seasons WHERE id = draft.league_season_id),
    'isCurrentSeason', COALESCE((SELECT is_current FROM public.league_seasons WHERE id = draft.league_season_id), false),
    'status', draft.status, 'draftType', draft.draft_type, 'isMock', draft.is_mock, 'currentNominationOrder', draft.current_nomination_order,
    'nominationOrderMode', draft.nomination_order_mode, 'budgetPerTeam', draft.budget_per_team, 'scheduledAt', draft.scheduled_at,
    'roomName', draft.room_name, 'createdByMemberId', draft.created_by_member_id, 'pickTimerSeconds', draft.pick_timer_seconds,
    'timerExpiryBehavior', draft.timer_expiry_behavior, 'rounds', draft.rounds, 'startedAt', draft.started_at, 'completedAt', draft.completed_at,
    'pauseReason', draft.pause_reason, 'pausedAt', draft.paused_at, 'pausedRemainingSeconds', draft.timer_paused_remaining_seconds),
    'order', orders, 'orders', orders, 'budgets', budgets, 'nominations', nominations, 'openNomination', open_nomination,
    'activeBids', active_bids, 'currentNominatorMemberId', current_member, 'picks', picks,
    'prospects', prospects, 'classStatus', class_status, 'searchResults', search_results,
    'nextPick', (SELECT item FROM jsonb_array_elements(picks) item WHERE item->>'player' IS NULL AND item->>'skippedAt' IS NULL LIMIT 1));
END;
$function$;

COMMIT;
