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
  -- Serialize capacity accounting across both pick admission paths so shared 64-unit and per-path 32-league
  -- limits cannot be oversubscribed by concurrent scans, publications, invalidation or continuations.
  run_day:=COALESCE(run_day,(now() AT TIME ZONE 'America/New_York')::date);
  PERFORM private.ensure_pick_refresh_run('daily',run_day::text);
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path='daily' AND revision=run_day::text FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF run.scan_complete THEN
    -- Deletion or input changes can reopen a scanned day. The shared completion rule queues missing repairs and
    -- closes the day only when every league is proven; an exhausted or unsupported gap stays visibly open.
    IF run.completed_at IS NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NOT NULL AND item.payload->>'day'=run_day::text
      AND item.status IN ('pending','running','failed')) THEN
      IF private.pick_reconcile_page('daily',run_day::text,'',32) THEN
        UPDATE private.pick_refresh_runs day SET completed_at=now(),updated_at=now()
          WHERE day.path='daily' AND day.revision=run_day::text AND day.scan_complete AND day.completed_at IS NULL;
      END IF;
    END IF;
    RETURN 0;
  END IF;
  -- Coordinators count only a bounded share of the global window, so overdue day/publication roots can never
  -- consume every league slot; league leaves keep their full 32-unit path capacity.
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind='pick-slot-projections'),
    count(*) FILTER (WHERE item.league_id IS NULL) INTO active,path_active,coord_active
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32-path_active,GREATEST(64-active-coord_active-(CASE WHEN coord_active>0 THEN 1 ELSE 0 END),0)));
  page:=private.pick_refresh_next_page('daily',run_day::text,'',available);
  targets:=ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
  FOREACH target IN ARRAY targets LOOP
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
      VALUES('daily',run_day::text,'',target,true)
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true;
    work:=private.pick_work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
      jsonb_build_object('leagueId',target,'day',run_day),target);
    IF work IS NOT NULL THEN
      new_units:=new_units+1;
      UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
        WHERE path='daily' AND revision=run_day::text;
    END IF;
  END LOOP;
  has_more:=(page->>'more')::boolean;
  UPDATE private.pick_refresh_runs SET scan_complete=NOT has_more,continuation_seq=continuation_seq+1,updated_at=now(),
    coordinator_failures=CASE WHEN new_units>0 THEN 0 ELSE coordinator_failures END,
    coordinator_retry_pending=CASE WHEN new_units>0 THEN false ELSE coordinator_retry_pending END,
    alert_state=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
    alerted_at=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
    alert_notified_at=CASE WHEN new_units>0 AND alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
    last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='daily' AND revision=run_day::text;
  -- When the scan is complete and no league unit remains, apply the shared completion rule before closing the day.
  IF NOT has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NOT NULL AND item.payload->>'day'=run_day::text AND item.status IN ('pending','running','failed')) THEN
    IF private.pick_reconcile_page('daily',run_day::text,'',32) THEN
      UPDATE private.pick_refresh_runs day SET completed_at=now(),coordinator_failures=0,coordinator_retry_pending=false,
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
        updated_at=now()
        WHERE day.path='daily' AND day.revision=run_day::text AND day.scan_complete AND day.completed_at IS NULL;
    END IF;
  END IF;
  SELECT id INTO parent FROM private.work_items item WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
    AND item.status='running' ORDER BY item.id DESC LIMIT 1;
  -- Keep coordinator work inside its reserved share of the window; older queued coordinators for other
  -- revisions coalesce away so a backlog of delayed days cannot grow the queue or starve league leaves.
  IF coord_active>=16 THEN
    -- Coalesce only duplicate pending coordinators that already have another active coordinator for the same
    -- unfinished day, so a cross-day sweep never removes the last durable wakeup of another open run.
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,last_error='Coalesced duplicate pick coordinator'
    WHERE id IN (SELECT item.id FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL AND item.status='pending'
        AND COALESCE(item.payload->>'day','')<>run_day::text
        AND EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='pick-slot-projections'
          AND other.league_id IS NULL AND other.id<>item.id AND other.status IN ('pending','running','failed')
          AND other.payload->>'day'=item.payload->>'day'
          AND (other.status='running' OR other.id>item.id))
        AND EXISTS(SELECT 1 FROM private.pick_refresh_runs candidate_run WHERE candidate_run.path='daily'
          AND candidate_run.revision=item.payload->>'day' AND candidate_run.completed_at IS NULL)
      ORDER BY item.id LIMIT coord_active-15);
  END IF;
  IF has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.status IN ('pending','running','failed') AND item.payload->>'day'=run_day::text
    AND COALESCE(item.id,0)<>COALESCE(parent,0)) THEN
    work:=private.pick_work_enqueue('pick-slot-projections',
      run_day::text||':coordinator:'||(run.continuation_seq+1)::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('day',run_day,'coordinator',true,'fromWorkId',COALESCE(parent,0),'after',run.scan_after),NULL::uuid);
    IF work IS NULL THEN
      UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,updated_at=now()
        WHERE path='daily' AND revision=run_day::text;
    END IF;
  END IF;
  RETURN new_units;
END;
$$;
