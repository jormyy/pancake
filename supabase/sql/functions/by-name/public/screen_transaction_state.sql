-- Canonical SQL source for public.screen_transaction_state.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.screen_transaction_state(p_league_id uuid, p_member_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('leagueSeasonId', state.league_season_id, 'weekNumber', state.week_number,
    'weeklyAddLimit', state.weekly_add_limit, 'weeklyAddCount', state.weekly_add_count, 'waiverMode', state.waiver_mode,
    'faabStartingBudget', state.faab_starting_budget, 'faabBalance', state.faab_balance, 'addLimitResetsAt', state.add_limit_resets_at,
    'addLimitMessage', state.add_limit_message, 'addLimitResetsLabel', state.add_limit_resets_label)
    FROM public.get_member_transaction_state(p_member_id, p_league_id) state;
$$;
