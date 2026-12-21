-- Effective pricing bands digest shared by saves, completion and recovery, independent of caller claims.
CREATE OR REPLACE FUNCTION private.pick_band_digest(p_league_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
  FROM private.pick_dynasty_values(p_league_id);
$$;
