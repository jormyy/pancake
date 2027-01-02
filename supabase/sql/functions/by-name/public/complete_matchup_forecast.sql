-- Canonical SQL source for public.complete_matchup_forecast.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.complete_matchup_forecast(
  p_matchup_id uuid, p_revision bigint, p_claim_token uuid, p_forecast jsonb, p_valid_until timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued private.matchup_forecast_queue%ROWTYPE; forecast_league_id uuid; final_until timestamptz;
BEGIN
  SELECT league.id INTO forecast_league_id FROM public.leagues league
  JOIN public.matchups matchup ON matchup.league_id=league.id
  WHERE matchup.id=p_matchup_id FOR KEY SHARE OF league;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.matchups matchup
  WHERE matchup.id=p_matchup_id AND matchup.league_id=forecast_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO queued FROM private.matchup_forecast_queue WHERE matchup_id=p_matchup_id FOR UPDATE;
  IF NOT FOUND OR queued.claim_token IS DISTINCT FROM p_claim_token OR queued.claimed_revision IS DISTINCT FROM p_revision THEN RETURN false; END IF;
  IF queued.revision<>p_revision OR private.matchup_forecast_refresh_pending(p_matchup_id) THEN
    UPDATE private.matchup_forecast_queue SET claim_token=NULL,claimed_at=NULL,claimed_revision=NULL WHERE matchup_id=p_matchup_id;
    RETURN false;
  END IF;
  IF jsonb_typeof(p_forecast) IS DISTINCT FROM 'object' OR p_forecast->>'modelVersion' IS NULL
    OR jsonb_typeof(p_forecast->'teams') IS DISTINCT FROM 'array' OR jsonb_array_length(p_forecast->'teams')<>2 THEN
    RAISE EXCEPTION 'A complete versioned forecast is required.' USING ERRCODE='22023';
  END IF;
  -- A finished matchup's forecast stays current until retention removes it, 7 days after its last week ends.
  SELECT GREATEST((week.week_end+8)::timestamp AT TIME ZONE 'America/New_York',now()+interval '1 day') INTO final_until
  FROM public.matchups matchup JOIN public.league_seasons season ON season.id=matchup.league_season_id
  JOIN public.season_weeks week ON week.season_year=season.season_year
    AND week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
  WHERE matchup.id=p_matchup_id AND matchup.is_finalized;
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,calculated_at,valid_until)
  VALUES(p_matchup_id,forecast_league_id,p_revision,p_forecast,now(),COALESCE(final_until,
      GREATEST(LEAST(COALESCE(p_valid_until,now()+interval '1 day'),
        (queued.claimed_fingerprint->>'validUntil')::timestamptz),now()+interval '1 second')))
  ON CONFLICT(matchup_id) DO UPDATE SET input_revision=EXCLUDED.input_revision,forecast=EXCLUDED.forecast,
    calculated_at=EXCLUDED.calculated_at,valid_until=EXCLUDED.valid_until;
  UPDATE private.matchup_forecast_queue SET dirty=false,claim_token=NULL,claimed_at=NULL,claimed_revision=NULL,last_error=NULL,
    computed_fingerprint=queued.claimed_fingerprint,claimed_fingerprint=NULL,
    finalized=(SELECT is_finalized FROM public.matchups WHERE id=p_matchup_id),
    available_at=now()+interval '30 minutes'
  WHERE matchup_id=p_matchup_id;
  IF (SELECT is_finalized FROM public.matchups WHERE id=p_matchup_id) THEN
    DELETE FROM private.forecast_refresh_requests WHERE matchup_id=p_matchup_id;
  END IF;
  RETURN true;
END;
$$;
