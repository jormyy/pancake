-- Retention deletes the forecast queue rows of matchups whose week ended more than seven days ago. Those finished
-- matchups then counted as due for the rest of the season, so every roster or score change walked the league at once.
BEGIN;
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-forecast-finished-weeks';
\ir rules-support.sql
DO $$
DECLARE
  f record; v_old uuid:=gen_random_uuid(); v_recent uuid:=gen_random_uuid(); v_current uuid:=gen_random_uuid();
  v_today date:=(now() AT TIME ZONE 'America/New_York')::date; v_tonight timestamptz:=now()+interval '5 hours'; v_due timestamptz;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9883);
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
    VALUES(9883,1,v_today-21,v_today-15),(9883,2,v_today-9,v_today-3),(9883,3,v_today-1,v_today+5);
  INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,is_finalized)
    VALUES(v_old,f.league_id,f.season_id,1,f.member_ids[1],f.member_ids[2],true),
          (v_recent,f.league_id,f.season_id,2,f.member_ids[2],f.member_ids[1],true),
          (v_current,f.league_id,f.season_id,3,f.member_ids[1],f.member_ids[2],false);
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
    VALUES(gen_random_uuid(),'002-wk3-'||gen_random_uuid(),9883,3,v_today,v_tonight,'BOS','NYK','Scheduled');
  -- The current week already has its forecast, so it waits for tonight's tipoff.
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,calculated_at,valid_until)
    VALUES(v_current,f.league_id,1,'{"status":"available"}',now(),now()+interval '1 day');
  -- As retention leaves them: the week that ended long ago has no queue row.
  DELETE FROM private.matchup_forecast_queue WHERE matchup_id IN (v_old,v_recent);
  DELETE FROM private.forecast_refresh_requests WHERE league_id=f.league_id OR matchup_id IN (v_old,v_recent,v_current);

  SELECT due_at INTO v_due FROM private.matchup_forecast_schedule WHERE matchup_id=v_recent;
  PERFORM pg_temp.check_rules(v_due<=now(),'a matchup whose week ended three days ago is due for its final forecast');
  SELECT due_at INTO v_due FROM private.matchup_forecast_schedule WHERE matchup_id=v_old;
  PERFORM pg_temp.check_rules(v_due IS NULL,'a matchup whose week ended fifteen days ago is no longer due ('||COALESCE(v_due::text,'not due')||')');

  -- Once the recent week has its final forecast, the league's next walk waits for tonight's tipoff.
  INSERT INTO private.matchup_forecast_queue(matchup_id,revision,dirty,finalized,input_fingerprint,computed_fingerprint)
    VALUES(v_recent,1,false,true,private.matchup_forecast_input_fingerprint(v_recent),private.matchup_forecast_input_fingerprint(v_recent));
  PERFORM private.queue_matchup_forecasts(f.league_id);
  SELECT available_at INTO v_due FROM private.forecast_refresh_requests WHERE scope='league:'||f.league_id;
  PERFORM pg_temp.check_rules(v_due=v_tonight,
    'a change in a league whose finished weeks have their forecasts waits for the next tipoff ('||COALESCE(v_due::text,'no request')||')');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
