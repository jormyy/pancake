-- Requeue one league for the shared completion rule when proof is absent or stale. Durable attempts live on the
-- progress record (not queue keys that age out), keyed per effective revision and band basis, capped at three.
CREATE OR REPLACE FUNCTION private.pick_schedule_recheck(p_path text,p_revision text,p_generation text,p_league_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state jsonb; v_decision jsonb; v_attempt integer; v_total integer; v_stored text; v_expected_source text;
  v_work bigint; v_old_terminal text; v_old_changed bigint;
BEGIN
  -- Match the stable run-before-progress lock order used by saves and terminal outcomes.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=p_path AND run.revision=p_revision
    AND (p_path<>'source' OR run.generation=COALESCE(p_generation,'')) FOR UPDATE;
  v_state:=private.pick_league_state(p_path,p_revision,p_generation,p_league_id);
  IF v_state->>'state'='done' AND COALESCE((v_state->>'removed')::boolean,false) THEN
    -- Retire removed league rows with complete terminal evidence so candidate filters no longer select them; a later
    -- restoration or season change makes the removed basis differ from the live digest and schedules them again.
    UPDATE private.pick_refresh_league_progress progress SET decision='ineligible',saved=true,band_basis='removed',
      priced_revision_min=0,priced_revision_max=0,defer_stage=NULL,defer_cursor=NULL,defer_count=0,defer_until=NULL,
      defer_exhausted=false,defer_basis=NULL,
      recovery_attempts=0,
      recovery_basis=CASE WHEN progress.recovery_basis IS NOT NULL
        THEN split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)||'|0'
        ELSE NULL END,updated_at=now()
      WHERE progress.path=p_path AND progress.revision=p_revision
        AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id;
    RETURN true;
  END IF;
  IF v_state->>'state'='done' THEN
    UPDATE private.pick_refresh_league_progress progress
      SET decision=CASE WHEN COALESCE((v_state->>'projectionOnly')::boolean,false) THEN 'projection-only'
          WHEN COALESCE((v_state->>'total')::int,0)>0 THEN 'priced' ELSE 'ineligible' END,
        saved=true,band_basis=COALESCE(v_state->>'basis',band_basis),
        priced_revision_min=COALESCE((v_state->>'revision')::bigint,priced_revision_min),
        priced_revision_max=COALESCE((v_state->>'revision')::bigint,priced_revision_max),
        defer_stage=NULL,defer_cursor=NULL,defer_count=0,defer_until=NULL,defer_exhausted=false,defer_basis=NULL,
        recovery_attempts=0,
        recovery_basis=CASE WHEN progress.recovery_basis IS NOT NULL
          THEN split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)||'|0'
          ELSE NULL END,
        updated_at=now()
      WHERE progress.path=p_path AND progress.revision=p_revision
        AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id
        AND (progress.decision IS NULL OR progress.decision='unresolved'
          OR progress.band_basis IS DISTINCT FROM COALESCE(v_state->>'basis',progress.band_basis)
          OR (progress.recovery_basis IS NOT NULL AND progress.recovery_basis NOT LIKE '%|0'));
    RETURN true;
  END IF;
  IF v_state->>'state'='unsupported' THEN RETURN false; END IF;
  -- A changed effective band basis (including a floor-only change without a numeric revision bump) rearms a
  -- deferral-exhausted league so corrected inputs become runnable again.
  UPDATE private.pick_refresh_league_progress progress SET defer_stage=NULL,defer_cursor=NULL,defer_count=0,
    defer_until=NULL,defer_exhausted=false,defer_basis=NULL,updated_at=now()
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id
      AND progress.defer_exhausted
      AND (progress.band_basis='reset' OR (progress.defer_basis IS NOT NULL
        AND progress.defer_basis IS DISTINCT FROM private.pick_band_digest(p_league_id)));
  IF EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress WHERE progress.path=p_path
    AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
    AND progress.league_id=p_league_id AND progress.defer_exhausted) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind=CASE WHEN p_path='source' THEN 'pick-predictions' ELSE 'pick-slot-projections' END
    AND active.league_id=p_league_id AND active.status IN ('pending','running','failed')
    AND (CASE WHEN p_path='source' THEN active.payload->>'sourceVersion'=p_revision
        AND COALESCE(active.payload->>'generation','')=COALESCE(p_generation,'')
      ELSE active.payload->>'day'=p_revision
      END)) THEN
    RETURN false;
  END IF;
  IF p_path='daily' THEN
    SELECT state.content_sha256 INTO v_expected_source FROM private.trade_value_sync_state state WHERE state.id;
    IF v_expected_source IS NOT NULL THEN
      SELECT progress.terminal_state,progress.changed INTO v_old_terminal,v_old_changed
        FROM private.pick_refresh_league_progress progress
        WHERE progress.path='daily' AND progress.revision=p_revision AND progress.generation=''
          AND progress.league_id=p_league_id
          AND progress.source_version IS NOT NULL AND progress.source_version IS DISTINCT FROM v_expected_source
        FOR UPDATE;
      IF FOUND THEN
        IF v_old_terminal IS NOT NULL THEN
          -- Reverse the prior terminal contribution atomically before clearing it so one league is never counted twice.
          UPDATE private.pick_refresh_runs run SET
            processed=run.processed-CASE WHEN v_old_terminal='processed' THEN 1 ELSE 0 END,
            unchanged=run.unchanged-CASE WHEN v_old_terminal='processed' AND v_old_changed=0 THEN 1 ELSE 0 END,
            stale=run.stale-CASE WHEN v_old_terminal='stale' THEN 1 ELSE 0 END,
            failed=run.failed-CASE WHEN v_old_terminal='failed' THEN 1 ELSE 0 END,
            unsupported=run.unsupported-CASE WHEN v_old_terminal='unsupported' THEN 1 ELSE 0 END,
            updated_at=now()
            WHERE run.path='daily' AND run.revision=p_revision AND run.generation='';
        END IF;
        UPDATE private.pick_refresh_league_progress progress SET stage='current',stage_cursor=NULL,
          source_version=NULL,priced_revision_min=NULL,priced_revision_max=NULL,validated=0,validated_ids='{}'::uuid[],
          decision=NULL,terminal_state=NULL,band_basis='reset',updated_at=now()
          WHERE progress.path='daily' AND progress.revision=p_revision AND progress.generation=''
            AND progress.league_id=p_league_id;
      END IF;
    END IF;
  END IF;
  v_decision:=private.pick_recovery_allowance(p_path,p_revision,p_generation,p_league_id);
  IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN false; END IF;
  v_attempt:=(v_decision->>'attempt')::integer;
  v_total:=(v_decision->>'total')::integer;
  v_stored:=v_decision->>'stored';
  IF p_path='daily' THEN
    v_work:=private.pick_work_enqueue('pick-slot-projections',
      (p_revision)||':recover:'||p_league_id::text||':'||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'day',p_revision),p_league_id);
  ELSE
    v_work:=private.pick_work_enqueue('pick-predictions',
      'source:'||p_revision||':'||COALESCE(p_generation,'')||':recover:'||p_league_id::text||':'
        ||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'sourceVersion',p_revision,
        'generation',COALESCE(p_generation,'')),p_league_id);
  END IF;
  IF v_work IS NULL THEN RETURN false; END IF;
  UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_attempt,
    recovery_revision=COALESCE((v_state->>'revision')::bigint,recovery_revision),
    recovery_basis=v_stored,updated_at=now()
    WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
  RETURN false;
END;
$$;
