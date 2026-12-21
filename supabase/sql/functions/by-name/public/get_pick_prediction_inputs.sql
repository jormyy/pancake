-- Canonical SQL source for public.get_pick_prediction_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_prediction_inputs(p_league_id uuid, p_scope text DEFAULT 'all')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_scope=>p_scope);
$$;
