CREATE OR REPLACE FUNCTION public.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL,
  p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,p_unsupported_revision bigint DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN
    -- An abandoned superseded source unit returns quietly instead of turning into a failure alarm.
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id
      AND (item.status='dead' OR item.status='running')
      AND (item.last_error LIKE 'Superseded source publication%'
        OR (item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL
          AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
              AND state.content_sha256=item.payload->>'sourceVersion')
            OR COALESCE(item.payload->>'generation','')<>private.pick_source_generation())))) THEN RETURN; END IF;
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
    left(p_error,1000),p_priced,p_continued,p_unsupported_revision);
END;
$$;
