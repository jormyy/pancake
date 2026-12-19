-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE;
BEGIN
  UPDATE private.work_items SET
    status=CASE WHEN p_error IS NULL THEN 'succeeded'
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN 'failed'
      WHEN attempts>=3 THEN 'dead' ELSE 'failed' END,
    due_at=CASE WHEN p_error IS NULL THEN due_at
      WHEN kind='pre-tipoff-policy' THEN now()+interval '5 seconds'
      ELSE now()+make_interval(secs=>least(900,60*power(2,greatest(attempts-1,0))::int)) END,
    completed_at=CASE WHEN p_error IS NULL THEN now()
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN NULL
      WHEN attempts>=3 THEN now() ELSE NULL END,
    last_error=left(p_error,4000),lease_until=NULL,lease_token=NULL
  WHERE id=p_id AND status='running' AND lease_token=p_token AND lease_until>now()
  RETURNING * INTO v_item;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL
    AND v_item.kind IN ('pick-slot-projections','pick-predictions') THEN
    UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
      WHERE run.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
      AND run.scan_complete AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.league_id IS NOT NULL AND pending.id<>v_item.id AND pending.status<>'succeeded'
        AND pending.payload->>CASE WHEN v_item.kind='pick-slot-projections' THEN 'day' ELSE 'sourceVersion' END=run.revision);
  END IF;
  IF v_item.status IN ('succeeded','dead') THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.'||v_item.status,
      v_item.kind||CASE WHEN p_error IS NULL THEN ' completed' ELSE ' failed after three attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,'error',p_error));
  END IF;
  RETURN true;
END;
$$;
