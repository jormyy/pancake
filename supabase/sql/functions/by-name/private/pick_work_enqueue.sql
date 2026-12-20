-- Shared admission for every pick queue producer. A call-scoped advisory lock holds the active pick window at
-- most 64 items total, 32 leaf units per path and 16 coordinators, leaving one total slot for the next coordinator.
CREATE OR REPLACE FUNCTION private.pick_work_enqueue(p_kind text,p_key text,p_due_at timestamptz,p_payload jsonb,p_league_id uuid,
  p_releasing_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_leaf_total integer; v_coord_total integer; v_path_total integer; v_result bigint; v_blocked boolean:=false;
BEGIN
  -- A session lock held only for this call prevents a cadence transaction from carrying the admission lock into
  -- dispatch work_claim where publication state is taken in the opposite order.
  PERFORM pg_advisory_lock(hashtextextended('private.pick_refresh_admission',0));
  BEGIN
    IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=p_kind AND retired_at IS NOT NULL) THEN v_blocked:=true;
    ELSIF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND key=p_key) THEN v_blocked:=true;
    ELSIF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND status IN ('pending','running','failed')
      AND id IS DISTINCT FROM p_releasing_work_id
      AND md5(payload::text)=md5(p_payload::text)) THEN v_blocked:=true;
    END IF;
    IF NOT v_blocked THEN
      SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
        count(*) FILTER (WHERE item.league_id IS NULL),
        count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind=p_kind)
        INTO v_leaf_total,v_coord_total,v_path_total
        FROM private.work_items item
        WHERE item.kind IN ('pick-slot-projections','pick-predictions')
          AND item.status IN ('pending','running','failed');
      IF p_league_id IS NOT NULL THEN
        IF v_path_total>=32 OR v_leaf_total+v_coord_total>=(CASE WHEN v_coord_total>0 THEN 63 ELSE 64 END) THEN v_blocked:=true; END IF;
      ELSIF v_leaf_total+v_coord_total>=64 OR v_coord_total>=16 THEN
        v_blocked:=true;
      END IF;
    END IF;
    IF NOT v_blocked THEN v_result:=private.work_enqueue(p_kind,p_key,p_due_at,p_payload,p_league_id); END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_advisory_unlock(hashtextextended('private.pick_refresh_admission',0));
    RAISE;
  END;
  PERFORM pg_advisory_unlock(hashtextextended('private.pick_refresh_admission',0));
  RETURN v_result;
END;
$$;
