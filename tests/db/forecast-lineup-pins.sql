\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
\ir scheduler-chunk-support.sql
\ir forecast-worker-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-forecast-pins';
SET CONSTRAINTS ALL IMMEDIATE;
CREATE TEMP TABLE fixture AS SELECT f.*,gen_random_uuid() AS matchup,gen_random_uuid() AS other,
  gen_random_uuid() AS high,gen_random_uuid() AS low,gen_random_uuid() AS locked,
  (now() AT TIME ZONE 'America/New_York')::date AS day FROM pg_temp.rules_fixture(4,9583) f;
DO $$
DECLARE f record; home uuid; game uuid:=gen_random_uuid(); lease record; unpinned jsonb; frozen jsonb;
BEGIN
  SELECT * INTO f FROM fixture;
  home:=f.member_ids[1];
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  UPDATE public.leagues SET scoring_settings='{"points":1}' WHERE id=f.league_id;
  UPDATE public.lineup_optimizer_settings SET enabled=true WHERE league_id=f.league_id;
  DELETE FROM public.lineup_slot_templates WHERE league_id=f.league_id;
  INSERT INTO public.lineup_slot_templates(league_id,slot_type,slot_count) VALUES(f.league_id,'PG',1);
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES(9583,5,f.day-6,f.day);
  INSERT INTO public.players(id,first_name,last_name,nba_team,position,eligible_positions)
    VALUES(f.high,'First','Guard','SAS','PG',ARRAY['PG']),(f.low,'Second','Guard','BOS','PG','{}'::text[]),
      (f.locked,'Early','Starter','LAL','PG',ARRAY['PG']);
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,home,f.high,'draft'),(f.league_id,f.season_id,home,f.low,'draft');
  INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type,is_auto_set)
    VALUES(f.league_id,f.season_id,home,f.low,5,f.day,'PG',false);
  INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
    VALUES('002-guards',9583,5,f.day,now()+interval '3 hours','SAS','BOS','Scheduled');
  INSERT INTO public.sleeper_projection_rows(player_id,source_game_id,sleeper_id,season_year,week_number,game_date,team,opponent,
    points,rebounds,assists,steals,blocks,three_pointers_made,turnovers,field_goals_made,field_goals_attempted,
    free_throws_made,free_throws_attempted,three_pointers_attempted,minutes,last_modified,fetched_at)
    VALUES(f.high,'guards','first',9583,5,f.day,'SAS','BOS',50,4,8,2,0,4,3,15,28,6,8,9,38,1,now()),
      (f.low,'guards','second',9583,5,f.day,'BOS','SAS',10,4,8,2,0,4,3,15,28,6,8,9,38,1,now());
  INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
    VALUES(f.matchup,f.league_id,f.season_id,5,home,f.member_ids[2],15,25),
      (f.other,f.league_id,f.season_id,5,f.member_ids[3],f.member_ids[4],0,0);
  PERFORM pg_temp.capture('unpinned',f.matchup);
  PERFORM pg_temp.drain_forecast_chunks();
  SELECT * INTO STRICT lease FROM public.claim_matchup_forecasts(25) WHERE matchup_id=f.matchup;
  unpinned:=private.matchup_forecast_input_fingerprint(f.matchup);
  PERFORM public.set_lineup_player_pin(f.league_id,f.high,f.day,'bench');
  PERFORM private.assert_lineup_player_pins(f.league_id,f.season_id,home,f.day,
    jsonb_build_array(jsonb_build_object('player_id',f.low,'slot_type','PG')));
  PERFORM pg_temp.reject_rules(format('SELECT private.assert_lineup_player_pins(%L,%L,%L,%L,%L)',f.league_id,f.season_id,home,f.day,
    jsonb_build_array(jsonb_build_object('player_id',f.high,'slot_type','PG'))),'Lineup pins changed%','the optimizer may not start the 50');
  PERFORM pg_temp.check_rules(private.matchup_forecast_refresh_pending(f.matchup) AND NOT private.matchup_forecast_refresh_pending(f.other)
    AND unpinned->'inputs'<>private.matchup_forecast_input_fingerprint(f.matchup)->'inputs','pin alone invalidates only this matchup');
  PERFORM pg_temp.drain_forecast_chunks();
  PERFORM pg_temp.check_rules(NOT public.complete_matchup_forecast(f.matchup,lease.revision,lease.claim_token,
    jsonb_build_object('modelVersion','stale','teams','[{},{}]'::jsonb),now()+interval '1 hour'),'pin fences the unpinned worker');
  PERFORM pg_temp.capture('bench',f.matchup);
  PERFORM public.set_lineup_player_pin(f.league_id,f.high,f.day,'start');
  PERFORM pg_temp.check_rules(private.matchup_forecast_refresh_pending(f.matchup)
    AND (public.get_compact_matchup_forecast_context(f.matchup)#>>'{lineupPins,0,pin}')='start',
    'changing a pin wakes a warm matchup without rebuilding projections');
  PERFORM pg_temp.drain_forecast_chunks();
  PERFORM public.set_lineup_player_pin(f.league_id,f.high,f.day,NULL);
  PERFORM pg_temp.check_rules(private.matchup_forecast_refresh_pending(f.matchup)
    AND unpinned=private.matchup_forecast_input_fingerprint(f.matchup),'Auto restores the original fingerprint');
  PERFORM pg_temp.capture('cleared',f.matchup);
  UPDATE public.lineup_optimizer_settings SET enabled=false WHERE member_id=home;
  PERFORM pg_temp.capture('saved',f.matchup);
  UPDATE public.lineup_optimizer_settings SET enabled=true WHERE member_id=home;
  PERFORM public.set_lineup_player_pin(f.league_id,f.low,f.day,'start');
  PERFORM pg_temp.capture('start',f.matchup);
  PERFORM public.set_lineup_player_pin(f.league_id,f.low,f.day,NULL);
  PERFORM public.set_lineup_player_pin(f.league_id,f.high,f.day,'bench');
  INSERT INTO public.lineup_slot_templates(league_id,slot_type,slot_count) VALUES(f.league_id,'UTIL',1);
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,home,f.locked,'draft');
  INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type)
    VALUES(f.league_id,f.season_id,home,f.locked,5,f.day,'UTIL');
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status,live_stats_elapsed_seconds)
    VALUES(game,'002-frozen',9583,5,f.day,now()-interval '1 hour','LAL','GSW','InProgress',1440);
  frozen:=jsonb_build_object('gameId',game,'playerId',f.locked,'memberId',home,'date',f.day,'projection',50,'source','Sleeper (RotoWire)');
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,valid_until)
    VALUES(f.matchup,f.league_id,1,jsonb_build_object('games',jsonb_build_array(frozen)),now());
  UPDATE public.roster_players SET member_id=f.member_ids[2] WHERE player_id=f.locked;
  PERFORM pg_temp.drain_forecast_chunks();
  SELECT * INTO STRICT lease FROM public.claim_matchup_forecasts(25) WHERE matchup_id=f.matchup;
  UPDATE public.matchups SET home_points=16 WHERE id=f.matchup;
  PERFORM pg_temp.check_rules((public.get_matchup_forecast(f.matchup)->>'stale')::boolean
    AND NOT public.complete_matchup_forecast(f.matchup,lease.revision,lease.claim_token,
      jsonb_build_object('modelVersion','stale','teams','[{},{}]'::jsonb),now()+interval '1 hour'),'score correction fences pending forecast');
  PERFORM pg_temp.drain_forecast_chunks();
  PERFORM pg_temp.capture('joint',f.matchup);
