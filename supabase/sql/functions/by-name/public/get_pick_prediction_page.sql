-- One indexed page of used picks with real slots. The released reader remains available for old workers.
-- History pages include used picks whose real slot was removed so cleanup can clear obsolete prices.
CREATE OR REPLACE FUNCTION public.get_pick_prediction_page(p_league_id uuid,p_after uuid DEFAULT NULL,p_limit integer DEFAULT 128)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_after,p_limit,'history');
$$;
