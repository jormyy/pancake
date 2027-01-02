-- Canonical SQL source for public.view_claims.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_claims(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  RETURN jsonb_build_object('context', context, 'claims',
    private.view_claim_rows(p_league_id, p_member_id, (context->>'seasonId')::uuid, (context->'season'->>'is_current')::boolean));
END;
$$;
