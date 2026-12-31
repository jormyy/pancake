BEGIN;
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='home-response-reuse';
\ir rules-support.sql

-- Game-night transfers must shrink without waiting another refresh for an on-court or scoring change.
DO $$
DECLARE
  f record; player uuid:=gen_random_uuid(); game uuid:=gen_random_uuid(); matchup uuid:=gen_random_uuid();
  day date:=(now() AT TIME ZONE 'America/New_York')::date;
  params jsonb; legacy jsonb; first_read jsonb; refreshed jsonb; complete jsonb; tags jsonb; section text;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9572);
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES(9572,1,day,day+6);
  INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id)
    VALUES(matchup,f.league_id,f.season_id,1,f.member_ids[1],f.member_ids[2]);
  INSERT INTO public.players(id,first_name,last_name,nba_team,position) VALUES(player,'Boston','Starter','BOS','PG');
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,f.member_ids[1],player,'draft');
  INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,game_date,slot_type)
    VALUES(f.league_id,f.season_id,f.member_ids[1],player,day,'PG');
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,home_team,away_team,status)
    VALUES(game,'002home-reuse',9572,1,day,'BOS','NYK','InProgress');
  INSERT INTO public.player_game_stats(player_id,game_id,season_year,week_number,points,minutes_played)
    VALUES(player,game,9572,1,12,20);
  INSERT INTO private.live_feed_state(game_id,stats_source,stats_updated_at,stats_player_ids,on_court_player_ids)
    VALUES(game,'nba',now(),ARRAY[player],ARRAY[player]);
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  params:=jsonb_build_object('matchupId',matchup,'date',day,'compact',true);
  legacy:=public.view_home(f.league_id,f.member_ids[1],params);
  first_read:=public.view_home(f.league_id,f.member_ids[1],params||'{"homeTags":{}}');
  tags:=first_read->'homeTags';
  PERFORM pg_temp.check_rules(tags ?& ARRAY['liveBasis','myLineup','todaysGames','weekDays'], 'a cold read supplies validators for repeated Home data');
  PERFORM pg_temp.check_rules(first_read-'homeTags'=legacy, 'all legacy compact data survives the opening read');
  refreshed:=public.view_home(f.league_id,f.member_ids[1],params||jsonb_build_object('homeTags',tags));
  PERFORM pg_temp.check_rules(NOT refreshed ?| ARRAY['liveBasis','myLineup','todaysGames','weekDays']
    AND octet_length(refreshed::text)<octet_length(legacy::text), 'an unchanged read saves bytes without resending large fields');
  PERFORM pg_temp.check_rules(refreshed->'context'=legacy->'context' AND refreshed->'matchup'=legacy->'matchup'
    AND refreshed->'selectedDate'=legacy->'selectedDate', 'the version, selection and matchup identity are unconditional');

  UPDATE private.live_feed_state SET on_court_player_ids='{}' WHERE game_id=game;
  UPDATE public.player_game_stats SET points=15 WHERE game_id=game AND player_id=player;
  FOREACH section IN ARRAY ARRAY['full','scores'] LOOP
    IF section='scores' THEN params:=params||'{"section":"scores"}'; END IF;
    complete:=public.view_home(f.league_id,f.member_ids[1],params);
    refreshed:=public.view_home(f.league_id,f.member_ids[1],params||jsonb_build_object('homeTags',tags));
    PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM jsonb_array_elements(refreshed->'todaysGames') g
      WHERE g->>'id'=game::text AND g->'liveFeed'->'onCourt'='[]' AND g->'liveFeed'->'players'=jsonb_build_array(player))
      AND refreshed->'liveStats'->(player::text)->>0='15', section||' includes the new court status and stat line');
    PERFORM pg_temp.check_rules((refreshed-'homeTags') || COALESCE((
      SELECT jsonb_object_agg(t.key,first_read->t.key) FROM jsonb_each(refreshed->'homeTags') t
      WHERE NOT refreshed ? t.key AND tags->t.key=t.value), '{}') = complete, section||' restores exactly the fresh response');
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[2]::text,true);
  PERFORM pg_temp.reject_rules(format('SELECT public.view_home(%L,%L,%L)',f.league_id,f.member_ids[1],
    params||jsonb_build_object('homeTags',tags)), 'This screen is not available.', 'validators do not authorize a different viewer');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
