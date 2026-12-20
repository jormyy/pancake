-- Bounded hybrid reconciliation over raw indexed progress pages. Each page examines at most its limit of primary-key
-- ordered progress rows, advances the cursor through skipped or excluded rows, and evaluates band digests only for
-- the bounded raw page (exhausted rows never force an unbounded pre-LIMIT scan). A run closes only from durable
-- evidence covering the current recheck sequence.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_run private.pick_refresh_runs%ROWTYPE; v_limit integer:=LEAST(GREATEST(p_limit,1),64); v_high_water uuid;
  v_count integer:=0; v_batch integer:=0; v_last uuid; v_more_raw boolean:=false;
  v_dirty boolean:=false; v_repair boolean:=false; v_has_work boolean;
  v_pass_dirty boolean; v_pass_repair boolean; v_start_seq bigint; v_work bigint;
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
  IF v_run.reconcile_seq>=v_run.recheck_seq AND v_run.reconcile_after IS NULL THEN RETURN true; END IF;
  v_high_water:=v_run.reconcile_high_water;
  FOR v_row IN
    WITH raw AS MATERIALIZED (
      SELECT progress.* FROM private.pick_refresh_league_progress progress
      WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
        AND (v_run.reconcile_after IS NULL OR progress.league_id>v_run.reconcile_after)
      ORDER BY progress.league_id
      LIMIT 129
    )
    SELECT raw.league_id,
      (raw.decision IS NULL OR raw.decision='unresolved' OR raw.band_basis IS NULL
        OR raw.band_basis='reset' OR NOT raw.saved OR raw.defer_exhausted) AS outstanding,
      CASE WHEN (raw.decision IS NULL OR raw.decision='unresolved' OR raw.band_basis IS NULL
        OR raw.band_basis='reset' OR NOT raw.saved OR raw.defer_exhausted) THEN
        EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=raw.league_id
          AND (league.deleted_at IS NULL OR p_path='source'))
        AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=raw.league_id)
        AND (NOT raw.defer_exhausted OR raw.band_basis='reset'
          OR (raw.defer_basis IS NOT NULL AND raw.defer_basis IS DISTINCT FROM private.pick_band_digest(raw.league_id)))
        AND NOT (raw.decision='unresolved' AND raw.unsupported
          AND raw.eligibility_revision>=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
            WHERE rev.league_id=raw.league_id),0))
        AND NOT (raw.recovery_basis IS NOT NULL AND (
          (raw.recovery_basis LIKE p_revision||':'||COALESCE(p_generation,'')||':'||
              COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
                WHERE rev.league_id=raw.league_id),0)::text||':'||private.pick_band_digest(raw.league_id)||'|%'
            AND COALESCE(NULLIF(split_part(raw.recovery_basis,'|',3),'')::integer,
              raw.recovery_attempts,0)>=3)
          OR COALESCE(NULLIF(split_part(raw.recovery_basis,'|',2),'')::integer,0)>=9))
      ELSE false END AS actionable
    FROM raw ORDER BY raw.league_id
  LOOP
    v_batch:=v_batch+1;
    IF v_batch>128 THEN v_more_raw:=true; EXIT; END IF;
    IF v_row.outstanding AND NOT v_row.actionable THEN
      v_last:=v_row.league_id; CONTINUE;
    END IF;
    IF v_count>=v_limit THEN v_more_raw:=true; EXIT; END IF;
    v_last:=v_row.league_id; v_count:=v_count+1;
    IF NOT private.pick_schedule_recheck(p_path,p_revision,p_generation,v_row.league_id) THEN
      -- Only capacity/active refusals of a runnable league stay durable; exhausted recovery denials must not spin.
      IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.league_id=v_row.league_id
          AND active.kind=CASE WHEN p_path='source' THEN 'pick-predictions' ELSE 'pick-slot-projections' END
          AND active.status IN ('pending','running','failed')
          AND (CASE WHEN p_path='source' THEN active.payload->>'sourceVersion'=p_revision
              AND COALESCE(active.payload->>'generation','')=COALESCE(p_generation,'')
            ELSE active.payload->>'day'=p_revision END))
        OR COALESCE((private.pick_recovery_allowance(p_path,p_revision,p_generation,v_row.league_id)->>'allowed')::boolean,false) THEN
        v_dirty:=true; v_repair:=true;
      END IF;
    END IF;
  END LOOP;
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
  IF v_more_raw THEN
    UPDATE private.pick_refresh_runs SET reconcile_after=v_last,reconcile_dirty=v_pass_dirty,
      reconcile_repair=v_pass_repair,reconcile_start_seq=v_start_seq,
      reconcile_high_water=CASE WHEN reconcile_high_water IS NULL OR v_last>reconcile_high_water THEN v_last ELSE reconcile_high_water END,
      coordinator_failures=CASE WHEN v_high_water IS NOT NULL AND v_last>v_high_water THEN 0 ELSE coordinator_failures END,
      coordinator_retry_pending=CASE WHEN v_pass_repair AND v_has_work THEN true
        WHEN v_high_water IS NOT NULL AND v_last>v_high_water THEN false ELSE coordinator_retry_pending END,
      alert_state=CASE WHEN v_high_water IS NOT NULL AND v_last>v_high_water AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      updated_at=now()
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
      reconcile_high_water=NULL,reconcile_seq=v_run.recheck_seq,recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),coordinator_failures=0,coordinator_retry_pending=false,
      alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
      alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND recheck_seq=v_start_seq;
    RETURN FOUND;
  END IF;
  UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
    reconcile_start_seq=recheck_seq,updated_at=now()
    WHERE path=p_path AND revision=p_revision;
  IF v_pass_repair AND v_has_work THEN
    UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
  END IF;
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
