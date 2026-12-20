-- Canonical SQL source for private.enqueue_cadenced_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.
-- A cadenced root carries the period it was queued for in its payload, so a delayed first invocation
-- resumes that period instead of silently admitting the next day's date.
CREATE OR REPLACE FUNCTION private.enqueue_cadenced_work(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_kind record; v_local timestamp; v_period timestamp; v_key text; v_payload jsonb; v_work bigint;
BEGIN
  FOR v_kind IN SELECT kind,cadence,due_offset,cadence_zone,schedule_payload FROM private.work_kinds
    WHERE cadence IS NOT NULL AND retired_at IS NULL ORDER BY kind LOOP
    v_local:=p_now AT TIME ZONE v_kind.cadence_zone;
    v_period:=date_bin(v_kind.cadence,v_local,timestamp '2000-01-03 00:00');
    IF v_local>=v_period+v_kind.due_offset THEN
      v_payload:=COALESCE(v_kind.schedule_payload,'{}'::jsonb);
      IF v_kind.cadence>=interval '1 day' THEN
        v_key:=v_period::date::text;
        IF v_kind.kind='pick-slot-projections' THEN
          v_payload:=v_payload||jsonb_build_object('day',v_period::date::text);
        END IF;
      ELSE
        v_key:=v_period::text;
        IF v_kind.kind='pick-slot-projections' THEN
          v_payload:=v_payload||jsonb_build_object('period',v_period::text);
        END IF;
      END IF;
      IF v_kind.kind='pick-slot-projections' THEN
        -- A normal minute tick finds the day already queued or completed; it must not take publication or run
        -- locks, so dispatch cannot wait on this tick behind a foreground invalidation.
        IF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND (item.key=v_key OR (item.payload->>'day'=v_key AND item.status IN ('pending','running','failed')))) THEN
          -- Publication state, run, then admission matches publication, recheck and finish lock order. Take the
          -- stronger row lock here because dispatch later claims work in the same transaction and must not upgrade
          -- a held SHARE while an invalidation holds SHARE and waits for this daily run.
          PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR UPDATE;
          PERFORM private.ensure_pick_refresh_run('daily',v_key);
          PERFORM 1 FROM private.pick_refresh_runs run
            WHERE run.path='daily' AND run.revision=v_key FOR UPDATE;
          IF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
            AND (item.key=v_key OR (item.payload->>'day'=v_key AND item.status IN ('pending','running','failed')))) THEN
            v_work:=private.pick_work_enqueue(v_kind.kind,v_key,p_now,v_payload,NULL::uuid);
            IF v_work IS NULL THEN
              UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
                WHERE path='daily' AND revision=v_key;
            END IF;
          END IF;
        END IF;
      ELSE
        PERFORM private.work_enqueue(v_kind.kind,v_key,p_now,v_payload);
      END IF;
    END IF;
  END LOOP;
END;
$$;
