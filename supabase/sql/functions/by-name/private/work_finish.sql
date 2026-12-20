-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_scope record; v_source text; v_selection jsonb; v_revision bigint; v_priced boolean:=false; v_band_basis text; v_saved boolean:=false; v_revision_ok boolean:=false;
BEGIN
  -- Source barrier mutations take the publication state before any work item, matching admission/save order.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_id
    AND (item.kind IN ('pick-predictions','pick-source-completion')
      OR (item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'))) THEN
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
  IF v_item.status='succeeded' AND v_item.kind='pick-slot-projections' THEN
    -- A changed effective band basis leaves history pages marked reset. Restart affected open pricing from a fresh
    -- current page before the daily run can complete, bounded per input revision.
    FOR v_scope IN
      SELECT progress.league_id,progress.recovery_attempts FROM private.pick_refresh_league_progress progress
      JOIN public.leagues league ON league.id=progress.league_id
      WHERE progress.path='daily' AND progress.revision=v_item.payload->>'day'
        AND (progress.band_basis='reset' OR (progress.band_basis IS NOT NULL
          AND progress.band_basis IS DISTINCT FROM (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
            ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(progress.league_id))))
        AND progress.recovery_attempts<3
      FOR UPDATE OF progress
    LOOP
      IF private.work_enqueue('pick-slot-projections',(v_item.payload->>'day')||':recover:'||v_scope.league_id::text||':'||
        (v_scope.recovery_attempts+1)::text,now(),jsonb_build_object('leagueId',v_scope.league_id,
          'day',v_item.payload->>'day'),v_scope.league_id) IS NOT NULL THEN
        UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_scope.recovery_attempts+1,
          recovery_revision=COALESCE((SELECT revision FROM private.pick_refresh_league_revisions
            WHERE league_id=v_scope.league_id),0),updated_at=now()
          WHERE path='daily' AND revision=v_item.payload->>'day' AND league_id=v_scope.league_id;
      END IF;
    END LOOP;
    UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
      AND run.scan_complete AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.id<>v_item.id AND pending.status<>'succeeded'
        AND pending.payload->>'day'=run.revision)
      AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        JOIN public.leagues league ON league.id=progress.league_id
        WHERE progress.path='daily' AND progress.revision=run.revision
          AND (progress.band_basis='reset' OR (progress.band_basis IS NOT NULL
            AND progress.band_basis IS DISTINCT FROM (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
              ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(progress.league_id)))));
  END IF;
  IF v_item.kind='pick-predictions' AND NOT v_item.pick_continued THEN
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
        INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,eligibility,
          eligibility_revision,unsupported,verified_at)
        VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,true,
          CASE WHEN (v_selection->>'total')::int=0 AND NOT v_item.pick_unsupported AND v_saved THEN 'ineligible'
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