END;
$$;
SELECT jsonb_agg(to_jsonb(c) ORDER BY id) AS inputs FROM cases c \gset
\setenv FORECAST_CASES :inputs
\set results `node supabase/tests/db/forecast-worker.mjs`
CREATE TEMP TABLE forecasts AS SELECT label,:'results'::jsonb->(id-1) AS result FROM cases;
SELECT pg_temp.check_rules(jsonb_array_length(result->'games')=1 AND result#>>'{games,0,playerId}'=
  CASE WHEN label IN ('unpinned','cleared') THEN high ELSE low END::text AND result#>'{teams,0,projectedFinal}'=
  CASE WHEN label IN ('unpinned','cleared') THEN '65' ELSE '25' END::jsonb,label)
FROM forecasts CROSS JOIN fixture WHERE label<>'joint';
SELECT pg_temp.check_rules((SELECT public.complete_matchup_forecast(f.matchup,l.revision,l.claim_token,r.result,now()+interval '1 hour')
  FROM public.claim_matchup_forecasts(25) l JOIN fixture f ON f.matchup=l.matchup_id
  CROSS JOIN forecasts r WHERE r.label='joint'),'publish fresh combined forecast');
SELECT pg_temp.check_rules(value->'stale'='false' AND value#>'{teams,0,projectedFinal}'='51' AND value#>'{teams,1,projectedFinal}'='25'
  AND jsonb_array_length(value->'games')=2 AND value->'games' @> jsonb_build_array(
    jsonb_build_object('memberId',member_ids[1],'playerId',locked,'projection',50,'remainingFraction',0.5),
    jsonb_build_object('memberId',member_ids[1],'playerId',low,'projection',10)), 'locked and pinned starters publish once for home')
FROM fixture CROSS JOIN LATERAL (SELECT public.get_matchup_forecast(matchup) AS value) q;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
