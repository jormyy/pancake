-- Bounded indexed reconciliation: examine and requeue at most p_limit unfinished league records for a run.
-- Returns true only when no actionable unfinished record remains, using indexed decision/state rows not full scans.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_limit integer:=LEAST(GREATEST(p_limit,1),64);
BEGIN
  FOR v_row IN SELECT progress.league_id FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND NOT (progress.decision='unresolved' AND progress.unsupported)
      AND NOT (COALESCE(progress.recovery_attempts,0)>=3
        AND (progress.recovery_basis LIKE p_revision||':'||COALESCE(p_generation,'')||':'||
            COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
              WHERE rev.league_id=progress.league_id),0)::text||':'||private.pick_band_digest(progress.league_id)||'|%'
          OR COALESCE(NULLIF(split_part(progress.recovery_basis,'|',2),'')::integer,0)>=9))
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
  END LOOP;
  RETURN NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
      AND private.pick_league_state(p_path,p_revision,p_generation,progress.league_id)->>'state'<>'done'
      LIMIT 1);
END;
$$;
