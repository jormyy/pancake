-- Canonical SQL source for private.work_claim.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_claim(p_limit integer DEFAULT 64)
RETURNS SETOF private.work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_budget integer; v_count integer:=0; v_expired integer:=0; v_expired_after bigint:=0; v_expired_at timestamptz;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  -- Reclaim expired leases one row at a time; source work acquires publication state before locking the work row.
  LOOP
    v_expired:=v_expired+1; EXIT WHEN v_expired>500;
    SELECT * INTO v_item FROM private.work_items WHERE status='running' AND lease_until<=now()
      AND (v_expired_at IS NULL OR (lease_until,id)>(v_expired_at,v_expired_after))
      ORDER BY lease_until,id LIMIT 1;
    EXIT WHEN NOT FOUND;
    v_expired_after:=v_item.id; v_expired_at:=v_item.lease_until;
    IF v_item.kind IN ('pick-predictions','pick-source-completion')
      OR (v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true') THEN
      PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
    END IF;
    SELECT locked.* INTO v_item FROM private.work_items locked WHERE locked.id=v_item.id
      AND locked.status='running' AND locked.lease_until<=now() FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    UPDATE private.work_items SET lease_until=now()+interval '1 second' WHERE id=v_item.id;
    PERFORM private.work_finish(v_item.id,v_item.lease_token,'Worker lease expired');
  END LOOP;
  v_budget:=greatest(0,least(p_limit,4-(SELECT count(DISTINCT lease_token)::integer FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())));
  IF v_budget=0 THEN RETURN; END IF;
  WHILE v_count<v_budget LOOP
    SELECT item.* INTO v_item FROM private.work_items item
      JOIN private.work_kinds kind ON kind.kind=item.kind AND kind.retired_at IS NULL
      CROSS JOIN LATERAL (
        SELECT CASE WHEN item.kind='matchup-forecasts' THEN
          (EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=now())
            OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=now()))
          AND NOT EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=now()
            AND NOT private.matchup_forecast_refresh_pending(matchup_id)
            AND (claimed_at IS NULL OR claimed_at<now()-interval '3 minutes'))
          ELSE item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan',
            'pick-slot-projections','pick-predictions','pick-source-completion') END AS background
      ) priority
    WHERE item.status IN ('pending','failed') AND item.due_at<=now()
      AND (item.kind<>'pick-predictions' OR (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
        AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        OR (COALESCE(item.payload->>'generation','')='' AND item.league_id IS NULL
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))))
      AND (item.kind NOT IN('pick-slot-projections','pick-predictions','pick-source-completion') OR NOT EXISTS(
        SELECT 1 FROM private.work_items running_pick WHERE running_pick.kind IN('pick-slot-projections','pick-predictions','pick-source-completion')
          AND running_pick.status='running' AND running_pick.lease_until>clock_timestamp()))
      AND (item.kind NOT IN('forecast-inputs','notification-scan') OR
        (SELECT count(DISTINCT lease_token) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<3)
      AND (item.kind<>'trade-revaluation' OR
        (NOT EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation'
          AND running.status='running' AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM item.league_id)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_leagues pace WHERE pace.league_id=item.league_id AND pace.next_allowed_at>now())))
    ORDER BY CASE WHEN item.kind='live-poll' THEN 0 ELSE 1 END,priority.background,CASE WHEN priority.background THEN kind.last_claimed_at END NULLS FIRST,item.due_at,item.id
    LIMIT 1 FOR UPDATE OF item SKIP LOCKED;
    EXIT WHEN NOT FOUND;
    IF v_item.kind='trade-revaluation' THEN
      IF EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation' AND running.status='running'
        AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM v_item.league_id) THEN CONTINUE; END IF;
      IF v_item.league_id IS NOT NULL THEN
        INSERT INTO private.trade_revaluation_leagues AS pace(league_id,next_allowed_at)
          VALUES(v_item.league_id,clock_timestamp()+interval '1 minute')
          ON CONFLICT(league_id) DO UPDATE SET next_allowed_at=EXCLUDED.next_allowed_at
          WHERE pace.next_allowed_at<=clock_timestamp();
        IF NOT FOUND THEN CONTINUE; END IF;
      END IF;
    END IF;
    IF v_item.kind IN ('pick-predictions','pick-source-completion')
      OR (v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true') THEN
      PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
    END IF;
    UPDATE private.work_items item SET status='running',attempts=attempts+1,
      lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+CASE WHEN item.kind='pre-tipoff-policy' THEN interval '45 seconds' ELSE interval '5 minutes' END,
      invocation_key=NULL,pick_metrics_attempt=NULL,pick_unsupported=false,pick_continued=false,pick_saved=false
      WHERE item.id=v_item.id RETURNING item.* INTO v_item;
    IF FOUND THEN
      IF v_item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan','matchup-forecasts',
        'pick-slot-projections','pick-predictions','pick-source-completion') THEN
        UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=v_item.kind;
      END IF;
      RETURN NEXT v_item;
      v_count:=v_count+1;
    END IF;
  END LOOP;
END;
$$;
