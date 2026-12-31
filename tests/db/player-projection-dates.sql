\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-player-projections';
DO $$
DECLARE
  f record; day date:=(now() AT TIME ZONE 'America/New_York')::date; season int:=public.current_season_year_et();
  p uuid:=gen_random_uuid(); first_game uuid:=gen_random_uuid(); later_game uuid:=gen_random_uuid();
  params jsonb; overview jsonb; legacy jsonb; projection jsonb; postponed jsonb; scenario text;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,season);
  UPDATE public.leagues SET scoring_settings='{"points":1}',timezone='America/New_York' WHERE id=f.league_id;
  INSERT INTO public.players(id,first_name,last_name,nba_team) VALUES(p,'Player','Guard','QAA');
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status) VALUES
    (first_game,'002-'||first_game,season,1,day,now()+interval '1 hour','QAA','QBB','Scheduled'),
    (later_game,'002-'||later_game,season,1,day+1,now()+interval '25 hours','QCC','QAA','Scheduled');
  INSERT INTO public.sleeper_projection_rows(player_id,source_game_id,sleeper_id,season_year,week_number,game_date,team,opponent,
    points,rebounds,assists,steals,blocks,three_pointers_made,turnovers,field_goals_made,field_goals_attempted,
    free_throws_made,free_throws_attempted,three_pointers_attempted,minutes,last_modified) VALUES
    (p,'first','guard',season,1,day,'QAA','QBB',50,0,0,0,0,0,0,0,0,0,0,0,30,1),
    (p,'later','guard',season,1,day+1,'QAA','QCC',30,0,0,0,0,0,0,0,0,0,0,0,30,1);
  params:=jsonb_build_object('playerId',p);
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  FOREACH scenario IN ARRAY ARRAY['Postponed','InProgress','Final','Deleted','No games'] LOOP
    IF scenario='Deleted' THEN
      DELETE FROM public.nba_games WHERE id=first_game;
    ELSIF scenario='No games' THEN
      UPDATE public.nba_games SET game_status_text='Postponed' WHERE id=later_game;
      UPDATE public.sleeper_projection_rows SET game_date=day WHERE player_id=p AND source_game_id='later';
      UPDATE public.nba_games SET game_date=day WHERE id=later_game;
    ELSE
      UPDATE public.nba_games SET status=CASE WHEN scenario='Postponed' THEN 'Scheduled' ELSE scenario END,
        game_status_text=CASE WHEN scenario='Postponed' THEN scenario END WHERE id=first_game;
    END IF;
    SET LOCAL ROLE authenticated;
    overview:=public.view_player(f.league_id,f.member_ids[1],params||'{"section":"overview"}');
    legacy:=public.view_player(f.league_id,f.member_ids[1],params);
    RESET ROLE;
    projection:=overview->'nextProjection';
    PERFORM pg_temp.check_rules(projection=legacy->'nextProjection' AND projection=legacy->'projection',
      scenario||': overview and both full-view keys agree');
    IF scenario='No games' THEN
      PERFORM pg_temp.check_rules(projection='null', 'no fallback to a postponed game when no next date exists');
    ELSE
      PERFORM pg_temp.check_rules(projection->>'projection_source'='sleeper'
        AND projection->'next_game_date'=to_jsonb(day+1) AND projection->>'next_game_opponent'='@ QCC'
        AND projection->'next_game_time'=to_jsonb(now()+interval '25 hours')
        AND projection->'projection_date'=to_jsonb(CASE WHEN scenario='InProgress' THEN day ELSE day+1 END)
        AND projection->'projection_fantasy_points'=CASE WHEN scenario='InProgress' THEN '50'::jsonb ELSE '30'::jsonb END,
        format('%s: player next %s, daily %s',scenario,projection->>'next_game_opponent',projection->>'projection_fantasy_points'));
    END IF;
    IF scenario='Postponed' THEN postponed:=projection; END IF;
    IF scenario='Deleted' THEN
      PERFORM pg_temp.check_rules(postponed=projection,'player projection matches schedule deletion');
    END IF;
  END LOOP;
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
