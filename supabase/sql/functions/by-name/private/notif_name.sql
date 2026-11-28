-- Canonical SQL source for private.notif_name.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.notif_name(p_value text, p_fallback text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_value,'')) = '' THEN p_fallback
    WHEN length(btrim(p_value)) > 24 THEN left(btrim(p_value),24) || '…'
    ELSE btrim(p_value)
  END;
$$;
