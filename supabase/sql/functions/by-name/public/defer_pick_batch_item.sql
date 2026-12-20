-- Return a freshly attached batch child to due work without spending an attempt or recording a failure. Used when
-- the invocation cannot start expensive work inside its approved headroom.
CREATE OR REPLACE FUNCTION public.defer_pick_batch_item(p_work_id bigint,p_parent_work_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_parent_work_id) THEN RETURN false; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running'
    AND lease_until>clock_timestamp();
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running'
    AND lease_until>clock_timestamp() AND kind IN ('pick-slot-projections','pick-predictions');
  IF parent.id IS NULL OR item.id IS NULL OR item.lease_token IS DISTINCT FROM parent.lease_token
    THEN RETURN false; END IF;
  UPDATE private.work_items SET status='pending',attempts=GREATEST(attempts-1,0),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,pick_metrics_attempt=NULL,pick_unsupported=false,
    pick_continued=false,pick_saved=false
    WHERE id=p_work_id AND status='running' AND lease_token=parent.lease_token;
  RETURN FOUND;
END;
$$;
