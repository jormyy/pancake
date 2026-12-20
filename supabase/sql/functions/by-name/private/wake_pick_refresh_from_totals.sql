-- Season totals drive replacement-player averages and therefore the dynasty pick value floor. Statements that
-- change them wake drained open pick runs; an active league unit rechecks its own band basis on save.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_from_totals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.wake_pick_refresh_recheck();
  RETURN NULL;
END;
$$;
