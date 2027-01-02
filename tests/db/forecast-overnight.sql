\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
\ir scheduler-chunk-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-forecast-overnight';
SET CONSTRAINTS ALL IMMEDIATE;
DO $$
DECLARE
  f record; matchup uuid:=gen_random_uuid(); next_matchup uuid:=gen_random_uuid(); game uuid:=gen_random_uuid();
  starter uuid:=gen_random_uuid(); opponent uuid:=gen_random_uuid(); day date:=(now() AT TIME ZONE 'America/New_York')::date-1;
  tip timestamptz:=(day+time '22:30') AT TIME ZONE 'America/New_York';
  direct jsonb; packed jsonb; frozen jsonb; before_hash jsonb; lease record; warm tid; daily_run uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9578);
  UPDATE public.leagues SET scoring_settings='{"points":1}' WHERE id=f.league_id;
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
    VALUES(9578,5,day-6,day),(9578,6,day+1,day+7);
  INSERT INTO public.players(id,first_name,last_name,nba_team,eligible_positions)
    VALUES(starter,'Overnight','Guard','LAL',ARRAY['PG']),(opponent,'Other','Guard','BOS',ARRAY['PG']);
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,f.member_ids[1],starter,'draft'),(f.league_id,f.season_id,f.member_ids[2],opponent,'draft');
  INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type)
    VALUES(f.league_id,f.season_id,f.member_ids[1],starter,5,day,'PG'),(f.league_id,f.season_id,f.member_ids[1],starter,5,day-1,'PG'),
      (f.league_id,f.season_id,f.member_ids[2],opponent,5,day,'PG');
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status,live_stats_elapsed_seconds)
    VALUES(game,'002-overnight',9578,5,day,tip,'LAL','GSW','InProgress',1440),
      (gen_random_uuid(),'002-old',9578,5,day-1,tip-interval '1 day','LAL','PHX','InProgress',1440),
      (gen_random_uuid(),'002-unrelated',9578,5,day,tip,'POR','SAC','InProgress',1440),
      (gen_random_uuid(),'002-scheduled',9578,5,day,tip,'BOS','NYK','Scheduled',NULL),
      (gen_random_uuid(),'001-preseason',9578,5,day,tip,'BOS','PHI','InProgress',1440);
  INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
    VALUES(matchup,f.league_id,f.season_id,5,f.member_ids[1],f.member_ids[2],100,105),
      (next_matchup,f.league_id,f.season_id,6,f.member_ids[1],f.member_ids[2],0,0);
  -- A different daily estimate must not replace the pre-tip value for the same player and game.
  INSERT INTO public.sleeper_projection_rows(player_id,source_game_id,sleeper_id,season_year,week_number,game_date,team,opponent,
    points,rebounds,assists,steals,blocks,three_pointers_made,turnovers,field_goals_made,field_goals_attempted,
    free_throws_made,free_throws_attempted,three_pointers_attempted,minutes,last_modified,fetched_at)
    VALUES(starter,'overnight','guard',9578,5,day,'LAL','GSW',40,4,8,2,0,4,3,15,28,6,8,9,38,1,now()-interval '35 hours');
  frozen:=jsonb_build_object('gameId',game,'playerId',starter,'projection',50,'source','Sleeper (RotoWire)');
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,valid_until)
    VALUES(matchup,f.league_id,1,jsonb_build_object('games',jsonb_build_array(frozen)),now());

  direct:=private.compute_matchup_forecast_context(matchup);
  PERFORM pg_temp.check_rules(jsonb_array_length(direct->'games')=1 AND direct#>>'{games,0,id}'=game::text
    AND jsonb_array_length(direct->'lineups')=1 AND direct#>>'{lineups,0,player_id}'=starter::text,
    'only the live regular-season start survives the Eastern week change');
  PERFORM pg_temp.check_rules(direct->'today'=to_jsonb(day+1) AND direct->'weekEnd'=to_jsonb(day)
    AND private.compute_matchup_forecast_context(next_matchup)->'games'='[]','the live game stays in its original week');
  PERFORM pg_temp.check_rules(NOT private.matchup_forecast_inputs_ready(matchup),'the overnight date needs projection preparation');
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  PERFORM pg_temp.check_rules(public.get_prepared_matchup_forecast_context(matchup)-'seasonAverages'=direct,
    'direct and prepared overnight forecasts agree');
  packed:=public.get_compact_matchup_forecast_context(matchup);
  PERFORM pg_temp.check_rules(packed#>>'{games,0,1}'=day::text AND packed#>>'{games,0,8}'='1440'
    AND packed#>>'{lineups,0,1}'=starter::text AND packed#>>'{previous,0,0}'=starter::text
    AND packed#>>'{previous,0,1}'=game::text AND packed#>>'{previous,0,2}'='50'
    AND (packed#>>'{projections,0,2}')::numeric=40 AND NOT packed ? 'history',
    'the compact worker keeps halftime, the frozen 50 and a distinct daily fallback without retired history');
  SELECT ctid INTO STRICT warm FROM private.forecast_projection_inputs WHERE matchup_id=matchup AND game_date=day;
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  PERFORM pg_temp.check_rules(EXISTS(SELECT FROM private.forecast_projection_inputs WHERE matchup_id=matchup AND ctid=warm),
    'a warm overnight projection is not deleted and rebuilt');
  UPDATE private.forecast_projection_inputs SET observed_date=day WHERE matchup_id=matchup;
  PERFORM pg_temp.reject_rules(format('SELECT public.get_compact_matchup_forecast_context(%L)',matchup),
    'Forecast inputs changed.%','a prior observation day cannot pass readiness');
  PERFORM public.prepare_matchup_forecast_inputs(matchup,day);
  PERFORM pg_temp.check_rules(private.matchup_forecast_inputs_ready(matchup),'dated repair restores readiness');
  before_hash:=private.matchup_forecast_input_fingerprint(matchup);
  PERFORM pg_temp.check_rules((before_hash->>'validUntil')::timestamptz=LEAST(now()+interval '1 hour',
    (day+2)::timestamp AT TIME ZONE 'America/New_York'),'the overnight daily source still limits freshness');
  -- Daily FantasyPros rows are keyed by the date and may not carry a season year.
  INSERT INTO public.projection_sync_runs(id,source,projection_type,source_url,projection_date,status,completed_at)
    VALUES(daily_run,'fantasypros','daily','https://www.fantasypros.com/nba/projections/daily-overall.php',day,'success',now());
  INSERT INTO public.fantasypros_projection_rows(run_id,projection_type,source_url,source_row_number,projection_date,
    fetched_at,source_player_name,normalized_player_name,player_id,match_status,points)
    VALUES(daily_run,'daily','https://www.fantasypros.com/nba/projections/daily-overall.php',1,day,now()-interval '35 hours 30 minutes',
      'Overnight Guard','overnight guard',starter,'matched',42);
  before_hash:=private.matchup_forecast_input_fingerprint(matchup);
  PERFORM pg_temp.check_rules((before_hash->>'validUntil')::timestamptz=LEAST(now()+interval '30 minutes',
    (day+2)::timestamp AT TIME ZONE 'America/New_York'),'a dated daily run can expire before the frozen start ends');
  UPDATE public.nba_games SET live_stats_elapsed_seconds=2160 WHERE nba_game_id='002-old';
  PERFORM pg_temp.check_rules(before_hash=private.matchup_forecast_input_fingerprint(matchup),
    'an older unresolved game cannot move the live clock fingerprint');
  UPDATE public.nba_games SET live_stats_elapsed_seconds=2160 WHERE id=game;
  PERFORM pg_temp.check_rules(before_hash->'clock'<>private.matchup_forecast_input_fingerprint(matchup)->'clock',
    'an overnight period change still moves the live clock fingerprint');
  UPDATE public.nba_games SET started_at=tip WHERE id=game;
  PERFORM pg_temp.check_rules(before_hash->'inputs'<>private.matchup_forecast_input_fingerprint(matchup)->'inputs',
    'a live game correction changes the input revision independently of elapsed time');
  PERFORM pg_temp.drain_forecast_chunks();
  SELECT * INTO STRICT lease FROM public.claim_matchup_forecasts(25) WHERE matchup_id=matchup;
  -- The fixture and correction share a transaction, where duplicate hints otherwise coalesce.
  DELETE FROM public.league_change_hints WHERE league_id=f.league_id AND topic='lineup';
  PERFORM private.correct_lineup_history();
  UPDATE public.weekly_lineups SET slot_type='UTIL' WHERE player_id=starter AND game_date=day;
  PERFORM private.correct_lineup_history(false);
  PERFORM pg_temp.check_rules(private.matchup_forecast_refresh_pending(matchup)
    AND NOT private.matchup_forecast_refresh_pending(next_matchup),'a corrected overnight lineup wakes only its own matchup');
  PERFORM pg_temp.drain_forecast_chunks();
  PERFORM pg_temp.check_rules((SELECT revision=lease.revision+1 FROM private.matchup_forecast_queue WHERE matchup_id=matchup)
    AND NOT public.complete_matchup_forecast(matchup,lease.revision,lease.claim_token,
      jsonb_build_object('modelVersion','league-spread-v3','teams',direct->'teams'),now()+interval '1 hour'),
    'the corrected saved slot fences an in-flight forecast');
  UPDATE public.nba_games SET game_status_text='Postponed' WHERE id=game;
  PERFORM pg_temp.check_rules(private.compute_matchup_forecast_context(matchup)->'games'='[]','a postponement overrides live status');
  UPDATE public.nba_games SET game_status_text=NULL WHERE id=game;
  UPDATE public.matchups SET is_voided=true WHERE id=next_matchup;
  UPDATE public.matchups SET matchup_type='playoff_final',end_week_number=6 WHERE id=matchup;
  INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
    VALUES('002-today',9578,6,day+1,now()+interval '2 hours','BOS','DEN','Scheduled');
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  packed:=public.get_compact_matchup_forecast_context(matchup);
  PERFORM pg_temp.check_rules(jsonb_array_length(packed->'games')=2 AND packed#>>'{games,0,0}'=game::text
    AND packed#>>'{games,1,1}'=(day+1)::text,'a two-week final keeps the live game and the new day together');
  UPDATE public.matchups SET matchup_type='regular_season',end_week_number=NULL,is_finalized=true WHERE id=matchup;
  PERFORM pg_temp.check_rules(private.compute_matchup_forecast_context(matchup)->'games'='[]','a finalized matchup has no overnight starts');
  UPDATE public.matchups SET is_finalized=false,is_voided=true WHERE id=matchup;
  PERFORM pg_temp.check_rules(private.compute_matchup_forecast_context(matchup) IS NULL,'a voided matchup has no forecast');
  UPDATE public.matchups SET is_voided=false WHERE id=matchup;
  UPDATE public.nba_games SET status='Final' WHERE id=game;
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  packed:=public.get_compact_matchup_forecast_context(matchup);
  PERFORM pg_temp.check_rules(packed->'games'='[]' AND packed->'lineups'='[]' AND packed->'previous'='null'
    AND NOT EXISTS(SELECT FROM private.forecast_projection_inputs WHERE matchup_id=matchup AND game_date=day)
    AND packed#>'{teams,0,1}'='100' AND packed#>'{teams,1,1}'='105','final retires the start and leaves the score untouched');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
