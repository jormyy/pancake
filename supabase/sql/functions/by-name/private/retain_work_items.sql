-- Canonical SQL source for private.retain_work_items.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.retain_work_items(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.id FROM private.work_items r WHERE (r.status='succeeded' AND r.completed_at<p_now-interval '7 days')
      OR (r.status='dead' AND r.completed_at<p_now-interval '90 days')
    ORDER BY r.completed_at,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.work_items r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  -- One daily retention pass must not starve coordinators, history or ordinary terminal work when more than a
  -- full batch is eligible; queue one bounded follow-up run instead of raising the shared 5,000-row allowance.
  IF v_count>=5000
    AND EXISTS(SELECT 1 FROM private.work_items r WHERE (r.status='succeeded' AND r.completed_at<p_now-interval '7 days')
      OR (r.status='dead' AND r.completed_at<p_now-interval '90 days'))
    AND NOT EXISTS(SELECT 1 FROM private.work_items r WHERE r.kind='retention-prune'
      AND r.status IN ('pending','running','failed') AND r.payload->>'followup'='true') THEN
    PERFORM private.work_enqueue('retention-prune','retention-followup:'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),
      clock_timestamp()+interval '10 minutes',jsonb_build_object('followup',true,'queuedAt',clock_timestamp()));
  END IF;
  RETURN jsonb_build_object('private.work_items',v_count);
END;
$$;
