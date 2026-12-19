CREATE OR REPLACE FUNCTION public.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL,
  p_priced integer DEFAULT 0,p_continued boolean DEFAULT false
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
    left(p_error,1000),p_priced,p_continued);
END;
$$;
