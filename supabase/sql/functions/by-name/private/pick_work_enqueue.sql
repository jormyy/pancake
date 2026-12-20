-- Shared admission for every pick queue producer. Under one transaction advisory lock the active pick window holds
-- at most 64 items in total, at most 32 leaf units per path, and at most 16 coordinators, so scans, cadence,
-- publication, wake/retry, invalidation, reconciliation and continuations cannot oversubscribe it or starve leaves.
CREATE OR REPLACE FUNCTION private.pick_work_enqueue(p_kind text,p_key text,p_due_at timestamptz,p_payload jsonb,p_league_id uuid,
  p_releasing_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_leaf_total integer; v_coord_total integer; v_path_total integer; v_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=p_kind AND retired_at IS NOT NULL) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND key=p_key) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND status IN ('pending','running','failed')
    AND id IS DISTINCT FROM p_releasing_work_id
    AND md5(payload::text)=md5(p_payload::text)) THEN RETURN NULL; END IF;
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind=p_kind)
    INTO v_leaf_total,v_coord_total,v_path_total
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions')
      AND item.status IN ('pending','running','failed')
      AND item.id IS DISTINCT FROM p_releasing_work_id;
  IF v_leaf_total+v_coord_total>=64 THEN RETURN NULL; END IF;
  IF p_league_id IS NOT NULL THEN
    IF v_path_total>=32 THEN RETURN NULL; END IF;
  ELSIF v_coord_total>=16 THEN
    RETURN NULL;
  END IF;
  v_id:=private.work_enqueue(p_kind,p_key,p_due_at,p_payload,p_league_id);
  RETURN v_id;
END;
$$;
