BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DROP FUNCTION public.drop_player_atomic(uuid,uuid,uuid,uuid,text,uuid,uuid,text);
NOTIFY pgrst, 'reload schema';
COMMIT;
