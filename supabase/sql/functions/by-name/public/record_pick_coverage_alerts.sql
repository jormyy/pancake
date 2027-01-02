-- Persist one failed monitoring record per newly stale, missed, absent or unsupported coverage state. The minute
-- dispatcher calls this independently of pick coordinators, so paused or shed schedules still raise their alert.
CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0; due_day date; due_at timestamptz; v_zone text; v_offset interval;
BEGIN
  -- Never wait behind dispatch holding run rows: a concurrent poll skips and retries on the next minute tick.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.record_pick_coverage_alerts',0)) THEN RETURN 0; END IF;
  FOR line IN SELECT path,revision,generation,alert FROM public.pick_refresh_dashboard(true) WHERE alert IS NOT NULL LOOP
    IF line.alert IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted') THEN
      -- Durable exhaustion is claimed only while the locked run still holds that exact state; a concurrent
      -- recovery that already cleared it must never be overwritten by this snapshot.
      UPDATE private.pick_refresh_runs SET alert_notified_at=now(),updated_at=now()
        WHERE path=line.path AND revision=line.revision AND generation=line.generation
          AND alert_state=line.alert AND alert_notified_at IS NULL;
      IF FOUND THEN
        INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
          VALUES('pick-coverage-alert','failed',p_now,p_now,0,
            left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
        recorded:=recorded+1;
      END IF;
    ELSE
      UPDATE private.pick_refresh_runs SET alert_state=line.alert,alerted_at=now(),alert_notified_at=now(),updated_at=now()
        WHERE path=line.path AND revision=line.revision AND generation=line.generation
          AND alert_state IS DISTINCT FROM line.alert
          AND COALESCE(alert_state,'') NOT IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted');
      IF FOUND THEN
        INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
          VALUES('pick-coverage-alert','failed',p_now,p_now,0,
            left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
        recorded:=recorded+1;
      END IF;
    END IF;
  END LOOP;
  -- Clear only confirmed recoveries: completed transient coverage notifications no longer apply, and open runs
  -- clear when the dashboard still contains their row with no alert. Durable exhaustion markers stay until the
  -- owning workflow clears them.
  UPDATE private.pick_refresh_runs run SET alert_state=NULL,alerted_at=NULL,alert_notified_at=NULL,updated_at=now()
    WHERE run.alert_state IS NOT NULL
      AND run.alert_state NOT IN ('superseded','trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted')
      AND (run.completed_at IS NOT NULL
        OR EXISTS(SELECT 1 FROM public.pick_refresh_dashboard(true) current_line
          WHERE current_line.path=run.path AND current_line.revision=run.revision
            AND current_line.generation=run.generation AND current_line.alert IS NULL));
  -- Absent daily coverage: no run row exists after the work kind's own scheduled offset in its cadence zone.
  SELECT cadence_zone,due_offset INTO v_zone,v_offset FROM private.work_kinds WHERE kind='pick-slot-projections';
  v_zone:=COALESCE(v_zone,'America/New_York'); v_offset:=COALESCE(v_offset,interval '5 hours');
  due_day:=(p_now AT TIME ZONE v_zone)::date;
  due_at:=((due_day::timestamp+v_offset) AT TIME ZONE v_zone);
  IF p_now>=due_at
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily' AND run.revision=due_day::text)
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NULL
      AND ((item.status='running' AND item.lease_until>p_now)
        OR (item.status='pending' AND item.created_at>p_now-interval '15 minutes'))
      AND (item.payload->>'day'=due_day::text OR item.key=due_day::text)) THEN
    IF NOT EXISTS(SELECT 1 FROM public.sync_runs recorded_run WHERE recorded_run.function_name='pick-coverage-alert'
      AND recorded_run.error='absent-coverage: daily pick refresh '||due_day::text
      AND recorded_run.started_at>p_now-interval '20 hours') THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('pick-coverage-alert','failed',p_now,p_now,0,
          'absent-coverage: daily pick refresh '||due_day::text);
      recorded:=recorded+1;
    END IF;
  END IF;
  RETURN recorded;
END;
$$;
