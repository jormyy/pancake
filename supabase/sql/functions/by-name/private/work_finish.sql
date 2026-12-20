-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_progress private.pick_refresh_league_progress%ROWTYPE; v_scope bigint; v_attempt integer; v_source text; v_selection jsonb; v_revision bigint; v_priced boolean:=false; v_band_basis text; v_saved boolean:=false; v_revision_ok boolean:=false; v_clean boolean:=true; v_cleanup boolean:=false; v_state jsonb; v_decision text;
  v_target record; v_try integer; v_orphan record; v_headers text; v_superseded boolean; v_queued bigint; v_scan_exhausted boolean:=false;
BEGIN
  -- Source barrier mutations take the publication state before any work item, matching admission/save order.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_id
    AND (item.kind IN ('pick-predictions','pick-source-completion')
      OR (item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true')))
    OR EXISTS(SELECT 1 FROM private.work_items child JOIN private.work_items owner ON owner.id=p_id
      WHERE child.lease_token=owner.lease_token AND child.id<>owner.id AND child.status='running'
        AND child.invocation_key IS NULL AND owner.invocation_key IS NOT NULL
        AND (child.kind IN ('pick-predictions','pick-source-completion')
          OR (child.kind='trade-revaluation-scan' AND child.payload->>'sourcePublication'='true'))) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  END IF;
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
  IF v_item.kind='trade-revaluation-scan' AND p_error LIKE 'trade-revaluation-scan-exhausted:%' THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),last_error=left(p_error,4000)
      WHERE id=v_item.id;
    v_item.status:='dead'; v_scan_exhausted:=true;
    INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
      VALUES('trade-revaluation-scan','failed',now(),now(),0,left(p_error,4000));
    IF v_item.payload->>'sourcePublication'='true' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
      UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),
        alert_notified_at=CASE WHEN run.alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
    END IF;
  END IF;
  IF v_item.kind='trade-revaluation-scan' AND COALESCE((v_item.payload->>'scanExhausted')::boolean,false)
    AND v_item.payload->>'scanExhaustedSeason'=v_item.payload->>'seasonId'
    AND COALESCE((v_item.payload->>'scanExhaustedAttempt')::integer,-1)=v_item.attempts
    AND v_item.payload->>'scanExhaustedLease'=p_token::text
    AND v_item.status IN ('succeeded','failed','dead') THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error=COALESCE(NULLIF(v_item.payload->>'last_error',''),'Trade revaluation scan retry capacity is exhausted')
      WHERE id=v_item.id;
    v_item.status:='dead'; v_scan_exhausted:=true;
  END IF;
  -- A keyed owner finishing ends its invocation: attached unkeyed children sharing its token cannot later run
  -- headerless against a lease whose owner is gone. Finish each through the ordinary failure path so it keeps
  -- the three-attempt limit and backoff, records its outcome and, when exhausted, reconciles source coverage.
  IF v_item.invocation_key IS NOT NULL AND p_token IS NOT NULL THEN
    v_headers:=current_setting('request.headers',true);
    -- The attached child no longer has a running keyed owner; authenticate its lost attempt as the lease itself,
    -- then restore request headers for the rest of the finish.
    PERFORM set_config('request.headers','',true);
    FOR v_orphan IN SELECT child.id,child.kind,child.league_id,child.payload FROM private.work_items child
      WHERE child.id<>p_id AND child.lease_token=p_token AND child.invocation_key IS NULL AND child.status='running'
      ORDER BY child.id
    LOOP
      SELECT COALESCE(v_orphan.kind='pick-predictions' AND NULLIF(v_orphan.payload->>'sourceVersion','') IS NOT NULL
        AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_orphan.payload->>'sourceVersion')
          OR (NOT (COALESCE(v_orphan.payload->>'generation','')='' AND v_orphan.league_id IS NULL)
            AND COALESCE(v_orphan.payload->>'generation','')<>private.pick_source_generation())),false) INTO v_superseded;
      UPDATE private.work_items SET payload=payload-'ownerInvocation' WHERE id=v_orphan.id;
      IF NOT v_superseded THEN
        PERFORM private.record_pick_work_outcome(v_orphan.id,0,0,0,NULL,NULL,NULL,
          'Owner finished before attached child',0,false);
      END IF;
      PERFORM private.work_finish(v_orphan.id,p_token,'Owner finished before attached child');
    END LOOP;
    PERFORM set_config('request.headers',COALESCE(v_headers,''),true);
  END IF;
  -- Supersession is classified once under the publication lock, whether the worker succeeded late or failed.
  IF v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true'
    AND ((NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
          AND state.content_sha256=v_item.payload->>'sourceVersion'
          AND COALESCE(v_item.payload->>'generation','')=private.pick_source_generation()))
      OR (NULLIF(v_item.payload->>'legacySourceVersion','') IS NOT NULL
        AND (COALESCE(v_item.payload->>'generation','') IS DISTINCT FROM private.pick_source_generation()
          OR NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_item.payload->>'legacySourceVersion')))
      OR (NULLIF(v_item.payload->>'sourceVersion','') IS NULL
        AND NULLIF(v_item.payload->>'legacySourceVersion','') IS NULL)) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication scan' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication scan';
  END IF;
  IF v_item.kind='pick-predictions' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
    AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
        AND state.content_sha256=v_item.payload->>'sourceVersion')
      OR (NOT (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL)
        AND COALESCE(v_item.payload->>'generation','')<>private.pick_source_generation())) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication generation' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication generation';
  END IF;
  IF v_item.kind IN ('pick-slot-projections','pick-predictions') AND v_item.status IN ('succeeded','dead')
    AND v_item.payload ? 'deferredContinuation'
    AND v_item.payload->>'deferredLease'=p_token::text THEN
    IF v_item.kind='pick-predictions' AND v_item.status='dead'
      AND v_item.last_error LIKE 'Superseded source publication%' THEN
      NULL;
    ELSE
      PERFORM 1 FROM private.pick_refresh_runs run
        WHERE run.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND run.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND (v_item.kind='pick-slot-projections' OR run.generation=COALESCE(v_item.payload->>'generation',''))
        FOR UPDATE;
      -- Revalidate the committed stage, cursor and publication before transferring the deferred successor.
      SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
        WHERE progress.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND progress.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND progress.generation=COALESCE(v_item.payload->>'generation','')
          AND progress.league_id=v_item.league_id FOR SHARE;
      IF NOT FOUND OR (
          (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')='history'
            AND (COALESCE(v_progress.stage,'current')<>'history'
              OR COALESCE(v_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)::text
                <> COALESCE(NULLIF(v_item.payload->'deferredContinuation'->>'historyAfter',''),
                  '00000000-0000-0000-0000-000000000000')))
          OR (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')<>'history'
            AND COALESCE(v_progress.stage,'current')='history')
          OR (v_progress.source_version IS NOT NULL
            AND v_progress.source_version IS DISTINCT FROM COALESCE(v_item.payload->'deferredContinuation'->>'sourceVersion',v_progress.source_version))
          OR COALESCE((v_item.payload->>'deferredRevision')::bigint,-1)<>COALESCE((SELECT rev.revision
            FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=v_progress.league_id),0)
          OR v_item.payload->>'deferredDigest' IS DISTINCT FROM private.pick_band_digest(v_progress.league_id)
          OR v_item.payload->>'deferredSource' IS DISTINCT FROM (SELECT state.content_sha256
            FROM private.trade_value_sync_state state WHERE state.id)
          OR (v_item.payload->'deferredCharge'->>'type'='ordinary'
            AND COALESCE((v_item.payload->'deferredCharge'->>'count')::integer,0)>1
            AND (v_progress.defer_basis IS NULL
              OR v_progress.defer_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'basis'))
          OR (v_item.payload->'deferredCharge'->>'type'='recovered'
            AND v_progress.recovery_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'previous')
          OR (v_item.payload->'deferredCharge'->>'type'='defer'
            AND (v_progress.recovery_basis IS NULL
              OR split_part(v_progress.recovery_basis,'|',1)||'|'||split_part(v_progress.recovery_basis,'|',2)||'|'||
                split_part(v_progress.recovery_basis,'|',3)
                IS DISTINCT FROM
                split_part(v_item.payload->'deferredCharge'->>'stored','|',1)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',2)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',3)
              OR COALESCE(NULLIF(split_part(v_progress.recovery_basis,'|',4),'')::integer,0)+1
                <> COALESCE(NULLIF(split_part(v_item.payload->'deferredCharge'->>'stored','|',4),'')::integer,0)))
        ) THEN
        NULL;
      ELSE
        v_queued:=private.pick_work_enqueue(v_item.kind,v_item.payload->>'deferredKey',
          COALESCE((v_item.payload->>'deferredDue')::timestamptz,now()),
          v_item.payload->'deferredContinuation',v_item.league_id,v_item.id);
      END IF;
      IF v_queued IS NOT NULL AND v_queued<>v_item.id AND v_item.payload ? 'deferredCharge' THEN
        IF v_item.payload->'deferredCharge'->>'type'='recovered' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_attempts=(v_item.payload->'deferredCharge'->>'attempt')::int,
            recovery_revision=(v_item.payload->'deferredCharge'->>'revision')::bigint,
            recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='defer' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='ordinary' THEN
          UPDATE private.pick_refresh_league_progress SET defer_stage=v_item.payload->'deferredCharge'->>'stage',
            defer_cursor=(v_item.payload->'deferredCharge'->>'cursor')::uuid,
            defer_count=(v_item.payload->'deferredCharge'->>'count')::int,
            defer_until=(v_item.payload->'deferredCharge'->>'until')::timestamptz,defer_exhausted=false,
            defer_basis=v_item.payload->'deferredCharge'->>'basis',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        END IF;
      END IF;
      IF v_queued IS NULL THEN
        UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,updated_at=now()
          WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
            AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
            AND (v_item.kind='pick-slot-projections' OR generation=COALESCE(v_item.payload->>'generation',''));
      END IF;
    END IF;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NOT NULL THEN
    -- One shared completion rule: requeue this league through the effective basis when evidence is missing or stale,
    -- then close the day only when a bounded reconciliation page proves every league complete.
    PERFORM private.pick_schedule_recheck('daily',v_item.payload->>'day','',v_item.league_id);
    IF NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
      AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=v_item.payload->>'day') THEN
      IF private.pick_reconcile_page('daily',v_item.payload->>'day','',32) THEN
        UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
          WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
            AND run.scan_complete AND run.completed_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
              AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=run.revision);
      END IF;
    END IF;
  END IF;
  IF v_item.kind='pick-predictions' THEN
    v_source:=v_item.payload->>'sourceVersion';
    IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL AND v_source IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=v_source
        AND run.generation=COALESCE(v_item.payload->>'generation','')) THEN
      INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(v_item.league_id,0)
        ON CONFLICT(league_id) DO NOTHING;
      SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
        WHERE league_id=v_item.league_id FOR UPDATE;
      v_state:=private.pick_league_state('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id);
      v_decision:=CASE WHEN v_state->>'state'='done' THEN
          CASE WHEN (v_state->>'total')::int=0 THEN 'ineligible' ELSE 'priced' END
        ELSE 'unresolved' END;
      INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,eligibility,
        eligibility_revision,unsupported,verified_at)
      VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,true,v_decision,
        v_revision::text,v_revision,(v_state->>'state')='unsupported',now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true,decision=EXCLUDED.decision,
        eligibility=EXCLUDED.eligibility,eligibility_revision=EXCLUDED.eligibility_revision,
        unsupported=EXCLUDED.unsupported,verified_at=now(),updated_at=now(),
        recovery_attempts=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_attempts ELSE 0 END,
        recovery_basis=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_basis
          WHEN pick_refresh_league_progress.recovery_basis IS NOT NULL
          THEN split_part(pick_refresh_league_progress.recovery_basis,'|',1)||'|'||
            split_part(pick_refresh_league_progress.recovery_basis,'|',2)||'|0'
          ELSE NULL END;
    END IF;
    IF v_item.league_id IS NULL AND v_item.status='dead' THEN
      UPDATE private.pick_refresh_runs run SET
        coordinator_failures=run.coordinator_failures+1,
        coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
        alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN 'coordinator-exhausted' ELSE run.alert_state END,
        alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN now() ELSE run.alerted_at END,
        alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=COALESCE(v_source,'') AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.scan_complete=false AND run.rearmed_at IS NULL AND run.coordinator_failures<3;
    END IF;
    IF v_source IS NOT NULL AND v_item.status IN ('succeeded','dead') THEN
      PERFORM private.release_pick_prediction_refresh(v_source,false,v_item.id);
    END IF;
  END IF;
  IF NOT v_scan_exhausted AND v_item.status IN ('succeeded','dead') AND v_item.kind='trade-revaluation-scan'
    AND v_item.payload->>'sourcePublication'='true'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    IF v_item.status='succeeded' AND NULLIF(v_item.payload->>'nextSeason','') IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
        JOIN private.trade_revaluation_scan_consumptions consumed ON consumed.league_season_id=scans.league_season_id
          AND consumed.source_version=scans.source_version AND consumed.model_version IS NOT DISTINCT FROM scans.model_version
          AND consumed.generation=COALESCE(v_item.payload->>'generation','')
          AND consumed.pass=COALESCE(v_item.payload->>'scanPass','')
          AND consumed.model_version=COALESCE(NULLIF(v_item.payload->>'scanModel',''),consumed.model_version)
        WHERE scans.league_season_id=(v_item.payload->>'nextSeason')::uuid
          AND scans.next_change_at>now()
          AND scans.source_version=private.trade_revaluation_source_version((v_item.payload->>'nextSeason')::uuid))
      AND NOT EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='trade-revaluation-scan'
        AND other.id<>v_item.id AND other.payload->>'sourcePublication'='true'
        AND other.payload->>'sourceVersion'=v_item.payload->>'sourceVersion'
        AND COALESCE(other.payload->>'generation','')=COALESCE(v_item.payload->>'generation','')
        AND other.payload->>'seasonId'=v_item.payload->>'seasonId'
        AND other.status IN ('pending','running','failed')) THEN
      UPDATE private.pick_refresh_runs run SET
        downstream_cursor=(v_item.payload->>'nextSeason')::uuid,
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
        updated_at=now(),last_progress_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND (run.downstream_cursor IS NULL OR (v_item.payload->>'nextSeason')::uuid>=run.downstream_cursor);
    END IF;
    IF v_item.status='dead' THEN
      DELETE FROM private.trade_revaluation_scan_progress progress
        WHERE progress.league_season_id=COALESCE(NULLIF(v_item.payload->>'nextSeason','')::uuid,
            NULLIF(v_item.payload->>'seasonId','')::uuid)
          AND progress.generation=COALESCE(v_item.payload->>'generation','')
          AND progress.pass=COALESCE(v_item.payload->>'scanPass','');
    END IF;
    PERFORM private.continue_pick_source_completion(v_item.payload->>'sourceVersion',v_item.id);
  END IF;
  IF v_item.kind='pick-source-completion' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
        AND run.generation=COALESCE(v_item.payload->>'generation','')
        AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
  END IF;
  IF v_item.status='dead' AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NULL THEN
    UPDATE private.pick_refresh_runs run SET
      coordinator_failures=run.coordinator_failures+1,
      coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
      alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN 'coordinator-exhausted' ELSE run.alert_state END,
      alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN now() ELSE run.alerted_at END,
      alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN NULL ELSE run.alert_notified_at END,
      updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
        AND run.completed_at IS NULL AND run.coordinator_failures<3;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' THEN
    PERFORM private.flush_pick_refresh_recheck('daily',v_item.payload->>'day','');
  ELSIF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-predictions'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    PERFORM private.flush_pick_refresh_recheck('source',v_item.payload->>'sourceVersion',
      COALESCE(v_item.payload->>'generation',''));
  END IF;
  -- A refused coordinator wakeup leaves its dirty sequence ahead; drain any open run whose space returned.
  IF v_item.status IN ('succeeded','dead') AND v_item.kind IN ('pick-slot-projections','pick-predictions') THEN
    -- Drain pending retry turns without waiting on runs held elsewhere after this transaction acquired admission.
    FOR v_target IN SELECT run.path,run.revision,run.generation FROM private.pick_refresh_runs run
      WHERE (run.recheck_seq>run.recheck_scheduled_seq OR run.coordinator_retry_pending)
        AND ((run.path='daily' AND run.completed_at IS NULL)
          OR (run.path='source' AND run.completed_at IS NULL AND run.rearmed_at IS NULL
            AND run.generation=private.pick_source_generation()))
      FOR UPDATE SKIP LOCKED
    LOOP
      PERFORM private.flush_pick_refresh_recheck(v_target.path,v_target.revision,v_target.generation);
    END LOOP;
  END IF;
  IF v_item.kind='trade-estimate' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'reanalysisVersion','') IS NOT NULL THEN
    -- Terminal expiry or attempt exhaustion must not strand later missing trades when the worker never reached its
    -- enqueue step; queue the bounded successor and surface total exhaustion durably.
    v_queued:=public.queue_trade_estimate_reanalysis(
      COALESCE(NULLIF(v_item.payload->>'runVersion',''),'onenumber-trade-curve-v6'),v_item.id);
    IF v_queued<0 THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('trade-estimate-reanalysis','failed',now(),now(),0,
          'trade-reanalysis-exhausted: all missing targets retain terminal recovery identities');
    END IF;
  END IF;
  IF v_item.status IN ('succeeded','dead') THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.'||v_item.status,
      v_item.kind||CASE WHEN v_item.status='succeeded' THEN ' completed'
        WHEN v_item.last_error LIKE 'Superseded source publication%' THEN ' superseded'
        ELSE ' failed after '||v_item.attempts||' attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,
        'error',COALESCE(p_error,v_item.last_error)));
  END IF;
  RETURN true;
END;
$$;
