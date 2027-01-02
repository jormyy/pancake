-- Canonical SQL source for private.retain_dynasty_news.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.retain_dynasty_news(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.id FROM public.dynasty_news r WHERE r.published_at<p_now-interval '90 days'
      -- The offseason publishes little, so the newest 200 stay whatever their age.
      AND r.id NOT IN (SELECT n.id FROM public.dynasty_news n ORDER BY n.published_at DESC,n.id DESC LIMIT 200)
    ORDER BY r.published_at,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM public.dynasty_news r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('public.dynasty_news',v_count);
END;
$$;
