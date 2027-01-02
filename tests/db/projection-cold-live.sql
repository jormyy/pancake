\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
\ir forecast-worker-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-projection-live';
DO $$
DECLARE
  f record; season int; day date; starter uuid; matchup uuid; live_game uuid; prefix text; daily record;
BEGIN
  FOR age IN 0..1 LOOP
    day:=(now() AT TIME ZONE 'America/New_York')::date-age;
    prefix:=CASE WHEN age=0 THEN 'today' ELSE 'overnight' END;
    season:=9588+age;
    SELECT * INTO f FROM pg_temp.rules_fixture(2,season);
    starter:=gen_random_uuid(); matchup:=gen_random_uuid(); live_game:=gen_random_uuid();
    UPDATE public.leagues SET scoring_settings='{"points":1}' WHERE id=f.league_id;
    UPDATE public.lineup_optimizer_settings SET enabled=false WHERE league_id=f.league_id;
    INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES(season,1,day-2,day+4);
    INSERT INTO public.players(id,first_name,last_name,nba_team,eligible_positions)
      VALUES(starter,'Cold','Guard','LAL',ARRAY['PG']);
    INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
      VALUES(f.league_id,f.season_id,f.member_ids[1],starter,'draft');
    INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type)
      VALUES(f.league_id,f.season_id,f.member_ids[1],starter,1,day,'PG');
    INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status,live_stats_elapsed_seconds)
      VALUES(live_game,'002-'||live_game,season,1,day,now()-interval '1 hour','LAL','GSW','InProgress',1440);
    INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
      VALUES(matchup,f.league_id,f.season_id,1,f.member_ids[1],f.member_ids[2],15,25);
    INSERT INTO public.sleeper_projection_rows(player_id,source_game_id,sleeper_id,season_year,week_number,game_date,team,opponent,
      points,rebounds,assists,steals,blocks,three_pointers_made,turnovers,field_goals_made,field_goals_attempted,
      free_throws_made,free_throws_attempted,three_pointers_attempted,minutes,last_modified) VALUES
      (starter,'live','guard',season,1,day,'LAL','GSW',50,0,0,0,0,0,0,0,0,0,0,0,30,1),
      (starter,'later','guard',season,1,day+2,'LAL','SAC',8,0,0,0,0,0,0,0,0,0,0,0,30,1);
    SELECT * INTO STRICT daily FROM public.get_league_projection_rows(f.league_id,season,day,'today',ARRAY[starter]);
    PERFORM pg_temp.check_rules(daily.projection_fantasy_points=50 AND daily.projection_date=day
      AND daily.next_game_date IS NULL,prefix||': control without later game');
    INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
      VALUES('002-'||starter,season,1,day+2,now()+interval '30 hours','SAC','LAL','Scheduled');
    PERFORM pg_temp.capture(prefix,matchup);
    SELECT * INTO STRICT daily FROM public.get_league_projection_rows(f.league_id,season,day+2,'today',ARRAY[starter]);
    PERFORM pg_temp.check_rules(daily.projection_fantasy_points=8 AND daily.projection_date=day+2,
      prefix||': a request for the later date still uses its own projection');
  END LOOP;
END;
$$;
SELECT jsonb_agg(to_jsonb(c) ORDER BY id) AS inputs FROM cases c \gset
\setenv FORECAST_CASES :inputs
\set results `node supabase/tests/db/forecast-worker.mjs`
SELECT pg_temp.check_rules(direct->'previous'='null' AND direct#>'{projections,0,projection_fantasy_points}'='50'
    AND direct#>'{projections,0,projection_date}'=direct#>'{games,0,game_date}'
    AND jsonb_array_length(result->'games')=1 AND result#>'{games,0,remainingFraction}'='0.5'
    AND result#>'{teams,0,projectedFinal}'='40' AND result#>'{teams,1,projectedFinal}'='25',
    format('%s: cold halftime 15 + 25 expected, input %s on %s for %s, projected %s',label,
      direct#>>'{projections,0,projection_fantasy_points}',direct#>>'{projections,0,projection_date}',
      direct#>>'{games,0,game_date}',result#>>'{teams,0,projectedFinal}'))
FROM cases CROSS JOIN LATERAL (SELECT :'results'::jsonb->(id-1) AS result) r;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
