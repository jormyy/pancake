-- Any membership, season, pick or real-slot change retires that league's coverage evidence until it is re-verified.
CREATE OR REPLACE FUNCTION private.invalidate_pick_refresh_coverage()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    DELETE FROM private.pick_refresh_coverage WHERE league_id IN (SELECT DISTINCT league_id FROM new_rows);
  ELSIF TG_OP='DELETE' THEN
    DELETE FROM private.pick_refresh_coverage WHERE league_id IN (SELECT DISTINCT league_id FROM old_rows);
  ELSE
    DELETE FROM private.pick_refresh_coverage WHERE league_id IN (
      SELECT league_id FROM new_rows UNION SELECT league_id FROM old_rows);
  END IF;
  RETURN NULL;
END;
$$;
