CREATE OR REPLACE FUNCTION public.finish_pick_batch_item(
  p_work_id bigint,p_parent_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_parent_work_id) THEN RETURN false; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running' AND lease_until>clock_timestamp();
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp();
  IF parent.id IS NULL OR item.id IS NULL OR item.lease_token IS DISTINCT FROM parent.lease_token THEN RETURN false; END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,left(p_error,1000));
  RETURN private.work_finish(p_work_id,parent.lease_token,p_error);
END;
$$;
