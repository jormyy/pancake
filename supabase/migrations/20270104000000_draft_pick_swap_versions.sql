BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TRIGGER league_version_insert AFTER INSERT ON public.draft_pick_swaps
  REFERENCING NEW TABLE AS version_new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.league_version_capture('draft','league');
CREATE TRIGGER league_version_update AFTER UPDATE ON public.draft_pick_swaps
  REFERENCING OLD TABLE AS version_old_rows NEW TABLE AS version_new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.league_version_capture('draft','league');
CREATE TRIGGER league_version_delete AFTER DELETE ON public.draft_pick_swaps
  REFERENCING OLD TABLE AS version_old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.league_version_capture('draft','league');

COMMIT;
