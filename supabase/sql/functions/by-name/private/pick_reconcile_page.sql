-- Bounded hybrid reconciliation. First page indexed durable-outstanding rows (missing proof, revision mismatch,
-- exhausted recovery or invalidated basis) and requeue them without computing bands or cleanup. Only when none
-- remain, walk clean rows by indexed league-id cursor in bounded pages to detect band or cleanup changes. A run
-- closes from durable evidence: no outstanding row and a complete clean pass over the current recheck sequence.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_run private.pick_refresh_runs%ROWTYPE; v_limit integer:=LEAST(GREATEST(p_limit,1),64);
  v_count integer:=0; v_page_count integer:=0; v_scan_limit integer:=1; v_last uuid;
  v_dirty boolean:=false; v_repair boolean:=false; v_has_work boolean;
  v_pass_dirty boolean; v_pass_repair boolean; v_more boolean;
BEGIN
  SELECT * INTO v_run FROM private.pick_refresh_runs run
    WHERE run.path=p_path AND run.revision=p_revision
      AND (p_path='daily' OR run.generation=COALESCE(p_generation,''))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Indexed outstanding page: durable missing or invalidated proof needs no band digest or cleanup check.
  FOR v_row IN SELECT progress.league_id FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id
        AND (league.deleted_at IS NULL OR p_path='source'))
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=progress.league_id)
      AND (NOT progress.defer_exhausted OR progress.band_basis='reset'
        OR (progress.defer_basis IS NOT NULL
          AND progress.defer_basis IS DISTINCT FROM private.pick_band_digest(progress.league_id)))
      AND NOT (progress.decision='unresolved' AND progress.unsupported
        AND progress.eligibility_revision>=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
          WHERE rev.league_id=progress.league_id),0))
      AND NOT (
        (progress.recovery_basis LIKE p_revision||':'||COALESCE(p_generation,'')||':'||
            COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
              WHERE rev.league_id=progress.league_id),0)::text||':'||private.pick_band_digest(progress.league_id)||'|%'
          AND COALESCE(NULLIF(split_part(progress.recovery_basis,'|',3),'')::integer,
            progress.recovery_attempts,0)>=3)
        OR COALESCE(NULLIF(split_part(progress.recovery_basis,'|',2),'')::integer,0)>=9)
      AND (progress.decision IS NULL OR progress.decision='unresolved'
        OR progress.priced_revision_min IS DISTINCT FROM progress.priced_revision_max
        OR progress.priced_revision_max IS DISTINCT FROM COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
          WHERE rev.league_id=progress.league_id),0)
        OR progress.band_basis IS NULL OR progress.band_basis='reset' OR NOT progress.saved)
    ORDER BY CASE WHEN progress.saved AND progress.band_basis IS NOT NULL AND progress.band_basis<>'reset'
        AND (progress.decision IS NULL OR progress.decision='unresolved') THEN 0
      WHEN progress.saved AND progress.band_basis IS NOT NULL AND progress.band_basis<>'reset' THEN 1
      ELSE 2 END,
      progress.updated_at,progress.league_id LIMIT v_limit
  LOOP
    PERFORM private.pick_schedule_recheck(p_path,p_revision,p_generation,v_row.league_id);
    v_count:=v_count+1;
  END LOOP;
  IF v_count>=v_limit THEN
    IF p_path='daily' THEN
      SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NOT NULL AND item.payload->>'day'=p_revision
        AND item.status IN ('pending','running','failed')) INTO v_has_work;
    ELSE
      SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
        AND item.league_id IS NOT NULL AND item.payload->>'sourceVersion'=p_revision
        AND COALESCE(item.payload->>'generation','')=COALESCE(p_generation,'')
        AND item.status IN ('pending','running','failed')) INTO v_has_work;
    END IF;
    IF NOT v_has_work THEN
      IF p_path='daily' THEN
        PERFORM private.pick_work_enqueue('pick-slot-projections',
          p_revision||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      ELSE
        PERFORM private.pick_work_enqueue('pick-predictions',
          'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
            'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      END IF;
    END IF;
    RETURN false;
  END IF;
  -- Durable evidence: a clean full pass already covers the current recheck sequence.
  IF v_run.reconcile_seq>=v_run.recheck_seq AND v_run.reconcile_after IS NULL THEN RETURN true; END IF;
  -- Bounded clean scan: only paged rows compute band and cleanup evidence.
  v_scan_limit:=GREATEST(v_limit-v_count,1);
  FOR v_row IN SELECT progress.league_id FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND (v_run.reconcile_after IS NULL OR progress.league_id>v_run.reconcile_after)
      AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id
        AND (league.deleted_at IS NULL OR p_path='source'))
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=progress.league_id)
    ORDER BY progress.league_id LIMIT v_scan_limit
  LOOP
    IF NOT private.pick_schedule_recheck(p_path,p_revision,p_generation,v_row.league_id) THEN
      v_dirty:=true;
      IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN p_path='daily'
          THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND item.league_id=v_row.league_id AND item.status IN ('pending','running','failed')
        AND (CASE WHEN p_path='daily' THEN item.payload->>'day'=p_revision
          ELSE item.payload->>'sourceVersion'=p_revision
            AND COALESCE(item.payload->>'generation','')=COALESCE(p_generation,'') END)) THEN
        v_repair:=true;
      END IF;
    END IF;
    v_page_count:=v_page_count+1;
    v_last:=v_row.league_id;
  END LOOP;
  SELECT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND v_last IS NOT NULL AND progress.league_id>v_last
      AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id
        AND (league.deleted_at IS NULL OR p_path='source'))
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=progress.league_id)) INTO v_more;
  IF p_path='daily' THEN
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NOT NULL AND item.payload->>'day'=p_revision
      AND item.status IN ('pending','running','failed')) INTO v_has_work;
  ELSE
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.league_id IS NOT NULL AND item.payload->>'sourceVersion'=p_revision
      AND COALESCE(item.payload->>'generation','')=COALESCE(p_generation,'')
      AND item.status IN ('pending','running','failed')) INTO v_has_work;
  END IF;
  v_pass_dirty:=v_run.reconcile_dirty OR v_dirty;
  v_pass_repair:=v_run.reconcile_repair OR v_repair;
  IF v_page_count>=v_scan_limit AND v_more THEN
    UPDATE private.pick_refresh_runs SET reconcile_after=v_last,reconcile_dirty=v_pass_dirty,
      reconcile_repair=v_pass_repair,updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    IF NOT v_has_work THEN
      IF p_path='daily' THEN
        PERFORM private.pick_work_enqueue('pick-slot-projections',
          p_revision||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      ELSE
        PERFORM private.pick_work_enqueue('pick-predictions',
          'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
            'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      END IF;
    END IF;
    RETURN false;
  END IF;
  IF NOT v_pass_dirty THEN
    -- The run row is locked for the whole pass, so the recheck sequence cannot move mid-pass.
    UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
      reconcile_seq=v_run.recheck_seq,updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    RETURN true;
  END IF;
  UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,updated_at=now()
    WHERE path=p_path AND revision=p_revision;
  IF v_pass_repair AND NOT v_has_work THEN
    IF p_path='daily' THEN
      PERFORM private.pick_work_enqueue('pick-slot-projections',
        p_revision||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    ELSE
      PERFORM private.pick_work_enqueue('pick-predictions',
        'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
          'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    END IF;
  END IF;
  RETURN false;
END;
$$;
