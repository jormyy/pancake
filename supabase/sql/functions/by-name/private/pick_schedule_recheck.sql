-- Requeue one league for the shared completion rule when proof is absent or stale. Durable attempts live on the
-- progress record (not queue keys that age out), keyed per effective revision and band basis, capped at three.
CREATE OR REPLACE FUNCTION private.pick_schedule_recheck(p_path text,p_revision text,p_generation text,p_league_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state jsonb; v_row private.pick_refresh_league_progress%ROWTYPE; v_identity text; v_attempt integer;
  v_total integer; v_stored text; v_work bigint; v_scope bigint;
BEGIN
  v_state:=private.pick_league_state(p_path,p_revision,p_generation,p_league_id);
  IF v_state->>'state'='done' THEN
    UPDATE private.pick_refresh_league_progress progress
      SET decision=CASE WHEN COALESCE((v_state->>'total')::int,0)>0 THEN 'priced' ELSE 'ineligible' END,
        saved=true,band_basis=COALESCE(v_state->>'basis',band_basis),
        priced_revision_min=COALESCE((v_state->>'revision')::bigint,priced_revision_min),
        priced_revision_max=COALESCE((v_state->>'revision')::bigint,priced_revision_max),
        recovery_attempts=0,recovery_revision=NULL,recovery_basis=NULL,updated_at=now()
      WHERE progress.path=p_path AND progress.revision=p_revision
        AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id
        AND (progress.decision IS NULL OR progress.decision='unresolved'
          OR progress.band_basis IS DISTINCT FROM COALESCE(v_state->>'basis',progress.band_basis)
          OR progress.recovery_attempts<>0 OR progress.recovery_basis IS NOT NULL);
    RETURN true;
  END IF;
  IF v_state->>'state'='unsupported' THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind=CASE WHEN p_path='source' THEN 'pick-predictions' ELSE 'pick-slot-projections' END
    AND active.league_id=p_league_id AND active.status IN ('pending','running','failed')
    AND (CASE WHEN p_path='source' THEN active.payload->>'sourceVersion'=p_revision
        AND COALESCE(active.payload->>'generation','')=COALESCE(p_generation,'')
      ELSE active.payload->>'day'=p_revision
      END)) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_row FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_identity:=p_revision||':'||COALESCE(p_generation,'')||':'||(v_state->>'revision')||':'||(v_state->>'basis');
  -- recovery_basis stores identity|sequence|attempts so A→B→A reverses get fresh per-basis attempts under a durable
  -- bounded total sequence that survives queue pruning.
  IF COALESCE(v_row.recovery_basis,'') LIKE v_identity||'|%' THEN
    v_attempt:=v_row.recovery_attempts+1;
    v_total:=COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',2),'')::integer,0)+1;
  ELSE
    v_attempt:=1;
    v_total:=CASE WHEN COALESCE(v_row.recovery_basis,'') LIKE '%|%|%'
      THEN COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',2),'')::integer,0)+1
      ELSE COALESCE(v_row.recovery_attempts,0)+1 END;
  END IF;
  v_stored:=v_identity||'|'||v_total||'|'||v_attempt;
  IF v_attempt>3 OR v_total>9 THEN
    UPDATE private.pick_refresh_league_progress SET band_basis='reset',recovery_attempts=LEAST(GREATEST(v_attempt,3),9),
      recovery_revision=(v_state->>'revision')::bigint,recovery_basis=v_identity||'|'||v_total||'|'||v_attempt,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
    RETURN false;
  END IF;
  IF p_path='daily' THEN
    v_work:=private.work_enqueue('pick-slot-projections',
      (p_revision)||':recover:'||p_league_id::text||':'||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'day',p_revision),p_league_id);
  ELSE
    v_work:=private.work_enqueue('pick-predictions',
      'source:'||p_revision||':'||COALESCE(p_generation,'')||':recover:'||p_league_id::text||':'
        ||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'sourceVersion',p_revision,
        'generation',COALESCE(p_generation,'')),p_league_id);
  END IF;
  IF v_work IS NULL THEN RETURN false; END IF;
  UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_attempt,
    recovery_revision=(v_state->>'revision')::bigint,recovery_basis=v_stored,updated_at=now()
    WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
  RETURN false;
END;
$$;
