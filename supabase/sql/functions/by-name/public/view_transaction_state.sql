-- Canonical SQL source for public.view_transaction_state.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_transaction_state(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM public.view_context(p_league_id, p_member_id, p_params);
  RETURN public.screen_transaction_state(p_league_id, p_member_id);
END;
$$;
