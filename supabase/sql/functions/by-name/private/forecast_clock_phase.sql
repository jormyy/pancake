CREATE OR REPLACE FUNCTION private.forecast_clock_phase(elapsed_seconds numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path='' AS $$
  -- Without a scoring event, sample each 12-minute period, then each minute from the last
  -- two minutes of regulation through overtime. An unknown clock stays distinct from tipoff.
  SELECT CASE WHEN elapsed_seconds<2760 THEN floor(elapsed_seconds/720)
    ELSE 4+floor((elapsed_seconds-2760)/60) END;
$$;
