-- Canonical SQL source for private.ensure_lineup_refill_queued.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.ensure_lineup_refill_queued()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_due timestamptz;
  v_job record;
BEGIN
  -- A parent retry can finish empty before its abandoned child times out.
  SELECT min(greatest(now() + interval '15 seconds', claimed_at + interval '10 minutes'))
    INTO v_due FROM private.lineup_refill_requests;
  IF v_due IS NULL THEN RETURN; END IF;

  -- Only depend on a wakeup the dispatcher cannot consume before this request commits.
  SELECT id, status, due_at INTO v_job FROM private.work_items
   WHERE kind = 'lineup-refill' AND status IN ('pending', 'failed')
   ORDER BY due_at, id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    IF v_job.status = 'pending' AND v_job.due_at > v_due THEN
      UPDATE private.work_items SET due_at = v_due WHERE id = v_job.id;
    END IF;
    RETURN;
  END IF;
  PERFORM private.work_enqueue('lineup-refill', gen_random_uuid()::text, v_due,
    jsonb_build_object('mode', 'roster_refill', 'queuedAt', clock_timestamp()));
END;
$$;
