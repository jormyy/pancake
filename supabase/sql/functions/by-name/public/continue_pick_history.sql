-- Commit the next stage cursor and bounded retry count as a durable distinct unit before the current item succeeds.
-- The league progress row is authoritative for the stage and cursor carried to the successor.
CREATE OR REPLACE FUNCTION public.continue_pick_history(
  p_work_id bigint,p_after uuid,p_source_version text DEFAULT NULL,
  p_stage text DEFAULT 'history',p_retries integer DEFAULT 0
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_source text; v_stage text:=COALESCE(p_stage,'history'); v_retries integer;
  v_revision text; v_generation text; v_key text; v_payload jsonb; v_id bigint;
  v_live_revision bigint; v_live_digest text; v_live_source text;
  v_after_text text; v_effective_stage text; v_effective_after uuid; v_prior_cursor uuid; v_prior_terminal text;
  v_basis_reset boolean:=false; v_requested uuid; v_complete boolean; v_incomplete boolean:=false; progress private.pick_refresh_league_progress%ROWTYPE;
  v_decision jsonb; v_charged boolean:=false; v_reopen_total integer; v_reopen_attempt integer;
  v_reopen_stored text; v_reopen_revision bigint;
  v_stored_total integer; v_same_basis boolean:=false; v_at_cap boolean:=false;
  v_same_position boolean:=false; v_defer_count integer:=0; v_defer_stored text;
  v_run_stage text; v_run_cursor uuid; v_ordinary boolean:=false; v_ordinary_count integer:=0;
  v_ordinary_until timestamptz; v_digest text; v_prefix_invalid boolean:=false; v_deferred_charge jsonb;
  v_restart_marker text; v_band_digest text;
BEGIN
  IF v_stage NOT IN ('current','history') THEN
    RAISE EXCEPTION 'Unknown pick continuation stage.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  IF item.kind='pick-predictions' THEN
    -- Serialize successor creation with publication and retirement so a stale generation cannot insert work
    -- after its replacement committed; state is always locked before work rows.
    PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR UPDATE;
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  -- Daily work reads the committed league mark (or current publication) rather than any caller or stale item
  -- payload version; source-path items keep their immutable publication identity from the payload so an
  -- already-started history pass stays fenced.
  v_source:=CASE WHEN item.kind='pick-slot-projections'
    THEN COALESCE((SELECT mark.source_version FROM private.pick_slot_refresh_marks mark
        WHERE mark.league_id=item.league_id AND mark.source_version IS NOT NULL),
      (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))
    ELSE COALESCE(item.payload->>'sourceVersion',p_source_version,
      (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)) END;
  -- Before creating or reusing a deferred intent, fence daily work against the live publication: an equal-band
  -- replacement must never charge or carry an older committed mark's source.
  IF item.kind='pick-slot-projections' AND (
      item.payload ? 'deferredContinuation'
      OR (SELECT count(*) FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
            AND active.status IN ('pending','running','failed'))
        >=(CASE WHEN EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
            AND active.league_id IS NULL AND active.status IN ('pending','running','failed')) THEN 63 ELSE 64 END)
      OR (SELECT count(*) FROM private.work_items active WHERE active.kind='pick-slot-projections'
            AND active.league_id IS NOT NULL AND active.status IN ('pending','running','failed'))>=32) THEN
    SELECT state.content_sha256 INTO v_live_source FROM private.trade_value_sync_state state WHERE state.id;
    IF v_live_source IS NOT NULL AND v_source IS DISTINCT FROM v_live_source THEN v_source:=v_live_source; END IF;
  END IF;
  v_retries:=GREATEST(COALESCE(p_retries,0),0);
  v_revision:=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE v_source END;
  v_generation:=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_effective_stage:=v_stage;
  v_effective_after:=CASE WHEN v_stage='history' THEN p_after ELSE NULL END;
  v_requested:=COALESCE(p_after,'00000000-0000-0000-0000-000000000000'::uuid);
  -- The league progress record is the durable stage position; its locked value is the one carried to the worker.
  IF v_revision IS NOT NULL AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=v_revision
      AND (item.kind='pick-slot-projections' OR run.generation=v_generation)) THEN
    SELECT * INTO progress FROM private.pick_refresh_league_progress saved_progress
      WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
        AND saved_progress.league_id=item.league_id FOR UPDATE;
    IF FOUND THEN
      v_prior_cursor:=progress.stage_cursor;
      v_prior_terminal:=progress.terminal_state;
      v_basis_reset:=COALESCE(progress.band_basis='reset',false);
      v_band_digest:=private.pick_band_digest(item.league_id);
      v_restart_marker:='restart:'||v_source||'|'||v_band_digest;
      -- A daily prefix saved under a different publication is incompatible even when bands match; restart the
      -- committed position from current once for this basis, not again on every pre-save stop.
      IF item.kind='pick-slot-projections' AND progress.source_version IS NOT NULL AND progress.source_version IS DISTINCT FROM v_source THEN
        IF progress.restart_basis IS DISTINCT FROM v_restart_marker THEN
          v_prefix_invalid:=true;
          UPDATE private.pick_refresh_league_progress saved_progress SET stage='current',stage_cursor=NULL,
            validated=0,validated_ids='{}'::uuid[],source_version=v_source,restart_basis=v_restart_marker,updated_at=now()
            WHERE saved_progress.path='daily' AND saved_progress.revision=v_revision
              AND saved_progress.generation=v_generation AND saved_progress.league_id=item.league_id;
          progress.restart_basis:=v_restart_marker;
        END IF;
        progress.stage:='current'; progress.stage_cursor:=NULL;
        IF v_stage='history' THEN v_retries:=0; END IF;
        v_stage:='current'; v_effective_stage:='current'; v_effective_after:=NULL;
      END IF;
      -- A queued or running old history page may not advance the cursor once the league was restarted on a new
      -- pricing basis; one reset per basis records its marker so repeated yields use ordinary backoff.
      IF v_basis_reset THEN
        IF progress.restart_basis IS NOT DISTINCT FROM v_restart_marker THEN
          v_basis_reset:=false;
        ELSE
          UPDATE private.pick_refresh_league_progress saved_progress SET stage='current',stage_cursor=NULL,
            validated=0,validated_ids='{}'::uuid[],restart_basis=v_restart_marker,updated_at=now()
            WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
              AND saved_progress.league_id=item.league_id;
          progress.restart_basis:=v_restart_marker; progress.stage:='current'; progress.stage_cursor:=NULL;
          IF v_stage='history' THEN v_retries:=0; END IF;
          v_stage:='current'; v_effective_stage:='current'; v_effective_after:=NULL;
        END IF;
      END IF;
      -- A current-stage retry normalized onto an already-history position must not carry its own retry count into
      -- history identity lookup or into the successor payload.
      IF NOT v_basis_reset AND NOT v_prefix_invalid AND v_stage='current' AND progress.stage='history' THEN
        v_retries:=0;
      END IF;
      IF progress.stage='history'
        AND (COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)>v_requested
          OR (COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested
            AND v_prior_terminal='processed')) THEN
        -- A predecessor replayed after its history successor already advanced or completed must not enqueue a
        -- second page at the old cursor before proof is checked.
        -- Only a runnable successor, or a succeeded successor produced by this exact repair, proves replay;
        -- an unrelated earlier success at the same cursor cannot swallow fresh work.
        SELECT existing.id INTO v_id FROM private.work_items existing
          WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
            AND (existing.status IN ('pending','running','failed')
              OR (existing.status='succeeded' AND (
                -- Strictly later committed progress in this pass, including a successor handed off by an
                -- intermediate page, proves replay without requiring the immediate predecessor identity.
                COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)>v_requested
                OR existing.payload->>'fromWorkId'=p_work_id::text)))
            AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
            AND existing.payload->>'historyStage'='history'
            AND COALESCE(NULLIF(existing.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
              =COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
            AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
                AND (v_source IS NULL OR COALESCE(existing.payload->>'sourceVersion','')=v_source)
              OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
                AND COALESCE(existing.payload->>'generation','')=v_generation)
          ORDER BY (existing.status='succeeded') ASC,existing.id DESC LIMIT 1;
        IF v_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.id=v_id AND existing.status='succeeded') THEN
          -- Only completed pricing evidence proves replay; an incomplete or stale successor is never converted
          -- into processed by returning NULL, and a later retry count does not hide same-pass completion.
          v_complete:=(private.pick_league_state(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
            v_revision,v_generation,item.league_id)->>'state'='done');
          IF v_complete THEN RETURN NULL; ELSE v_id:=NULL; v_incomplete:=true; END IF;
        END IF;
        IF v_id IS NOT NULL THEN
          IF v_stage='history'
            AND COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested THEN
            UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
              WHERE existing.id=v_id AND existing.status IN ('pending','running','failed')
                AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
          END IF;
          RETURN v_id;
        END IF;
      END IF;
    END IF;
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,stage,stage_cursor,updated_at)
      VALUES(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,v_revision,v_generation,
        item.league_id,true,v_stage,NULL,now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET
        stage=CASE WHEN pick_refresh_league_progress.band_basis='reset' THEN 'current'
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN 'history' ELSE EXCLUDED.stage END,
        stage_cursor=CASE WHEN pick_refresh_league_progress.band_basis='reset' THEN NULL
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='history'
          THEN GREATEST(COALESCE(pick_refresh_league_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid),
            COALESCE(EXCLUDED.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid))
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN pick_refresh_league_progress.stage_cursor
          ELSE EXCLUDED.stage_cursor END,
        updated_at=now()
      RETURNING stage,stage_cursor INTO v_effective_stage,v_effective_after;
  END IF;
  -- A stale current-stage yield cannot carry its retries onto a history position that already advanced; retry
  -- counts belong to the stage this unit actually runs, so replaying current work never spends a history page's
  -- allowance.
  IF v_effective_stage<>v_stage THEN v_retries:=0; END IF;
  v_after_text:=CASE WHEN v_effective_stage='history' AND v_effective_after IS NOT NULL
    AND v_effective_after<>'00000000-0000-0000-0000-000000000000'::uuid THEN v_effective_after::text
    WHEN v_effective_stage='history' THEN '00000000-0000-0000-0000-000000000000' ELSE '' END;
  v_payload:=(item.payload-'historyAfter'-'supersededByReset'-'ownerInvocation'-'deferredContinuation'-'deferredKey'-'deferredDue'-'deferredLease'-'deferredCharge')||jsonb_build_object('fromWorkId',p_work_id,
    'historyStage',v_effective_stage,'historyRetries',v_retries);
  IF v_effective_stage='history' AND v_effective_after IS NOT NULL
    AND v_effective_after<>'00000000-0000-0000-0000-000000000000'::uuid THEN
    v_payload:=v_payload||jsonb_build_object('historyAfter',v_effective_after);
  END IF;
  IF v_source IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('sourceVersion',v_source); END IF;
  -- Equal positions (including the normalized first cursor) share one active successor even across retries;
  -- without this a changed retry count or predecessor would enqueue a duplicate page at the same cursor.
  IF NOT v_basis_reset AND v_effective_stage='history' THEN
    SELECT existing.id INTO v_id FROM private.work_items existing
      WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
        AND existing.status IN ('pending','running','failed')
        AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
        AND existing.payload->>'historyStage'='history'
        AND COALESCE(NULLIF(existing.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
          =COALESCE(v_effective_after,'00000000-0000-0000-0000-000000000000'::uuid)
        AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
            AND (v_source IS NULL OR COALESCE(existing.payload->>'sourceVersion','')=v_source)
          OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
            AND COALESCE(existing.payload->>'generation','')=v_generation)
      ORDER BY existing.id DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_stage=v_effective_stage
        AND COALESCE(v_effective_after,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested THEN
        UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
          WHERE existing.id=v_id AND existing.kind=item.kind AND existing.league_id=item.league_id
            AND existing.status IN ('pending','running','failed')
            AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
      END IF;
      RETURN v_id;
    END IF;
  END IF;
  -- A basis reset creates one stable current-stage successor, independent of which stale history page happens
  -- to yield; ordinary pages keep the exact predecessor identity and effective retry count.
  IF v_basis_reset THEN
    -- A fresh recovery item (from finish or release) carries no historyStage and is the one shared current
    -- successor for this reset; reuse it instead of creating a second differently shaped item.
    SELECT existing.id INTO v_id FROM private.work_items existing
      WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
        AND existing.status IN ('pending','running','failed')
        AND (existing.payload->>'historyStage'='current'
          OR (NOT (existing.payload ? 'historyStage') AND NOT (existing.payload ? 'historyAfter')))
        AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
          OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
            AND COALESCE(existing.payload->>'generation','')=v_generation)
      ORDER BY existing.id DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
        WHERE existing.id=v_id AND existing.status IN ('pending','running','failed')
          AND COALESCE(existing.payload->>'historyStage','current')='current'
          AND COALESCE(existing.payload->>'historyAfter','')=''
          AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
      RETURN v_id;
    END IF;
  END IF;
  IF item.kind='pick-slot-projections' AND v_source IS NOT NULL AND NOT v_basis_reset THEN
    UPDATE private.work_items obsolete SET status='dead',completed_at=now(),
      lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error='Superseded by saved source version'
      WHERE obsolete.kind=item.kind AND obsolete.league_id=item.league_id AND obsolete.id<>p_work_id
        AND obsolete.status IN ('pending','failed') AND obsolete.payload->>'day'=v_revision
        AND COALESCE(obsolete.payload->>'sourceVersion','') IS DISTINCT FROM v_source
        AND (obsolete.payload->>'historyStage'='history' OR obsolete.payload ? 'historyAfter');
  END IF;
  v_key:='pick-cont:'||item.kind||':'||item.league_id::text||':'||COALESCE(v_revision,'')
    ||CASE WHEN item.kind='pick-slot-projections' THEN ':'||COALESCE(v_source,'') ELSE '' END
    ||':'||v_generation||':'||v_effective_stage||':'||v_after_text||':'||p_work_id::text||':'||v_retries::text;
  SELECT existing.id INTO v_id FROM private.work_items existing
    WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
      AND existing.key=v_key AND existing.status IN ('pending','running','failed')
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  -- Retained terminal work is reusable only with strict later cursor movement or completed coverage evidence.
  SELECT existing.id INTO v_id FROM private.work_items existing
    JOIN private.pick_refresh_league_progress stored ON stored.league_id=existing.league_id
      AND stored.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND stored.revision=v_revision AND stored.generation=v_generation
    WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
      AND existing.key=v_key AND existing.status='succeeded'
      AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
      AND ((stored.stage='history' AND stored.stage_cursor IS NOT NULL
          AND stored.stage_cursor>'00000000-0000-0000-0000-000000000000'::uuid
          AND stored.stage_cursor>COALESCE(v_prior_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
          AND stored.stage_cursor>=COALESCE(p_after,'00000000-0000-0000-0000-000000000000'::uuid))
        OR (stored.decision IN ('priced','ineligible')
          AND stored.eligibility_revision=COALESCE((SELECT revision FROM private.pick_refresh_league_revisions
            WHERE league_id=item.league_id),0))
        OR (item.kind='pick-slot-projections' AND stored.saved AND stored.stage IS DISTINCT FROM 'history'))
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NOT NULL THEN
    -- Retained terminal work proves replay only with completed pricing evidence; a stale or unsupported terminal
    -- job stays visible instead of turning a replay into processed coverage.
    IF private.pick_league_state(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
      v_revision,v_generation,item.league_id)->>'state'='done' THEN
      RETURN NULL;
    END IF;
    v_incomplete:=true;
  END IF;
  IF v_incomplete THEN
    -- Every incomplete terminal replay, including one found before the ordinary key lookup, is charged through
    -- the shared durable recovery allowance under the current effective basis before creating a fresh successor.
    v_decision:=private.pick_recovery_allowance(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
      v_revision,v_generation,item.league_id);
    IF NOT COALESCE((v_decision->>'found')::boolean,false) THEN
      RAISE EXCEPTION 'Pick continuation progress is missing.' USING ERRCODE='PT409';
    END IF;
    IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN -1; END IF;
    v_reopen_attempt:=(v_decision->>'attempt')::integer;
    v_reopen_total:=(v_decision->>'total')::integer;
    v_reopen_stored:=v_decision->>'stored';
    v_reopen_revision:=(v_decision->>'revision')::bigint;
    v_charged:=true;
    v_key:=v_key||':reopen:'||v_reopen_total::text||':'||v_reopen_attempt::text;
  ELSE
    -- A reset-stage successor or any fresh successor after a spent recovery sequence must also respect the
    -- shared allowance, including a replay after a lost acknowledgment.
    SELECT * INTO progress FROM private.pick_refresh_league_progress saved_progress
      WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
        AND saved_progress.league_id=item.league_id FOR UPDATE;
    IF FOUND THEN
      v_stored_total:=COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',2),'')::integer,0);
      v_same_basis:=progress.recovery_basis IS NOT NULL AND progress.recovery_basis LIKE
        v_revision||':'||v_generation||':'||COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
          WHERE rev.league_id=item.league_id),0)::text||':'||private.pick_band_digest(item.league_id)||'|%';
      v_at_cap:=v_stored_total>=9 OR (v_same_basis
        AND COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',3),'')::integer,
          progress.recovery_attempts,0)>=3);
    END IF;
    IF FOUND AND NOT (item.pick_saved AND NOT v_basis_reset AND NOT v_prefix_invalid)
      AND (v_basis_reset OR v_prefix_invalid OR COALESCE(progress.recovery_attempts,0)>=3 OR v_stored_total>=9) THEN
      -- A bounded pre-save budget yield on work already admitted as a final recovery keeps its durable
      -- stage and must not be charged as a new repair or reset the basis. Three deferrals are allowed;
      -- beyond that the old item fails visibly while the admitted basis proof stays intact.
      v_same_position:=NOT item.pick_saved AND NOT v_basis_reset AND v_at_cap
        AND COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested
        AND (CASE WHEN v_effective_stage='history' THEN progress.stage='history'
          ELSE progress.stage IS NULL OR progress.stage='current' END);
      IF v_same_position THEN
        v_defer_count:=COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',4),'')::integer,0);
        IF v_defer_count>=3 THEN RETURN -1; END IF;
        v_defer_stored:=split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)
          ||'|'||split_part(progress.recovery_basis,'|',3)||'|'||(v_defer_count+1)::text;
      ELSE
        v_decision:=private.pick_recovery_allowance(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
          v_revision,v_generation,item.league_id);
        IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN -1; END IF;
        v_reopen_attempt:=(v_decision->>'attempt')::integer;
        v_reopen_total:=(v_decision->>'total')::integer;
        v_reopen_stored:=v_decision->>'stored';
        v_reopen_revision:=(v_decision->>'revision')::bigint;
        v_charged:=true;
      END IF;
    END IF;
  END IF;
  -- Ordinary budget yields at one durable stage and cursor are also consecutive no-progress stops: bound them
  -- with durable exponential backoff and visible exhaustion instead of a fresh immediately due predecessor key.
  v_run_stage:=CASE WHEN v_basis_reset OR v_prefix_invalid THEN 'current' ELSE COALESCE(item.payload->>'historyStage',
    CASE WHEN NULLIF(item.payload->>'historyAfter','') IS NOT NULL THEN 'history' ELSE 'current' END) END;
  IF v_run_stage NOT IN ('current','history') THEN v_run_stage:='current'; END IF;
  v_run_cursor:=CASE WHEN v_run_stage='history'
    THEN COALESCE(NULLIF(item.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
    ELSE NULL END;
  -- A repeated call under the same full-window lease reuses its one durable intent instead of charging another
  -- deferral or nesting the previous continuation payload.
  IF item.payload->>'deferredLease'=item.lease_token::text AND item.payload->>'deferredKey'=v_key
    AND item.payload->'deferredContinuation'->>'historyStage'=v_effective_stage
    AND COALESCE(item.payload->'deferredContinuation'->>'historyAfter','')=COALESCE(v_payload->>'historyAfter','')
    AND COALESCE(item.payload->'deferredContinuation'->>'sourceVersion','')=COALESCE(v_source,'')
    AND COALESCE((item.payload->>'deferredRevision')::bigint,-1)=COALESCE((SELECT rev.revision
      FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=item.league_id),0)
    AND item.payload->>'deferredDigest'=private.pick_band_digest(item.league_id)
    AND item.payload->>'deferredSource' IS NOT DISTINCT FROM (SELECT state.content_sha256
      FROM private.trade_value_sync_state state WHERE state.id) THEN
    RETURN -2;
  END IF;
  v_live_revision:=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
    WHERE rev.league_id=item.league_id),0);
  v_live_digest:=private.pick_band_digest(item.league_id);
  SELECT state.content_sha256 INTO v_live_source FROM private.trade_value_sync_state state WHERE state.id;
  IF NOT item.pick_saved AND NOT v_basis_reset AND NOT v_prefix_invalid AND NOT v_charged AND v_defer_stored IS NULL THEN
    v_ordinary:=true;
    IF progress.defer_exhausted THEN RETURN -1; END IF;
    -- Compare one digest sample against the basis stored at the previous stop; a changed floor starts a new
    -- consecutive-stop count and stores this same sample, so three stops on A plus one on B cannot exhaust B.
    v_digest:=v_live_digest;
    IF progress.defer_stage IS NOT DISTINCT FROM v_run_stage AND progress.defer_cursor IS NOT DISTINCT FROM v_run_cursor
      AND progress.defer_basis IS NOT DISTINCT FROM v_digest THEN
      v_ordinary_count:=COALESCE(progress.defer_count,0)+1;
    ELSE
      v_ordinary_count:=1;
    END IF;
    IF v_ordinary_count>3 THEN
      UPDATE private.pick_refresh_league_progress SET defer_stage=v_run_stage,defer_cursor=v_run_cursor,
        defer_count=3,defer_exhausted=true,defer_basis=v_digest,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
      RETURN -1;
    END IF;
    v_ordinary_until:=now()+CASE v_ordinary_count WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes'
      ELSE interval '15 minutes' END;
  END IF;
  -- At the shared window boundary keep this lease through outcome and finish; store the continuation on the
  -- owner so work_finish transfers the slot when the lease actually completes.
  IF (SELECT count(*) FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
        AND active.status IN ('pending','running','failed'))
      >=(CASE WHEN EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
        AND active.league_id IS NULL AND active.status IN ('pending','running','failed')) THEN 63 ELSE 64 END)
    OR (SELECT count(*) FROM private.work_items active WHERE active.kind=item.kind
        AND active.league_id IS NOT NULL AND active.status IN ('pending','running','failed'))>=32 THEN
    v_deferred_charge:=CASE WHEN v_charged THEN jsonb_build_object('type','recovered','attempt',v_reopen_attempt,
        'total',v_reopen_total,'stored',v_reopen_stored,'revision',v_reopen_revision,'previous',progress.recovery_basis)
      WHEN v_defer_stored IS NOT NULL THEN jsonb_build_object('type','defer','stored',v_defer_stored)
      WHEN v_ordinary THEN jsonb_build_object('type','ordinary','stage',v_run_stage,'cursor',v_run_cursor,
        'count',v_ordinary_count,'until',v_ordinary_until,'basis',v_digest) ELSE NULL END;
    UPDATE private.work_items SET payload=payload||jsonb_build_object('deferredContinuation',v_payload,
      'deferredKey',v_key,'deferredDue',CASE WHEN v_ordinary THEN v_ordinary_until ELSE now() END,
      'deferredLease',item.lease_token::text,'deferredCharge',v_deferred_charge,
      'deferredRevision',v_live_revision,'deferredDigest',v_live_digest,'deferredSource',v_live_source)
      WHERE id=p_work_id;
    v_id:=-2;
  ELSE
    v_id:=private.pick_work_enqueue(item.kind,v_key,CASE WHEN v_ordinary THEN v_ordinary_until ELSE now() END,v_payload,item.league_id,p_work_id);
  END IF;
  -- Deferred accounting commits only with a successful handoff in work_finish; a refused transfer preserves the
  -- budget for the next attempt.
  IF v_id=-2 THEN RETURN -2; END IF;
  IF v_id IS NOT NULL AND v_id<>p_work_id THEN
    IF v_charged THEN
      UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_reopen_attempt,
        recovery_revision=v_reopen_revision,recovery_basis=v_reopen_stored,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    ELSIF v_defer_stored IS NOT NULL THEN
      UPDATE private.pick_refresh_league_progress SET recovery_basis=v_defer_stored,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    ELSIF v_ordinary THEN
      UPDATE private.pick_refresh_league_progress SET defer_stage=v_run_stage,defer_cursor=v_run_cursor,
        defer_count=v_ordinary_count,defer_until=v_ordinary_until,defer_exhausted=false,
        defer_basis=v_digest,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    END IF;
    IF v_id<0 THEN RETURN -2; END IF;
    RETURN v_id;
  END IF;
  IF v_id IS NULL THEN
    IF EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind=item.kind
      AND existing.league_id=item.league_id AND existing.id<>p_work_id AND existing.key=v_key AND existing.status='dead') THEN
      RAISE EXCEPTION 'Pick continuation recovery is exhausted.' USING ERRCODE='PT409';
    END IF;
    RAISE EXCEPTION 'Pick continuation could not persist a durable successor.' USING ERRCODE='PT409';
  END IF;
  RETURN v_id;
END;
$$;
