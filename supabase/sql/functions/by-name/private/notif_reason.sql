-- Canonical SQL source for private.notif_reason.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.notif_reason(p_reason text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_reason,'')) = '' THEN NULL
    WHEN lower(split_part(btrim(p_reason),' ',1)) IN ('a','an','another','the','this','that','your','you','only','not','no','invalid','player','players','roster','drop','claimed','claim','waiver','waivers','lineup','every','each','cannot','could','failed','unknown','too','pending','current','league','trade','taxi','draft','selected')
      THEN lower(left(btrim(p_reason),1)) || substr(btrim(p_reason),2)
    ELSE p_reason
  END;
$$;
