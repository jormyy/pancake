-- Apps that call this function save the names through the older separate writes once it is gone.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION public.save_profile_names_atomic(text,uuid,text);

COMMIT;
