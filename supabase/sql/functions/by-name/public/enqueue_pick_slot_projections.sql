-- Admit one bounded, stable indexed page of the day this scan started. Coordinators count against the shared
-- active window and only one pending coordinator per day is kept; the scan cursor rotates around a persistent
-- resume point so sustained overload still reaches every league.
CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date; target uuid; new_units integer := 0; active integer; path_active integer; coord_active integer; available integer;
  parent bigint; work bigint; has_more boolean; page jsonb; targets uuid[]; run private.pick_refresh_runs%ROWTYPE;
BEGIN
  SELECT COALESCE(item.payload->>'day',CASE WHEN item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN item.key END)::date INTO run_day
    FROM private.work_items item
    WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
      AND (item.payload->>'day' IS NOT NULL OR item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      AND item.status='running' AND item.lease_until>clock_timestamp()
    ORDER BY item.id DESC LIMIT 1;
  run_day:=COALESCE(run_day,(now() AT TIME ZONE 'America/New_York')::date);
  PERFORM private.ensure_pick_refresh_run('daily',run_day::text);
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path='daily' AND revision=run_day::text FOR UPDATE;
  IF run.scan_complete THEN
    -- A deletion or corrected input can invalidate a day after its scan finished. Re-enter here as a bounded
    -- coordinator reconciliation so the open day can complete once no unfinished unit or stale basis remains.
    UPDATE private.pick_refresh_runs day SET completed_at=now(),updated_at=now()
      WHERE day.path='daily' AND day.revision=run_day::text AND day.scan_complete AND day.completed_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NOT NULL AND item.payload->>'day'=day.revision AND item.status<>'succeeded'
          AND NOT (item.status='dead' AND item.last_error='Superseded by pricing basis reset'))
        AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
          LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=progress.league_id
          WHERE progress.path='daily' AND progress.revision=day.revision
            AND (progress.band_basis='reset'
              OR (progress.priced_revision_min IS NOT NULL AND (
                progress.priced_revision_min IS DISTINCT FROM COALESCE(rev.revision,0)
                OR progress.priced_revision_max IS DISTINCT FROM COALESCE(rev.revision,0)
                OR progress.priced_revision_min IS DISTINCT FROM progress.priced_revision_max))));
    RETURN 0;
  END IF;
  -- Coordinators count only a bounded share of the global window, so overdue day/publication roots can never
  -- consume every league slot; league leaves keep their full 32-unit path capacity.
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind='pick-slot-projections'),
    count(*) FILTER (WHERE item.league_id IS NULL) INTO active,path_active,coord_active
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32-path_active,48-active));
  page:=private.pick_refresh_next_page('daily',run_day::text,'',available);
  targets:=ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
  FOREACH target IN ARRAY targets LOOP
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
      VALUES('daily',run_day::text,'',target,true)
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true;
    work:=private.work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
      jsonb_build_object('leagueId',target,'day',run_day),target);
    IF work IS NOT NULL THEN
      new_units:=new_units+1;
      UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
        WHERE path='daily' AND revision=run_day::text;
    END IF;
  END LOOP;
  has_more:=(page->>'more')::boolean;
  UPDATE private.pick_refresh_runs SET scan_complete=NOT has_more,continuation_seq=continuation_seq+1,updated_at=now(),
    last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END,
    completed_at=CASE WHEN completed_at IS NULL AND NOT has_more
      AND NOT EXISTS(SELECT 1 FROM private.work_items item
        WHERE item.kind='pick-slot-projections' AND item.league_id IS NOT NULL AND item.payload->>'day'=run_day::text
          AND item.status<>'succeeded'
          AND NOT (item.status='dead' AND item.last_error='Superseded by pricing basis reset'))
      AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=progress.league_id
        WHERE progress.path='daily' AND progress.revision=run_day::text
          AND (progress.band_basis='reset'
            OR (progress.priced_revision_min IS NOT NULL AND (
              progress.priced_revision_min IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_max IS DISTINCT FROM COALESCE(rev.revision,0)
              OR progress.priced_revision_min IS DISTINCT FROM progress.priced_revision_max))))
      THEN now() ELSE completed_at END
    WHERE path='daily' AND revision=run_day::text;
  SELECT id INTO parent FROM private.work_items item WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
    AND item.status='running' ORDER BY item.id DESC LIMIT 1;
  -- Keep coordinator work inside its reserved share of the window; older queued coordinators for other
  -- revisions coalesce away so a backlog of delayed days cannot grow the queue or starve league leaves.
  IF coord_active>=16 THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,last_error='Coalesced overdue pick coordinator'
    WHERE id IN (SELECT item.id FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL AND item.status='pending'
        AND NOT (item.payload->>'day'=run_day::text)
      ORDER BY item.id LIMIT coord_active-15);
  END IF;
  IF has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.status IN ('pending','running','failed') AND item.payload->>'day'=run_day::text
    AND COALESCE(item.id,0)<>COALESCE(parent,0)) THEN
    PERFORM private.work_enqueue('pick-slot-projections',
      run_day::text||':coordinator:'||(run.continuation_seq+1)::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('day',run_day,'coordinator',true,'fromWorkId',COALESCE(parent,0),'after',run.scan_after));
  END IF;
  RETURN new_units;
END;
$$;
