-- Bounded indexed reconciliation: examine and requeue at most p_limit unfinished league records for a run.
-- Returns true only when no actionable unfinished record remains, using indexed decision/state rows not full scans.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_limit integer:=LEAST(GREATEST(p_limit,1),64); v_count integer:=0; v_done boolean; v_has_work boolean;
BEGIN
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
        OR progress.band_basis IS NULL OR progress.band_basis='reset' OR NOT progress.saved
        OR progress.band_basis IS DISTINCT FROM private.pick_band_digest(progress.league_id)
        OR private.pick_cleanup_gap(progress.league_id))
    ORDER BY CASE WHEN progress.saved AND progress.band_basis IS NOT NULL AND progress.band_basis<>'reset'
        AND (progress.decision IS NULL OR progress.decision='unresolved') THEN 0
      WHEN progress.saved AND progress.band_basis IS NOT NULL AND progress.band_basis<>'reset' THEN 1
      ELSE 2 END,
      progress.updated_at,progress.league_id LIMIT v_limit
  LOOP
    PERFORM private.pick_schedule_recheck(p_path,p_revision,p_generation,v_row.league_id);
    v_count:=v_count+1;
  END LOOP;
  v_done:=NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND private.pick_league_state(p_path,p_revision,p_generation,progress.league_id)->>'state'<>'done'
      LIMIT 1);
  -- A full page can retire already verified rows without reaching a later gap. When no active league unit will
  -- call back, persist one bounded next reconciliation pass so the remaining page is examined and closes the run.
  IF NOT v_done AND v_count>=v_limit THEN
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
  END IF;
  RETURN v_done;
END;
$$;
