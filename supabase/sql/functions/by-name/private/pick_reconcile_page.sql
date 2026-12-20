-- Bounded hybrid reconciliation. First page indexed durable-outstanding rows (static missing proof, invalidated
-- basis, deferral exhaustion or recovery cap) in an updated_at order without digest reads or a CASE sort, and
-- requeue them. Clean rows are then walked by indexed league-id cursor in bounded pages to detect band, cleanup
-- or stale-source changes; dirty rows are not checked twice. A run closes only from durable evidence.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_run private.pick_refresh_runs%ROWTYPE; v_limit integer:=LEAST(GREATEST(p_limit,1),64);
  v_count integer:=0; v_page_count integer:=0; v_scan_limit integer:=1; v_last uuid;
  v_dirty boolean:=false; v_repair boolean:=false; v_has_work boolean;
  v_pass_dirty boolean; v_pass_repair boolean; v_more boolean; v_start_seq bigint; v_work bigint;
  v_dirty_remaining boolean;
BEGIN
  SELECT * INTO v_run FROM private.pick_refresh_runs run
    WHERE run.path=p_path AND run.revision=p_revision
      AND (p_path='daily' OR run.generation=COALESCE(p_generation,''))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_start_seq:=v_run.reconcile_start_seq;
  IF v_run.reconcile_after IS NOT NULL AND v_run.reconcile_start_seq IS DISTINCT FROM v_run.recheck_seq THEN
    -- A correction landed between pages; the old prefix cannot certify the newer sequence, so restart.
    UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
      reconcile_start_seq=recheck_seq,updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    v_run.reconcile_after:=NULL; v_run.reconcile_dirty:=false; v_run.reconcile_repair:=false;
    v_run.reconcile_start_seq:=v_run.recheck_seq; v_start_seq:=v_run.recheck_seq;
  ELSIF v_run.reconcile_after IS NULL AND v_run.reconcile_start_seq IS DISTINCT FROM v_run.recheck_seq THEN
    v_start_seq:=v_run.recheck_seq;
  END IF;
  -- Indexed outstanding page: only static dirty records appear in the partial index; the few recovery-cap rows
  -- still evaluate digest equality, while ordinary clean rows never enter this query.
  FOR v_row IN SELECT progress.league_id FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND (progress.decision IS NULL OR progress.decision='unresolved' OR progress.band_basis IS NULL
        OR progress.band_basis='reset' OR NOT progress.saved OR progress.defer_exhausted)
      AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id
        AND (league.deleted_at IS NULL OR p_path='source'))
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=progress.league_id)
      AND (NOT progress.defer_exhausted OR progress.band_basis='reset'
        OR (progress.defer_basis IS NOT NULL
          AND progress.defer_basis IS DISTINCT FROM private.pick_band_digest(progress.league_id)))
      AND NOT (progress.decision='unresolved' AND progress.unsupported
        AND progress.eligibility_revision>=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
          WHERE rev.league_id=progress.league_id),0))
      AND NOT (progress.recovery_basis IS NOT NULL AND COALESCE(progress.decision,'unresolved')='unresolved' AND (
        (progress.recovery_basis LIKE p_revision||':'||COALESCE(p_generation,'')||':'||
            COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
              WHERE rev.league_id=progress.league_id),0)::text||':'||private.pick_band_digest(progress.league_id)||'|%'
          AND COALESCE(NULLIF(split_part(progress.recovery_basis,'|',3),'')::integer,
            progress.recovery_attempts,0)>=3)
        OR COALESCE(NULLIF(split_part(progress.recovery_basis,'|',2),'')::integer,0)>=9))
    ORDER BY progress.updated_at,progress.league_id LIMIT v_limit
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
        v_work:=private.pick_work_enqueue('pick-slot-projections',
          p_revision||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      ELSE
        v_work:=private.pick_work_enqueue('pick-predictions',
          'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
            'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      END IF;
      IF v_work IS NULL THEN
        UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
          WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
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
      AND NOT (
        ((progress.decision IS NULL OR progress.decision='unresolved') AND progress.recovery_basis IS NULL)
        OR progress.band_basis IS NULL OR progress.band_basis='reset' OR NOT progress.saved
        OR progress.defer_exhausted)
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
      AND NOT (
        ((progress.decision IS NULL OR progress.decision='unresolved') AND progress.recovery_basis IS NULL)
        OR progress.band_basis IS NULL OR progress.band_basis='reset' OR NOT progress.saved
        OR progress.defer_exhausted)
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
  SELECT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND (progress.decision IS NULL OR progress.decision='unresolved' OR progress.band_basis IS NULL
        OR progress.band_basis='reset' OR NOT progress.saved OR progress.defer_exhausted)
      AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id
        AND (league.deleted_at IS NULL OR p_path='source'))
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=progress.league_id)) INTO v_dirty_remaining;
  v_pass_dirty:=v_run.reconcile_dirty OR v_dirty OR v_dirty_remaining;
  v_pass_repair:=v_run.reconcile_repair OR v_repair;
  IF v_page_count>=v_scan_limit AND v_more THEN
    UPDATE private.pick_refresh_runs SET reconcile_after=v_last,reconcile_dirty=v_pass_dirty,
      reconcile_repair=v_pass_repair,reconcile_start_seq=v_start_seq,coordinator_failures=0,coordinator_retry_pending=false,
      alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
      alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    IF NOT v_has_work THEN
      IF p_path='daily' THEN
        v_work:=private.pick_work_enqueue('pick-slot-projections',
          p_revision||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      ELSE
        v_work:=private.pick_work_enqueue('pick-predictions',
          'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
            'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      END IF;
      IF v_work IS NULL THEN
        UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
          WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
      END IF;
    END IF;
    RETURN false;
  END IF;
  IF NOT v_pass_dirty THEN
    -- The run row is locked for the whole pass and the starting sequence must still be current, so an
    -- interleaved correction can never be certified by an older prefix.
    UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
      reconcile_seq=v_run.recheck_seq,recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),coordinator_failures=0,coordinator_retry_pending=false,
      alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
      alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND recheck_seq=v_start_seq;
    RETURN FOUND;
  END IF;
  UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
    reconcile_start_seq=recheck_seq,coordinator_failures=0,coordinator_retry_pending=false,
      alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
      alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
    WHERE path=p_path AND revision=p_revision;
  IF v_pass_repair AND NOT v_has_work THEN
    IF p_path='daily' THEN
      v_work:=private.pick_work_enqueue('pick-slot-projections',
        p_revision||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    ELSE
      v_work:=private.pick_work_enqueue('pick-predictions',
        'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
          'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    END IF;
    IF v_work IS NULL THEN
      UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
        WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
    END IF;
  END IF;
  RETURN false;
END;
$$;
