-- Attach one small due unit to the caller's existing lease. Coordinators and large leagues never join a batch.
-- The child keeps a null invocation key: the parent's key is unique, and the shared token identifies this attempt.
CREATE OR REPLACE FUNCTION public.claim_pick_work_batch(p_work_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
  v_progress private.pick_refresh_league_progress%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM private.worker_controls control WHERE control.id
    AND (control.paused OR control.scheduler_level<>'normal')) THEN RETURN NULL; END IF;
  -- Serialize with both admission paths (the dispatcher lock then work_claim's lock) without waiting on them.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('public.dispatch_work',0)) THEN RETURN NULL; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN NULL; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF NOT FOUND OR parent.league_id IS NULL
    OR (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=parent.league_id)>1000
    OR EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind IN ('pick-slot-projections','pick-predictions','pick-source-completion')
      AND running.status='running' AND running.lease_until>clock_timestamp() AND running.id<>parent.id
      AND running.lease_token IS DISTINCT FROM parent.lease_token)
    OR (SELECT count(DISTINCT lease_token) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp()
      AND running.id<>parent.id AND running.kind NOT IN ('pick-slot-projections','pick-predictions','pick-source-completion'))>0
    OR (SELECT count(DISTINCT lease_token) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp())>=4
    THEN RETURN NULL; END IF;
  SELECT candidate.* INTO item FROM private.work_items candidate
    JOIN private.work_kinds candidate_kind ON candidate_kind.kind=candidate.kind AND candidate_kind.retired_at IS NULL
    WHERE candidate.kind IN ('pick-slot-projections','pick-predictions') AND candidate.league_id IS NOT NULL
      AND candidate.status IN ('pending','failed') AND candidate.due_at<=clock_timestamp()
      AND (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=candidate.league_id)<=1000
      AND (candidate.kind<>'pick-predictions' OR (COALESCE(candidate.payload->>'generation','')=private.pick_source_generation()
        AND candidate.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)))
    ORDER BY candidate_kind.last_claimed_at NULLS FIRST,candidate.due_at,candidate.id
    LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE private.work_items target SET status='running',attempts=target.attempts+1,
    lease_token=parent.lease_token,lease_until=parent.lease_until,invocation_key=NULL,pick_metrics_attempt=NULL,
    pick_unsupported=false,pick_continued=false,pick_saved=false,
    payload=CASE WHEN parent.invocation_key IS NOT NULL THEN target.payload||jsonb_build_object('ownerInvocation',parent.invocation_key) ELSE target.payload-'ownerInvocation' END
    WHERE target.id=item.id AND target.status IN ('pending','failed') RETURNING * INTO item;
  UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=item.kind;
  -- Attached children resume from the durable progress record, not the queued payload's old stage or cursor.
  SELECT progress.* INTO v_progress FROM private.pick_refresh_league_progress progress
    WHERE progress.league_id=item.league_id
      AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  IF FOUND THEN
    item.payload:=item.payload-'historyAfter';
    IF v_progress.stage='history' AND v_progress.source_version IS NOT NULL THEN
      item.payload:=item.payload||jsonb_build_object('historyStage','history','sourceVersion',v_progress.source_version);
      IF v_progress.stage_cursor IS NOT NULL AND v_progress.stage_cursor<>'00000000-0000-0000-0000-000000000000'::uuid THEN
        item.payload:=item.payload||jsonb_build_object('historyAfter',v_progress.stage_cursor);
      END IF;
    ELSE
      IF v_progress.source_version IS NOT NULL THEN
        item.payload:=(item.payload-'sourceVersion')||jsonb_build_object('historyStage','current','sourceVersion',v_progress.source_version);
      ELSE
        item.payload:=item.payload||jsonb_build_object('historyStage','current');
      END IF;
    END IF;
    UPDATE private.work_items SET payload=item.payload WHERE id=item.id;
  END IF;
  RETURN to_jsonb(item);
END;
$$;
