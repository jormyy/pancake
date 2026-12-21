-- A publication generation distinguishes a new publication of the same content digest from duplicate delivery.
CREATE OR REPLACE FUNCTION private.pick_source_generation()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')
    FROM private.trade_value_sync_state state WHERE state.id),'');
$$;
