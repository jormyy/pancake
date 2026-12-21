-- Atomically reserve one extra source-driven trade re-analysis allowance per season and Eastern day. The queue row
-- lock serializes modern, legacy, replacement and retry enqueues, so the nightly schedule is.rearmed at most once.
CREATE OR REPLACE FUNCTION private.reserve_trade_reanalysis_day(p_season_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_day date:=(now() AT TIME ZONE 'America/New_York')::date; v_reserved uuid;
BEGIN
  UPDATE private.screen_refresh_queue queued SET source_analysis_date=v_day
    WHERE queued.league_season_id=p_season_id
      AND queued.source_analysis_date IS DISTINCT FROM v_day
    RETURNING queued.league_season_id INTO v_reserved;
  IF v_reserved IS NULL THEN RETURN false; END IF;
  UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
    FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=p_season_id
      AND trade.status IN ('pending','accepted');
  RETURN true;
END;
$$;
