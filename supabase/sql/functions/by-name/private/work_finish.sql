-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_progress private.pick_refresh_league_progress%ROWTYPE; v_scope bigint; v_attempt integer; v_source text; v_selection jsonb; v_revision bigint; v_priced boolean:=false; v_band_basis text; v_saved boolean:=false; v_revision_ok boolean:=false; v_clean boolean:=true; v_cleanup boolean:=false;
  v_target record; v_try integer; v_orphan record; v_headers text; v_superseded boolean;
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
        AND NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
          AND state.content_sha256=v_item.payload->>'legacySourceVersion'))) THEN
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
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NOT NULL THEN
    -- Reconcile only the finishing league against its effective band basis and revision bounds. A reset leaves the
    -- row marked reset until a fresh current save clears it; old queued history successors are retired here.
    SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
      WHERE league_id=v_item.league_id FOR UPDATE;
    SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
      WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day' AND progress.league_id=v_item.league_id
      FOR UPDATE;
    IF FOUND THEN
      SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
        FROM public.get_dynasty_pick_values(v_item.league_id) INTO v_band_basis;
      -- Removed-slot cleanup may remain while a live history successor still covers those later pick IDs; only
      -- terminal coverage or a skipped range needs an immediate restart.
      SELECT EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=v_item.league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL))
        AND NOT EXISTS(SELECT 1 FROM private.work_items active
          WHERE active.kind='pick-slot-projections' AND active.league_id=v_item.league_id
            AND active.id<>v_item.id AND active.status IN ('pending','running','failed')
            AND NOT COALESCE((active.payload->>'supersededByReset')::boolean,false)
            AND active.payload->>'day'=v_item.payload->>'day'
            AND (active.payload->>'historyStage'='history' OR active.payload ? 'historyAfter')
            AND NOT EXISTS(SELECT 1 FROM public.draft_picks gap LEFT JOIN LATERAL (
                SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
                WHERE draft_slot.draft_pick_id=gap.id
                  AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
                ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
              WHERE gap.league_id=v_item.league_id AND gap.round BETWEEN 1 AND 3 AND gap.is_used
                AND slot.pick_in_round IS NULL AND gap.id<=COALESCE(NULLIF(active.payload->>'historyAfter','')::uuid,
                  '00000000-0000-0000-0000-000000000000'::uuid)
                AND (gap.prediction_source_sha256 IS NOT NULL OR gap.prediction_version IS NOT NULL
                  OR gap.predicted_trade_value IS NOT NULL OR gap.predicted_value_bands IS NOT NULL
                  OR gap.predicted_tier_odds IS NOT NULL OR gap.prediction_details IS NOT NULL
                  OR gap.predicted_at IS NOT NULL)))
      INTO v_cleanup;
    END IF;
    IF FOUND AND (v_progress.band_basis='reset'
      OR v_progress.priced_revision_min IS DISTINCT FROM v_progress.priced_revision_max
      OR (v_progress.priced_revision_min IS NOT NULL AND (
        v_progress.priced_revision_min IS DISTINCT FROM COALESCE(v_revision,0)
        OR v_progress.priced_revision_max IS DISTINCT FROM COALESCE(v_revision,0)))
      OR (v_progress.band_basis IS NOT NULL AND v_progress.band_basis IS DISTINCT FROM v_band_basis)
      OR v_cleanup) THEN
      -- Bound recovery attempts per effective basis (band digest and league revision), so a changed floor cannot
      -- consume another basis's attempts and an exhausted basis stays visibly reset instead of passing completion.
      SELECT min(candidate) INTO v_attempt FROM generate_series(1,3) candidate
        WHERE NOT EXISTS(SELECT 1 FROM private.work_items prior
          WHERE prior.kind='pick-slot-projections' AND prior.league_id=v_item.league_id
            AND prior.payload->>'day'=v_item.payload->>'day'
            AND prior.key=(v_item.payload->>'day')||':recover:'||v_item.league_id::text||':'
              ||COALESCE(v_revision,0)::text||':'||COALESCE(v_band_basis,'reset')||':'||candidate::text);
      IF v_attempt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.work_items active
        WHERE active.kind='pick-slot-projections' AND active.league_id=v_item.league_id AND active.id<>v_item.id
          AND active.payload->>'day'=v_item.payload->>'day' AND active.status IN ('pending','running','failed')
          AND (active.payload->>'historyStage'='current'
            OR (NOT (active.payload ? 'historyStage') AND NOT (active.payload ? 'historyAfter')))) THEN
        v_scope:=private.work_enqueue('pick-slot-projections',(v_item.payload->>'day')||':recover:'||v_item.league_id::text||
          ':'||COALESCE(v_revision,0)::text||':'||COALESCE(v_band_basis,'reset')||':'||v_attempt::text,now(),
          jsonb_build_object('leagueId',v_item.league_id,'day',v_item.payload->>'day'),v_item.league_id);
        IF v_scope IS NOT NULL THEN
          UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
            decision=NULL,eligibility=NULL,eligibility_revision=0,unsupported=false,verified_at=NULL,validated=0,
            validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,recovery_attempts=v_attempt,
            recovery_revision=COALESCE(v_revision,0),updated_at=now()
            WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day'
              AND progress.league_id=v_item.league_id;
          UPDATE private.work_items item SET
            status=CASE WHEN item.status='succeeded' THEN item.status ELSE 'dead' END,
            completed_at=CASE WHEN item.status='succeeded' THEN item.completed_at ELSE now() END,
            last_error=CASE WHEN item.status='succeeded' THEN item.last_error ELSE 'Superseded by pricing basis reset' END,
            payload=CASE WHEN item.status='succeeded' THEN item.payload||jsonb_build_object('supersededByReset',true) ELSE item.payload END
            WHERE item.kind='pick-slot-projections' AND item.league_id=v_item.league_id AND item.id<>v_item.id
              AND (item.status IN ('pending','failed') OR (item.status='succeeded'
                AND NOT COALESCE((item.payload->>'supersededByReset')::boolean,false)))
              AND item.payload->>'day'=v_item.payload->>'day'
              AND (item.payload->>'historyStage'='history' OR item.payload ? 'historyAfter');
          UPDATE private.work_items item SET payload=item.payload||jsonb_build_object('supersededByReset',true)
            WHERE item.id=v_item.id;
        END IF;
      ELSE
        UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
          decision=NULL,eligibility=NULL,eligibility_revision=0,unsupported=false,verified_at=NULL,
          updated_at=now()
          WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day'
            AND progress.league_id=v_item.league_id;
      END IF;
    END IF;
    -- A floor change after another league already finished leaves its equal revision stale. Once no unit is
    -- runnable, reconcile one affected league per finish in bounds so the day cannot close on an old basis.
    IF NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
      AND pending.id<>v_item.id
      AND NOT (pending.status='dead' AND pending.last_error='Superseded by pricing basis reset')
      AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=v_item.payload->>'day') THEN
      FOR v_target IN
        SELECT progress.league_id,COALESCE(rev.revision,0) AS league_revision,digest.bands
        FROM private.pick_refresh_league_progress progress
        LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=progress.league_id
        CROSS JOIN LATERAL (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
          ORDER BY draft_year,round,tier),'')) AS bands FROM public.get_dynasty_pick_values(progress.league_id)) digest
        WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day'
          AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id)
          AND (progress.band_basis='reset'
            OR (progress.priced_revision_min IS NOT NULL AND (
              progress.priced_revision_min IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_max IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_min IS DISTINCT FROM progress.priced_revision_max))
            OR (progress.band_basis IS NOT NULL AND progress.band_basis IS DISTINCT FROM digest.bands)
            OR EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=progress.league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)))
          AND (SELECT count(*) FROM private.work_items prior WHERE prior.kind=v_item.kind
            AND prior.league_id=progress.league_id AND prior.payload->>'day'=v_item.payload->>'day'
            AND prior.key LIKE (v_item.payload->>'day')||':recover:'||progress.league_id::text||':'
              ||COALESCE(rev.revision,0)::text||':'||digest.bands||':%')<3
        ORDER BY progress.league_id LIMIT 4
      LOOP
        SELECT min(candidate) INTO v_try FROM generate_series(1,3) candidate
          WHERE NOT EXISTS(SELECT 1 FROM private.work_items prior WHERE prior.kind=v_item.kind
            AND prior.league_id=v_target.league_id AND prior.payload->>'day'=v_item.payload->>'day'
            AND prior.key=(v_item.payload->>'day')||':recover:'||v_target.league_id::text||':'
              ||v_target.league_revision::text||':'||v_target.bands||':'||candidate::text);
        IF v_try IS NOT NULL THEN
          v_scope:=private.work_enqueue(v_item.kind,(v_item.payload->>'day')||':recover:'||v_target.league_id::text||':'
            ||v_target.league_revision::text||':'||v_target.bands||':'||v_try::text,now(),
            jsonb_build_object('leagueId',v_target.league_id,'day',v_item.payload->>'day'),v_target.league_id);
          IF v_scope IS NOT NULL THEN
            UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
              decision=NULL,eligibility=NULL,eligibility_revision=0,unsupported=false,verified_at=NULL,validated=0,
              validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,
              recovery_attempts=v_try,recovery_revision=v_target.league_revision,updated_at=now()
              WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day'
                AND progress.league_id=v_target.league_id;
            UPDATE private.work_items retired SET
              status=CASE WHEN retired.status='succeeded' THEN retired.status ELSE 'dead' END,
              completed_at=CASE WHEN retired.status='succeeded' THEN retired.completed_at ELSE now() END,
              last_error=CASE WHEN retired.status='succeeded' THEN retired.last_error ELSE 'Superseded by pricing basis reset' END,
              payload=CASE WHEN retired.status='succeeded' THEN retired.payload||jsonb_build_object('supersededByReset',true) ELSE retired.payload END
              WHERE retired.kind=v_item.kind AND retired.league_id=v_target.league_id
                AND (retired.status IN ('pending','failed') OR (retired.status='succeeded'
                  AND NOT COALESCE((retired.payload->>'supersededByReset')::boolean,false)))
                AND retired.payload->>'day'=v_item.payload->>'day'
                AND (retired.payload->>'historyStage'='history' OR retired.payload ? 'historyAfter');
            EXIT;
          END IF;
        END IF;
      END LOOP;
    END IF;
    UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
      AND run.scan_complete AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND NOT (pending.status='dead' AND pending.last_error='Superseded by pricing basis reset')
        AND pending.status<>'succeeded' AND pending.payload->>'day'=run.revision)
      AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=progress.league_id
        WHERE progress.path='daily' AND progress.revision=run.revision
          AND (progress.band_basis='reset'
            OR (progress.priced_revision_min IS NOT NULL AND (
              progress.priced_revision_min IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_max IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_min IS DISTINCT FROM progress.priced_revision_max))
            OR (progress.band_basis IS NOT NULL AND progress.priced_revision_min IS NOT NULL
              AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id)
              AND progress.band_basis IS DISTINCT FROM (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
                ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(progress.league_id)))
            OR EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=progress.league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL))));
  END IF;
  IF v_item.kind='pick-predictions' THEN
    v_source:=v_item.payload->>'sourceVersion';
    IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL AND v_source IS NOT NULL AND EXISTS(
      SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=v_source
        AND run.generation=COALESCE(v_item.payload->>'generation','')) THEN
      IF EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=v_item.league_id) THEN
        -- Serialize evidence with eligibility writes and priced-input evidence through a durable league revision.
        INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(v_item.league_id,0)
          ON CONFLICT(league_id) DO NOTHING;
        SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
          WHERE league_id=v_item.league_id FOR UPDATE;
        v_selection:=private.pick_source_coverage(v_item.league_id,v_source);
        SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
          FROM public.get_dynasty_pick_values(v_item.league_id) INTO v_band_basis;
        SELECT COALESCE(bool_or(progress.saved AND progress.priced_revision_min=v_revision
          AND progress.priced_revision_max=v_revision AND progress.band_basis=v_band_basis),false),
          COALESCE(bool_or(progress.saved AND progress.priced_revision_min=v_revision
          AND progress.priced_revision_max=v_revision AND progress.band_basis=v_band_basis
          AND progress.validated>=(v_selection->>'total')::int),false)
          INTO v_saved,v_priced FROM private.pick_refresh_league_progress progress
          WHERE progress.path='source' AND progress.revision=v_source
            AND progress.generation=COALESCE(v_item.payload->>'generation','')
            AND progress.league_id=v_item.league_id;
        v_clean:=NOT EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=v_item.league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL));
        v_priced:=v_priced AND v_clean;
        INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,eligibility,
          eligibility_revision,unsupported,verified_at)
        VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,true,
          CASE WHEN v_item.pick_continued THEN 'unresolved'
            WHEN (v_selection->>'total')::int=0 AND NOT v_item.pick_unsupported AND v_saved THEN 'ineligible'
            WHEN NOT v_item.pick_unsupported AND (v_selection->>'total')::int>0
              AND (v_selection->>'missing')::int=0 AND v_priced THEN 'priced' ELSE 'unresolved' END,
          v_revision::text,v_revision,v_item.pick_unsupported,now())
        ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true,decision=EXCLUDED.decision,
          eligibility=EXCLUDED.eligibility,eligibility_revision=EXCLUDED.eligibility_revision,
          unsupported=EXCLUDED.unsupported,verified_at=now(),updated_at=now();
      END IF;
    END IF;
    -- The terminal transition is the durable point where the once-only source barrier is checked, so the
    -- parent and the final child cannot both see the other as unfinished and skip the release. A dead unit
    -- also rechecks so independent repairable gaps can drain.
    IF v_source IS NOT NULL AND v_item.status IN ('succeeded','dead') THEN
      PERFORM private.release_pick_prediction_refresh(v_source,false);
    END IF;
  END IF;
  IF v_item.status='succeeded' AND v_item.kind='trade-revaluation-scan'
    AND v_item.payload->>'sourcePublication'='true'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    UPDATE private.pick_refresh_runs run SET
      downstream_cursor=NULLIF(v_item.payload->>'nextSeason','')::uuid,
      updated_at=now(),last_progress_at=now()
      WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
        AND run.generation=COALESCE(v_item.payload->>'generation','')
        AND (run.downstream_cursor IS NULL OR NULLIF(v_item.payload->>'nextSeason','')::uuid>=run.downstream_cursor);
    PERFORM private.continue_pick_source_completion(v_item.payload->>'sourceVersion',v_item.id);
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
