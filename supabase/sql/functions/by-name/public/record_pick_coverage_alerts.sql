-- Persist one failed monitoring record per newly stale, missed, absent or unsupported coverage state. The minute
-- dispatcher calls this independently of pick coordinators, so paused or shed schedules still raise their alert.
CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0; due_day date;
BEGIN
  FOR line IN SELECT path,revision,alert FROM public.pick_refresh_dashboard() WHERE alert IS NOT NULL LOOP
    UPDATE private.pick_refresh_runs SET alert_state=line.alert,alerted_at=now(),updated_at=now()
      WHERE path=line.path AND revision=line.revision AND alert_state IS DISTINCT FROM line.alert;
    IF FOUND THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('pick-coverage-alert','failed',p_now,p_now,0,
          left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
      recorded:=recorded+1;
    END IF;
  END LOOP;
  -- Absent daily coverage: no run row exists for the Eastern day after the 03:00 scheduled grace window.
  due_day:=(p_now AT TIME ZONE 'America/New_York')::date;
  IF p_now>=((due_day::timestamp+time '03:00') AT TIME ZONE 'America/New_York')
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily' AND run.revision=due_day::text) THEN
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
