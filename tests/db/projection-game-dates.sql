\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-projection-dates';
DO $$
DECLARE
  f record; day date:=(now() AT TIME ZONE 'America/New_York')::date;
  first_game uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); fallback uuid:=gen_random_uuid();
  daily record; total record; average_row record; internal_row record; unpaged record; cli jsonb;
  scenario text; snapshot jsonb; postponed jsonb; first_next boolean; expected_date date; expected_points int;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9587);
  UPDATE public.leagues SET scoring_settings='{"points":1}' WHERE id=f.league_id;
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES(9587,1,day,day+6);
  INSERT INTO public.players(id,first_name,last_name,nba_team) VALUES
    (p,'Dated','Guard','BOS'),(fallback,'Weekly','Guard','BOS');
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status) VALUES
    (first_game,'002-first',9587,1,day,now()+interval '1 hour','BOS','DET','Scheduled'),
    (gen_random_uuid(),'002-second',9587,1,day+1,now()+interval '25 hours','PHI','BOS','Scheduled');
  INSERT INTO public.sleeper_projection_rows(player_id,source_game_id,sleeper_id,season_year,week_number,game_date,team,opponent,
    points,rebounds,assists,steals,blocks,three_pointers_made,turnovers,field_goals_made,field_goals_attempted,
    free_throws_made,free_throws_attempted,three_pointers_attempted,minutes,last_modified) VALUES
    (p,'first','guard',9587,1,day,'BOS','DET',50,0,0,0,0,0,0,0,0,0,0,0,30,1),
    (p,'second','guard',9587,1,day+1,'BOS','PHI',30,0,0,0,0,0,0,0,0,0,0,0,30,1);
  -- A phantom game would add 12 to the Sleeper total even after filtering its dated row.
  INSERT INTO public.player_projections(player_id,season_year,week_number,projected_stat_points) VALUES
    (p,9587,1,12),(fallback,9587,1,30);
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  FOREACH scenario IN ARRAY ARRAY['Scheduled','Postponed','PPD','Cancelled','Suspended','InProgress','Final','Deleted'] LOOP
    IF scenario='Deleted' THEN
      DELETE FROM public.nba_games WHERE id=first_game;
    ELSE
      UPDATE public.nba_games SET status=CASE WHEN scenario IN ('InProgress','Final') THEN scenario ELSE 'Scheduled' END,
        game_status_text=CASE WHEN scenario NOT IN ('Scheduled','InProgress','Final') THEN scenario END WHERE id=first_game;
    END IF;
    SET LOCAL ROLE authenticated;
    SELECT * INTO STRICT daily FROM public.get_league_projection_rows(f.league_id,9587,day,'today',ARRAY[p]);
    SELECT * INTO STRICT total FROM public.get_league_projection_rows(f.league_id,9587,day,'week_total',ARRAY[p]);
    SELECT * INTO STRICT average_row FROM public.get_league_projection_rows(f.league_id,9587,day,'week_avg',ARRAY[p]);
    SELECT * INTO STRICT internal_row FROM public.get_league_projection_rows(f.league_id,9587,day,'week_total',ARRAY[fallback]);
    RESET ROLE;
    SET LOCAL ROLE service_role;
    cli:=public.public_read_v2(f.league_id,'projections',jsonb_build_object('player',p),repeat('a',64))#>'{items,0}';
    RESET ROLE;
    SELECT * INTO STRICT unpaged FROM private.public_projection_rows(f.league_id,9587,day) WHERE player_id=p;
    first_next:=scenario='Scheduled';
    expected_date:=CASE WHEN scenario IN ('Scheduled','InProgress') THEN day ELSE day+1 END;
    expected_points:=CASE WHEN expected_date=day THEN 50 ELSE 30 END;
    snapshot:=jsonb_build_array(daily,total,average_row,internal_row,unpaged,cli);
    IF scenario='Postponed' THEN postponed:=snapshot; END IF;
    IF scenario='Deleted' THEN
      PERFORM pg_temp.check_rules(postponed=snapshot,'postponement matches deleting only the schedule row');
    END IF;
    PERFORM pg_temp.check_rules(daily.projection_source='sleeper' AND daily.projection_date=expected_date
      AND daily.projection_fantasy_points=expected_points AND daily.projection_games_played=1
      AND daily.next_game_date=CASE WHEN first_next THEN day ELSE day+1 END
      AND daily.next_game_opponent=CASE WHEN first_next THEN 'vs DET' ELSE '@ PHI' END
      AND daily.next_game_time=now()+CASE WHEN first_next THEN interval '1 hour' ELSE interval '25 hours' END,
      format('%s: next %s, daily %s, weekly %s, fallback %s',scenario,daily.next_game_opponent,
        daily.projection_fantasy_points,total.projection_fantasy_points,internal_row.projection_fantasy_points));
    PERFORM pg_temp.check_rules(to_jsonb(unpaged)=to_jsonb(daily) AND cli->>'source'='sleeper'
      AND cli->'date'=to_jsonb(expected_date) AND cli->'fantasyPoints'=to_jsonb(expected_points),scenario||': public readers');
    IF scenario IN ('Scheduled','InProgress','Final') THEN
      PERFORM pg_temp.check_rules(total.projection_fantasy_points=80 AND total.projection_games_played=2
        AND average_row.projection_fantasy_points=40 AND internal_row.projection_fantasy_points=60,scenario||': both games count');
    ELSE
      PERFORM pg_temp.check_rules(total.projection_fantasy_points=30 AND total.projection_games_played=1
        AND average_row.projection_fantasy_points=30 AND average_row.projection_games_played=1
        AND internal_row.projection_source='internal' AND internal_row.projection_games_played=1
        AND internal_row.projection_fantasy_points=30,scenario||': only the playable game counts');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT FROM public.get_league_projection_rows(f.league_id,9587,day,'today',ARRAY[p])),
    'the invoker cannot project another league');
  RESET ROLE;
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
