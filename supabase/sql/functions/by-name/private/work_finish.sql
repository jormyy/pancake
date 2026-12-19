-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_source text; v_selection jsonb; v_revision bigint;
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
    AND v_item.kind='pick-slot-projections' THEN
    UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
      AND run.scan_complete AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.league_id IS NOT NULL AND pending.id<>v_item.id AND pending.status<>'succeeded'
        AND pending.payload->>'day'=run.revision);
  END IF;
  IF v_item.status='succeeded' AND v_item.kind='pick-predictions' AND NOT v_item.pick_continued THEN
    v_source:=v_item.payload->>'sourceVersion';
    IF v_item.league_id IS NOT NULL AND v_source IS NOT NULL AND EXISTS(
      SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=v_source
        AND run.generation=COALESCE(v_item.payload->>'generation','')) THEN
      -- Serialize evidence with eligibility writes through a durable league revision, then verify only at the
      -- terminal transition.
      INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(v_item.league_id,0)
        ON CONFLICT(league_id) DO NOTHING;
      SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
        WHERE league_id=v_item.league_id FOR UPDATE;
      v_selection:=private.pick_source_coverage(v_item.league_id,v_source);
      INSERT INTO private.pick_refresh_coverage(path,revision,generation,league_id,decision,eligibility,
        eligibility_revision,unsupported,verified_at)
      VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,
        CASE WHEN (v_selection->>'total')::int=0 THEN 'ineligible'
          WHEN NOT v_item.pick_unsupported AND (v_selection->>'missing')::int=0 THEN 'priced' ELSE 'unresolved' END,
        v_revision::text,v_revision,v_item.pick_unsupported,now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET decision=EXCLUDED.decision,
        eligibility=EXCLUDED.eligibility,eligibility_revision=EXCLUDED.eligibility_revision,
        unsupported=EXCLUDED.unsupported,verified_at=now();
    END IF;
    -- The terminal transition is the durable point where the once-only source barrier is checked, so the
    -- parent and the final child cannot both see the other as unfinished and skip the release.
    IF v_source IS NOT NULL THEN
      PERFORM private.release_pick_prediction_refresh(v_source,false);
    END IF;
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
