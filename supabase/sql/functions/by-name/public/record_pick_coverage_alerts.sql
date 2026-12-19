-- Persist one failed monitoring record per newly stale run; the ordinary queue item itself has already succeeded safely.
CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0;
BEGIN
  FOR line IN SELECT path,revision,alert FROM public.pick_refresh_dashboard() WHERE alert IS NOT NULL LOOP
    UPDATE private.pick_refresh_runs SET alert_state=line.alert,alerted_at=now(),updated_at=now()
      WHERE path=line.path AND revision=line.revision AND alert_state IS DISTINCT FROM line.alert;
    IF FOUND THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('pick-coverage-alert','failed',now(),now(),0,
          left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
      recorded:=recorded+1;
    END IF;
  END LOOP;
  RETURN recorded;
END;
$$;
