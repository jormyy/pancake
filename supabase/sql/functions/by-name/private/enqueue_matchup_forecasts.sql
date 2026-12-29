-- Canonical SQL source for private.enqueue_matchup_forecasts.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.enqueue_matchup_forecasts(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE started timestamptz; chunk jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=p_now)
    OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=p_now) THEN
    -- A busy dispatcher can keep all three input slots occupied for several minutes. If the
    -- last turn missed this SQL-only work, start no more chunks after 5% of the two-second
    -- dispatch budget. Keep the queued continuation and all Edge claims on the ordinary path.
    IF EXISTS(SELECT 1 FROM private.work_items item JOIN private.work_kinds kind USING(kind)
      WHERE item.kind='forecast-inputs' AND item.status='pending' AND kind.retired_at IS NULL
        AND item.due_at<date_trunc('minute',p_now)) THEN
      BEGIN
        started:=clock_timestamp();
        FOR step IN 1..25 LOOP
          EXIT WHEN clock_timestamp()-started>=interval '100 milliseconds' OR private.turn_blocks_a_request();
          chunk:=private.complete_forecast_input_chunk();
          EXIT WHEN NOT (chunk->>'remaining')::boolean;
        END LOOP;
      EXCEPTION WHEN OTHERS THEN
        -- The leased worker owns failure accounting and backoff. Do not abort live dispatch.
        RAISE WARNING 'Forecast catch-up deferred to the queued input worker: %',SQLERRM;
      END;
    ELSE
      PERFORM private.work_enqueue('forecast-inputs',date_trunc('minute',p_now)::text,p_now,'{"schedulerChunk":"forecasts"}');
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=p_now
    AND (SELECT due_at FROM private.matchup_forecast_schedule schedule WHERE schedule.matchup_id=private.matchup_forecast_queue.matchup_id)<=p_now
    AND NOT private.matchup_forecast_refresh_pending(matchup_id)
    AND (claimed_at IS NULL OR claimed_at<p_now-interval '3 minutes')) THEN
    PERFORM private.work_enqueue('matchup-forecasts',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;
