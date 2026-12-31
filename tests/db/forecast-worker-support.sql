CREATE TEMP TABLE cases(id serial, label text, direct jsonb, prepared jsonb, packed jsonb);
CREATE FUNCTION pg_temp.capture(label text, matchup uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE direct jsonb;
BEGIN
  direct:=private.compute_matchup_forecast_context(matchup);
  IF public.get_matchup_forecast_context(matchup)-'seasonAverages' IS DISTINCT FROM direct THEN
    RAISE EXCEPTION 'Public and direct readers disagree: %',label;
  END IF;
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  INSERT INTO cases(label,direct,prepared,packed) VALUES(label,direct,
    public.get_prepared_matchup_forecast_context(matchup),public.get_compact_matchup_forecast_context(matchup));
END;
$$;
