CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid)
RETURNS TABLE(trade_id uuid,input_version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT input.trade_id,input.input_version FROM private.trade_revaluation_input_versions(p_league_id,NULL::uuid,NULL::uuid,NULL::integer) input;
$$;
