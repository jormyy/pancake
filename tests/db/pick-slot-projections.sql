BEGIN;
\ir rules-support.sql
-- Projected draft slots: the daily job reads a league, saves one projected slot and its odds per unused pick, and
-- every pick screen shows that slot until the draft order sets the real one.
CREATE TEMP TABLE slot_fixture AS SELECT f.*, ARRAY[]::uuid[] AS pick_ids, NULL::uuid AS other_pick, NULL::uuid AS used_pick
FROM pg_temp.rules_fixture(3,2091) f;
GRANT SELECT ON slot_fixture TO authenticated;
CREATE FUNCTION pg_temp.slot_rows(p_picks uuid[],p_slots int[],p_odds jsonb[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('id',p_picks[i],'slot',p_slots[i],'odds',p_odds[i]) ORDER BY i)
  FROM generate_subscripts(p_picks,1) i
$$;
DO $$
DECLARE f record; other record; picks uuid[]:=ARRAY[]::uuid[]; year int; member int; pick uuid;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  -- Two draft years of one round for three teams: picks[1..3] are 2091, picks[4..6] are 2092, by team.
  FOREACH year IN ARRAY ARRAY[2091,2092] LOOP
    FOR member IN 1..3 LOOP
      pick:=gen_random_uuid();
      picks:=picks||pick;
      INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
      VALUES(pick,f.league_id,year,1,f.member_ids[member],f.member_ids[member]);
    END LOOP;
  END LOOP;
  UPDATE slot_fixture SET pick_ids=picks,used_pick=gen_random_uuid();
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at)
  SELECT used_pick,f.league_id,2091,2,f.member_ids[1],f.member_ids[1],true,now() FROM slot_fixture;
  SELECT * INTO other FROM pg_temp.rules_fixture(3,2091);
  UPDATE slot_fixture SET other_pick=gen_random_uuid();
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
  SELECT other_pick,other.league_id,2091,1,other.member_ids[1],other.member_ids[1] FROM slot_fixture;
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
  VALUES(2091,1,'2090-10-22','2090-10-28'),(2091,2,'2090-10-29','2090-11-04');
  INSERT INTO public.matchups(league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points,
    winner_member_id,is_finalized,finalized_at)
  VALUES(f.league_id,f.season_id,1,f.member_ids[1],f.member_ids[2],110.5,90,f.member_ids[1],true,now());
  INSERT INTO public.matchups(league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
  VALUES(f.league_id,f.season_id,2,f.member_ids[3],f.member_ids[1],20,35);
END;
$$;

-- The reader gives the engine each team's record from finalized games, the games still to play and the unused picks.
DO $$
DECLARE f record; input jsonb;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  input:=public.get_pick_slot_inputs(f.league_id);
  PERFORM pg_temp.check_rules(jsonb_array_length(input->'teams')=3,'the reader returns every team');
  PERFORM pg_temp.check_rules((SELECT team->>'wins'='1' AND team->>'losses'='0' AND (team->>'pointsFor')::numeric=110.5
    FROM jsonb_array_elements(input->'teams') team WHERE team->>'id'=f.member_ids[1]::text),'a finalized win counts for the winner');
  PERFORM pg_temp.check_rules((SELECT team->>'wins'='0' AND team->>'losses'='1' FROM jsonb_array_elements(input->'teams') team
    WHERE team->>'id'=f.member_ids[2]::text),'a finalized loss counts for the loser');
  PERFORM pg_temp.check_rules((SELECT team->>'wins'='0' AND team->>'losses'='0' FROM jsonb_array_elements(input->'teams') team
    WHERE team->>'id'=f.member_ids[3]::text),'an unfinished game counts for nobody');
  PERFORM pg_temp.check_rules(jsonb_array_length(input->'matchups')=1 AND input->'matchups'->0->>'week'='2'
    AND input->'matchups'->0->>'weekStart'='2090-10-29' AND (input->'matchups'->0->>'awayPoints')::numeric=35,
    'the unfinished week is returned with its dates and points so far');
  PERFORM pg_temp.check_rules((SELECT array_agg(pick->>'id' ORDER BY pick->>'id') FROM jsonb_array_elements(input->'picks') pick)
    =(SELECT array_agg(id::text ORDER BY id::text) FROM unnest(f.pick_ids) id),'the reader returns this league''s unused picks only');
  PERFORM pg_temp.check_rules(input->'previousTeams'='null'::jsonb,'a league without a finished season has no previous records');
  PERFORM pg_temp.check_rules((input->>'readAt')::timestamptz=now()
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(input->'picks') pick WHERE pick->'slot'<>'null'::jsonb),
    'the reader names the time it read and gives no pick a slot before a draft order exists');
END;
$$;

-- The reader gives the engine the open swaps it runs at each projected draft, each team as its member id.
DO $$
DECLARE f record; input jsonb;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  INSERT INTO public.draft_pick_swaps(league_id,season_year,round,holder_member_id,counterparty_member_id)
  VALUES(f.league_id,2092,1,f.member_ids[1],f.member_ids[2]),(f.league_id,2090,1,f.member_ids[1],f.member_ids[3]),
    (f.league_id,2089,1,f.member_ids[2],f.member_ids[3]);
  INSERT INTO public.draft_pick_swaps(league_id,season_year,round,holder_member_id,counterparty_member_id,status,resolved_at)
  VALUES(f.league_id,2091,1,f.member_ids[2],f.member_ids[3],'unused',now());
  input:=public.get_pick_slot_inputs(f.league_id);
  -- The 2090 swap is on last season's picks, which join this season's rosters while unused; the 2089 one is older.
  PERFORM pg_temp.check_rules(input->'swaps'=jsonb_build_array(jsonb_build_object('year',2090,'round',1,
    'holderId',f.member_ids[1],'counterpartyId',f.member_ids[3]),jsonb_build_object('year',2092,'round',1,
    'holderId',f.member_ids[1],'counterpartyId',f.member_ids[2])),
    'the reader returns open swaps for last season''s picks, this season''s and later ones, and no resolved or older swap');
  DELETE FROM public.draft_pick_swaps WHERE league_id=f.league_id;
END;
$$;

-- Between the season's start and the end of its rookie draft, last season's picks still unused are in the draft
-- order: the reader gives each its assigned place in the round, and a rookie already drafted holds a taxi seat.
DO $$
DECLARE f record; input jsonb; draft uuid:=gen_random_uuid(); rookie uuid:=gen_random_uuid();
  taken uuid:=gen_random_uuid(); second uuid:=gen_random_uuid(); third uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM slot_fixture;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at) VALUES
    (taken,f.league_id,2090,1,f.member_ids[3],f.member_ids[3],true,now());
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id) VALUES
    (second,f.league_id,2090,1,f.member_ids[1],f.member_ids[1]),(third,f.league_id,2090,1,f.member_ids[2],f.member_ids[1]);
  INSERT INTO public.players(id,first_name,last_name,nba_team,career_regular_season_games) VALUES(rookie,'Synthetic','Drafted','XRA',0);
  UPDATE public.leagues SET taxi_slots=1 WHERE id=f.league_id;
  INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status) VALUES(draft,f.league_id,f.season_id,'snake','in_progress');
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id,player_id,picked_at) VALUES
    (draft,1,1,1,f.member_ids[3],taken,rookie,now()),(draft,2,1,2,f.member_ids[1],second,NULL,NULL),
    (draft,3,1,3,f.member_ids[1],third,NULL,NULL);
  PERFORM private.authorize_taxi_acquisition(f.league_id,f.season_id,f.member_ids[3],rookie,'draft',gen_random_uuid());
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_taxi)
    VALUES(f.league_id,f.season_id,f.member_ids[3],rookie,'draft',true);
  input:=public.get_pick_slot_inputs(f.league_id);
  PERFORM pg_temp.check_rules((SELECT jsonb_object_agg(pick->>'id',pick->'slot') FROM jsonb_array_elements(input->'picks') pick
      WHERE (pick->>'year')::int=2090)=jsonb_build_object(second,2,third,3),
    'the reader gives each of last season''s unused picks its place in the draft order and leaves the used one out');
  PERFORM pg_temp.check_rules(input->>'taxiSlots'='1' AND (SELECT player->>'location'='taxi'
      FROM jsonb_array_elements(input->'players') player WHERE player->>'memberId'=f.member_ids[3]::text),
    'a rookie drafted before the reading holds his team''s one taxi seat');
  DELETE FROM public.roster_players WHERE league_id=f.league_id;
  UPDATE public.leagues SET taxi_slots=0 WHERE id=f.league_id;
  DELETE FROM public.drafts WHERE id=draft;
  DELETE FROM public.draft_picks WHERE id IN (taken,second,third);
  DELETE FROM public.players WHERE id=rookie;
END;
$$;

-- The projection refreshes every day: in a season with no cutoff date, the next daily read gives the engine a
-- player's new injury and a game the NBA moved or added, so that day's odds come from the new inputs.
DO $$
DECLARE f record; day_one jsonb; day_two jsonb; starter uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM slot_fixture;
  INSERT INTO public.players(id,first_name,last_name,nba_team) VALUES(starter,'Synthetic','Starter','XRA');
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,f.member_ids[1],starter,'draft');
  INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,home_team,away_team,status)
    VALUES('0029100911',2091,2,'2090-10-30','XRA','XRC','Scheduled');
  day_one:=public.get_pick_slot_inputs(f.league_id);
  UPDATE public.players SET injury_status='Out',injury_expected_return='2090-11-02' WHERE id=starter;
  UPDATE public.nba_games SET game_date='2090-11-03' WHERE nba_game_id='0029100911';
  INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,home_team,away_team,status)
    VALUES('0029100912',2091,2,'2090-11-01','XRB','XRA','Scheduled');
  day_two:=public.get_pick_slot_inputs(f.league_id);
  PERFORM pg_temp.check_rules((SELECT regular_season_end IS NULL FROM public.league_seasons WHERE id=f.season_id)
    AND day_one->'games'='[["2090-10-30","XRA","XRC"]]'::jsonb
    AND day_two->'games'='[["2090-11-01","XRB","XRA"],["2090-11-03","XRA","XRC"]]'::jsonb,
    'with no cutoff date, the next daily read gives the engine a moved game and an added one');
  PERFORM pg_temp.check_rules((SELECT player->'injuryStatus'='null'::jsonb AND player->'returnDate'='null'::jsonb
      FROM jsonb_array_elements(day_one->'players') player WHERE player->>'memberId'=f.member_ids[1]::text)
    AND (SELECT player->>'injuryStatus'='Out' AND player->>'returnDate'='2090-11-02'
      FROM jsonb_array_elements(day_two->'players') player WHERE player->>'memberId'=f.member_ids[1]::text),
    'the next daily read gives the engine a player''s new injury and expected return');
  DELETE FROM public.nba_games WHERE nba_game_id IN ('0029100911','0029100912');
  DELETE FROM public.roster_players WHERE league_id=f.league_id;
  DELETE FROM public.players WHERE id=starter;
END;
$$;

-- The reader gives the later-season roster plan the league's roster limits, each taxi player's tenure, the best healthy
-- free agents for the waiver floor and every NBA team's games played and left for the taxi games rule.
DO $$
DECLARE f record; input jsonb; rookie uuid:=gen_random_uuid(); starter uuid:=gen_random_uuid(); healthy uuid:=gen_random_uuid();
  injured uuid:=gen_random_uuid(); new_agent uuid:=gen_random_uuid();
  agents uuid[]:=ARRAY(SELECT gen_random_uuid() FROM generate_series(1,25)); source_projection record;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  UPDATE public.leagues SET roster_size=17,taxi_slots=3,taxi_max_seasons=2 WHERE id=f.league_id;
  INSERT INTO public.players(id,first_name,last_name,nba_team,career_regular_season_games,injury_status) VALUES
    (rookie,'Synthetic','Rookie','XRA',10,NULL),(starter,'Synthetic','Starter','XRA',400,NULL),
    (healthy,'Synthetic','Healthy','XRB',300,NULL),(injured,'Synthetic','Injured','XRB',300,'Out'),
    (new_agent,'Synthetic','New','XRB',2,NULL);
  PERFORM private.authorize_taxi_acquisition(f.league_id,f.season_id,f.member_ids[1],rookie,'draft',gen_random_uuid());
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_taxi)
    VALUES(f.league_id,f.season_id,f.member_ids[1],rookie,'draft',true),(f.league_id,f.season_id,f.member_ids[2],starter,'draft',false);
  INSERT INTO public.player_season_averages(league_id,league_season_id,season_year,player_id,averages,avg_fantasy_points,version) VALUES
    (f.league_id,f.season_id,2091,starter,'{"games_played":10}',60,1),(f.league_id,f.season_id,2091,healthy,'{"games_played":5}',30,1),
    (f.league_id,f.season_id,2091,injured,'{"games_played":5}',40,1),(f.league_id,f.season_id,2091,new_agent,'{"games_played":2}',50,1);
  INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,home_team,away_team,status) VALUES
    ('0029100901',2091,1,'2090-10-23','XRA','XRB','Final'),('0029100902',2091,1,'2090-10-25','XRB','XRA','Final'),
    ('0029100903',2091,2,'2090-10-30','XRA','XRC','Scheduled'),('0019100904',2091,1,'2090-10-10','XRA','XRB','Final');
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
    SELECT 2091,7,(now() AT TIME ZONE 'America/New_York')::date-1,(now() AT TIME ZONE 'America/New_York')::date+5
    WHERE NOT EXISTS (SELECT 1 FROM public.season_weeks WHERE season_year=2091 AND week_number=7
      AND (now() AT TIME ZONE 'America/New_York')::date BETWEEN week_start AND week_end);
  INSERT INTO public.player_projections(player_id,season_year,week_number,projected_stat_points,projected_minutes)
    VALUES (healthy,2091,7,16,30),(starter,2091,7,24,32);
  input:=public.get_pick_slot_inputs(f.league_id);
  PERFORM pg_temp.check_rules(input->>'rosterSize'='17' AND input->>'taxiSlots'='3' AND input->>'taxiMaxSeasons'='2',
    'the reader returns the roster size, taxi seats and taxi seasons');
  PERFORM pg_temp.check_rules((SELECT player->>'location'='taxi' AND player->>'careerGames'='10' AND player->>'taxiStart'='2091'
    FROM jsonb_array_elements(input->'players') player WHERE player->>'memberId'=f.member_ids[1]::text),
    'a taxi player carries his career games and the season his taxi time started');
  PERFORM pg_temp.check_rules((SELECT player->'taxiStart'='null'::jsonb FROM jsonb_array_elements(input->'players') player
    WHERE player->>'memberId'=f.member_ids[2]::text),'an active player has no taxi start');
  PERFORM pg_temp.check_rules(jsonb_array_length(input->'freeAgents')=1 AND (input->'freeAgents'->0->>'perGame')::numeric=30
    AND input->'freeAgents'->0->>'games'='5','free agents leave out rostered, injured and under-three-game players');
  SELECT row.player_id,row.projection_fantasy_points INTO source_projection FROM public.get_league_projection_rows(
    f.league_id,2091,(now() AT TIME ZONE 'America/New_York')::date,'week_avg',ARRAY[healthy],1,0) row;
  -- This comparison must see a real projection, not two equal nulls: the paged compact reader keeps the same value.
  PERFORM pg_temp.check_rules(source_projection.player_id=healthy AND source_projection.projection_fantasy_points IS NOT NULL,
    'the fixture provides an actual weekly projection for the healthy free agent');
  PERFORM pg_temp.check_rules((input->'freeAgents'->0->>'projection')::numeric IS NOT DISTINCT FROM source_projection.projection_fantasy_points,
    'the compact reader preserves the weekly free-agent projection');
  SELECT row.player_id,row.projection_fantasy_points INTO source_projection FROM public.get_league_projection_rows(
    f.league_id,2091,(now() AT TIME ZONE 'America/New_York')::date,'week_avg',ARRAY[starter],1,0) row;
  PERFORM pg_temp.check_rules(source_projection.player_id=starter AND source_projection.projection_fantasy_points IS NOT NULL,
    'the fixture provides an actual weekly projection for the rostered starter');
  PERFORM pg_temp.check_rules((SELECT (player->>'projection')::numeric FROM jsonb_array_elements(input->'players') player
    WHERE (player->>'perGame')::numeric=60) IS NOT DISTINCT FROM source_projection.projection_fantasy_points,
    'the compact reader preserves the weekly roster projection');
  -- The tenth best by blended value sets the floor, so a free agent with a lower season average must still be read.
  INSERT INTO public.players(id,first_name,last_name,nba_team) SELECT id,'Synthetic','Agent'||n,'XRC'
    FROM unnest(agents) WITH ORDINALITY agent(id,n);
  INSERT INTO public.player_season_averages(league_id,league_season_id,season_year,player_id,averages,avg_fantasy_points,version)
    SELECT f.league_id,f.season_id,2091,id,'{"games_played":4}',30+n,1 FROM unnest(agents) WITH ORDINALITY agent(id,n);
  PERFORM pg_temp.check_rules(jsonb_array_length(public.get_pick_slot_inputs(f.league_id)->'freeAgents')=26,
    'the reader returns every eligible free agent, not a shortlist by season average');
  PERFORM pg_temp.check_rules((SELECT regular_season_end IS NULL FROM public.league_seasons WHERE id=f.season_id)
    AND input->'games'='[["2090-10-30","XRA","XRC"]]'::jsonb,
    'a season with no cutoff date still gives the engine the games left in its unfinished matchup weeks');
  PERFORM pg_temp.check_rules(input->'nbaTeamGames'->'XRA'='{"played":2,"left":1}'::jsonb
    AND input->'nbaTeamGames'->'XRC'='{"played":0,"left":1}'::jsonb,'team games count regular-season games only, played and left');
  DELETE FROM public.nba_games WHERE nba_game_id IN ('0029100901','0029100902','0029100903','0019100904');
  DELETE FROM public.player_season_averages WHERE league_id=f.league_id;
  DELETE FROM public.player_projections WHERE player_id IN (healthy,starter);
  DELETE FROM public.season_weeks WHERE season_year=2091 AND week_number=7;
  DELETE FROM public.roster_players WHERE league_id=f.league_id;
  DELETE FROM public.players WHERE id IN (rookie,starter,healthy,injured,new_agent) OR id=ANY(agents);
END;
$$;

-- The save keeps one projected slot and its odds per pick, and refuses rows that would break the one-team-per-slot rule.
DO $$
DECLARE f record; odds jsonb[]:=ARRAY['[0.6,0.3,0.1]','[0.3,0.4,0.3]','[0.1,0.3,0.6]']::jsonb[]; rows jsonb; saved integer;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  rows:=pg_temp.slot_rows(f.pick_ids,ARRAY[1,2,3,3,1,2],odds||ARRAY[odds[3],odds[1],odds[2]]);
  -- Its inputs were read two minutes before the save; every later save here read them after it.
  saved:=public.save_pick_slot_projections(f.league_id,rows,'slot-sim-v1',now()-interval '2 minutes');
  PERFORM pg_temp.check_rules(saved=6,'every projected pick is saved');
  PERFORM pg_temp.check_rules((SELECT projected_slot=3 AND projected_slot_odds=ARRAY[0.1,0.3,0.6]::real[]
    AND slot_projection_version='slot-sim-v1' AND slot_projected_at=now()-interval '2 minutes' FROM public.draft_picks
    WHERE id=f.pick_ids[4]),'a saved pick keeps its slot, its odds in slot order, the model and the time its inputs were read');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,2,4],odds),'slot-sim-v1'),'Invalid projected pick slots or odds.','a slot past the team count fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,2,3],ARRAY['[0.6,0.3,0.0]','[0.3,0.4,0.3]','[0.1,0.3,0.6]']::jsonb[]),'slot-sim-v1'),
    'Invalid projected pick slots or odds.','odds that do not sum to one fail');
  -- Four odds that sum to one, with slots inside three teams, pass the table's own bounds, so only the save's team
  -- count check can refuse them.
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,2,3],ARRAY['[0.4,0.3,0.2,0.1]','[0.25,0.25,0.25,0.25]','[0.1,0.2,0.3,0.4]']::jsonb[]),'slot-sim-v1'),
    'Invalid projected pick slots or odds.','odds for a different number of teams fail');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,1,3],odds),'slot-sim-v1'),
    'Two picks of one draft round share a projected slot.','two picks of one round cannot share a slot');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(ARRAY[f.other_pick],ARRAY[1],ARRAY['[1,0,0]']::jsonb[]),'slot-sim-v1'),
    'Projected slots name a pick this league cannot project.','another league''s pick fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,
    pg_temp.slot_rows(ARRAY[f.used_pick],ARRAY[1],ARRAY['[1,0,0]']::jsonb[]),'slot-sim-v1'),
    'Projected slots name a pick this league cannot project.','a used pick fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,now())',f.league_id,rows,'slot-sim-v0'),
    'Unknown pick slot projection version.','an unknown model fails');
  PERFORM pg_temp.reject_rules(format('UPDATE public.draft_picks SET projected_slot_odds=NULL WHERE id=%L',f.pick_ids[1]),
    '%draft_picks_projected_slot_valid%','a slot cannot be stored without its odds');
  PERFORM pg_temp.reject_rules(format('UPDATE public.draft_picks SET projected_slot=4 WHERE id=%L',f.pick_ids[1]),
    '%draft_picks_projected_slot_valid%','a stored slot cannot pass the number of odds');
  saved:=public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,2,3],odds),'slot-sim-v1',now());
  PERFORM pg_temp.check_rules(saved=3 AND NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=ANY(f.pick_ids[4:6])
    AND num_nonnulls(projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)>0),
    'a projection read after the saved one replaces it, and a pick it leaves out loses its old slot');
  PERFORM public.save_pick_slot_projections(f.league_id,rows,'slot-sim-v1',now());
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,%L)',f.league_id,rows,'slot-sim-v1',
    now()+interval '1 minute'),'A pick slot projection needs the time its inputs were read.','a read time after the save fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_slot_projections(%L,%L,%L,NULL)',f.league_id,rows,'slot-sim-v1'),
    'A pick slot projection needs the time its inputs were read.','a save without its read time fails');
  -- A slower projection read a minute before the one just saved, which gave other slots and left out the 2092 picks.
  saved:=public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[3,2,1],odds),'slot-sim-v1',
    now()-interval '1 minute');
  PERFORM pg_temp.check_rules(saved IS NULL AND (SELECT array_agg(projected_slot ORDER BY ordinal) FROM unnest(f.pick_ids) WITH ORDINALITY pick(id,ordinal)
    JOIN public.draft_picks stored ON stored.id=pick.id)=ARRAY[1,2,3,3,1,2]::smallint[]
    AND NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=ANY(f.pick_ids) AND slot_projected_at<>now()),
    'a projection read before the saved one changes no slot, keeps the picks it left out and reports no save');
END;
$$;

-- Only the service role runs the job; members read slots through the pick screens.
SELECT pg_temp.check_rules(NOT has_function_privilege(role,'public.save_pick_slot_projections(uuid,jsonb,text,timestamptz)','EXECUTE')
  AND NOT has_function_privilege(role,'public.get_pick_slot_inputs(uuid,boolean)','EXECUTE')
  AND NOT has_function_privilege(role,'public.enqueue_pick_slot_projections()','EXECUTE'),role||' cannot run the slot job')
FROM unnest(ARRAY['anon','authenticated']) role;
SELECT pg_temp.check_rules(has_function_privilege('service_role','public.save_pick_slot_projections(uuid,jsonb,text,timestamptz)','EXECUTE'),
  'the service role can save projected slots');

SELECT set_config('request.jwt.claim.sub',(SELECT user_ids[2]::text FROM slot_fixture),true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_rules((SELECT pick->>'projectedSlot'='3' AND pick->'draftSlot'='null'::jsonb
  FROM jsonb_array_elements(public.view_picks(f.league_id,f.member_ids[2])->'picks') pick WHERE pick->>'id'=f.pick_ids[4]::text),
  'the picks screen shows the projected slot before a draft order exists')
FROM slot_fixture f;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
DO $$
DECLARE f record; draft uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM slot_fixture;
  INSERT INTO public.drafts(id,league_id,league_season_id) VALUES(draft,f.league_id,f.season_id);
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
  VALUES(draft,2,1,2,f.member_ids[1],f.pick_ids[4]);
END;
$$;
SELECT set_config('request.jwt.claim.sub',(SELECT user_ids[2]::text FROM slot_fixture),true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_rules((SELECT pick->>'draftSlot'='2' AND pick->>'projectedSlot'='3'
  FROM jsonb_array_elements(public.view_picks(f.league_id,f.member_ids[2])->'picks') pick WHERE pick->>'id'=f.pick_ids[4]::text),
  'the picks screen gives the real slot once the draft order sets it')
FROM slot_fixture f;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);

-- Trade values come only from a pick's set draft slot or an unused pick's slot odds. A save names the slot and the
-- odds revision it priced from, and skips a pick whose slot or odds changed after that read.
DO $$
DECLARE f record; input jsonb; source text:='slot-fixture-source'; bands jsonb:='{"early":700,"mid":500,"late":300}';
  read_at timestamptz; priced jsonb; saved integer;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  UPDATE private.trade_value_sync_state SET content_sha256=source WHERE id;
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    SELECT 2092,1,tier,(bands->>tier)::numeric,false,now() FROM unnest(ARRAY['early','mid','late']) tier
    ON CONFLICT(draft_year,round,tier) DO UPDATE SET trade_value=EXCLUDED.trade_value;
  input:=public.get_pick_prediction_inputs(f.league_id);
  PERFORM pg_temp.check_rules(input->>'teamCount'='3','pick values read the league''s team count');
  PERFORM pg_temp.check_rules((SELECT pick->'slotOdds'=to_jsonb(ARRAY[0.1,0.3,0.6]::real[]) AND pick->>'slot'='2'
    FROM jsonb_array_elements(input->'picks') pick WHERE pick->>'id'=f.pick_ids[4]::text),'pick values read the saved slot odds and the set draft slot');
  SELECT slot_projected_at INTO read_at FROM public.draft_picks WHERE id=f.pick_ids[1];
  PERFORM pg_temp.check_rules((SELECT (pick->>'slotProjectedAt')::timestamptz=read_at
    FROM jsonb_array_elements(input->'picks') pick WHERE pick->>'id'=f.pick_ids[1]::text),'pick values read each pick''s slot odds revision');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(input->'picks') pick WHERE pick->>'id'=f.used_pick::text),
    'a used pick without a draft slot has nothing to be priced from');
  priced:=jsonb_build_object('id',f.pick_ids[1],'slot',NULL,'slotProjectedAt',read_at-interval '1 second',
    'odds',jsonb_build_object('early',0.6,'mid',0.3,'late',0.1),'bands',bands,'value',560,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1.5,'years',0));
  saved:=public.save_pick_predictions(f.league_id,jsonb_build_array(priced),source);
  PERFORM pg_temp.check_rules(saved=0 AND (SELECT predicted_trade_value IS NULL FROM public.draft_picks WHERE id=f.pick_ids[1]),
    'a value priced from older slot odds is skipped');
  saved:=public.save_pick_predictions(f.league_id,jsonb_build_array(jsonb_set(priced,'{slotProjectedAt}',to_jsonb(read_at))),source);
  PERFORM pg_temp.check_rules(saved=1 AND (SELECT predicted_trade_value=560 AND prediction_version='slot-sim-v1'
    AND prediction_source_sha256=source FROM public.draft_picks WHERE id=f.pick_ids[1]),'a value priced from the current slot odds is saved under the slot model');
  saved:=public.save_pick_predictions(f.league_id,jsonb_build_array(priced||jsonb_build_object('id',f.pick_ids[4],
    'slotProjectedAt',(SELECT slot_projected_at FROM public.draft_picks WHERE id=f.pick_ids[4]))),source);
  PERFORM pg_temp.check_rules(saved=0,'a value priced before the draft order set the pick''s slot is skipped');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_predictions(%L,%L,%L)',f.league_id,
    jsonb_build_array(jsonb_set(priced,'{details,model}','"pick-finish-v1"')),source),
    'Invalid predicted pick values or odds.','a value from the retired season-finish model fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_predictions(%L,%L,%L)',f.league_id,
    jsonb_build_array(priced-'slotProjectedAt'),source),'Invalid predicted pick values or odds.','a value that does not name its slot odds revision fails');
  PERFORM pg_temp.reject_rules(format('SELECT public.save_pick_predictions(%L,%L,%L)',f.league_id,jsonb_build_array(jsonb_set(priced,'{details}','{}')),source),
    'Invalid predicted pick values or odds.','a value without its model fails');
END;
$$;
SELECT set_config('request.jwt.claim.sub','',true);

-- Trade re-analysis waits for every pick the pricing can value and no other: a set draft slot or an unused pick's
-- slot odds for its league's team count.
DO $$
DECLARE f record; source text:='slot-fixture-source'; held boolean:=false; practice uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM slot_fixture;
  UPDATE private.trade_value_sync_state SET content_sha256=source WHERE id;
  UPDATE public.draft_picks SET prediction_source_sha256=source WHERE id NOT IN (f.pick_ids[2],f.used_pick,f.other_pick);
  UPDATE public.draft_picks SET prediction_source_sha256=NULL WHERE id IN (f.pick_ids[2],f.used_pick,f.other_pick);
  BEGIN
    PERFORM public.complete_pick_prediction_refresh(source);
  EXCEPTION WHEN SQLSTATE '40001' THEN held:=true;
  END;
  PERFORM pg_temp.check_rules(held,'an unpriced pick with slot odds holds trade re-analysis');
  UPDATE public.draft_picks SET prediction_source_sha256=source WHERE id=f.pick_ids[2];
  UPDATE public.draft_picks SET projected_slot=NULL,projected_slot_odds=NULL,slot_projection_version=NULL,slot_projected_at=NULL,
    prediction_source_sha256=NULL WHERE id=f.pick_ids[4];
  held:=false;
  BEGIN
    PERFORM public.complete_pick_prediction_refresh(source);
  EXCEPTION WHEN SQLSTATE '40001' THEN held:=true;
  END;
  PERFORM pg_temp.check_rules(held,'an unpriced pick with a set draft slot holds trade re-analysis');
  UPDATE public.draft_picks SET prediction_source_sha256=source WHERE id=f.pick_ids[4];
  UPDATE public.draft_picks SET projected_slot=NULL,projected_slot_odds=NULL,slot_projection_version=NULL,slot_projected_at=NULL,
    prediction_source_sha256=NULL WHERE id=f.pick_ids[6];
  UPDATE public.draft_picks SET projected_slot=1,projected_slot_odds=ARRAY[0.5,0.5]::real[],slot_projection_version='slot-sim-v1',
    slot_projected_at=now() WHERE id=f.other_pick;
  -- A practice (mock) room linked to the pick without odds gives it no slot, so the pricing still cannot value it.
  INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock) VALUES(practice,f.league_id,f.season_id,'snake','in_progress',true);
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id) VALUES(practice,1,1,1,f.member_ids[1],f.pick_ids[6]);
  PERFORM pg_temp.check_rules(public.complete_pick_prediction_refresh(source),
    'a used pick without a slot, a pick without odds that a practice room links and odds for another team count do not hold trade re-analysis');
  DELETE FROM public.drafts WHERE id=practice;
END;
$$;

-- A price stands on the slot odds it was made from or on a set draft slot. A draft slot set after pricing outranks
-- the price on trade cards and details, and new or dropped odds leave no price for any trade reader, so a failed
-- pricing after the projection falls back to the round's value bands.
CREATE TEMP TABLE price_fixture(trade_id uuid);
DO $$
DECLARE f record; source text:='slot-fixture-source'; bands jsonb:='{"early":700,"mid":500,"late":300}';
  odds jsonb[]:=ARRAY['[0.6,0.3,0.1]','[0.3,0.4,0.3]','[0.1,0.3,0.6]']::jsonb[]; trade uuid;
  priced jsonb; saved integer; a uuid; c uuid; practice uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM slot_fixture;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  a:=f.pick_ids[5]; c:=f.pick_ids[6];
  -- A practice (mock) room has linked the second team's 2092 first at the top of its order. That is not the league's
  -- draft order, so every reader below still treats the pick as having no set slot.
  INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock) VALUES(practice,f.league_id,f.season_id,'snake','in_progress',true);
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id) VALUES(practice,1,1,1,f.member_ids[2],a);
  UPDATE private.trade_value_sync_state SET content_sha256=source WHERE id;
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    VALUES(2092,1,'early',700,false,now()),(2092,1,'mid',500,false,now()),(2092,1,'late',300,false,now())
    ON CONFLICT(draft_year,round,tier) DO UPDATE SET trade_value=EXCLUDED.trade_value;
  -- 2092 slots: the first team's pick second, the second team's pick first, the third team's pick third.
  PERFORM public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids,ARRAY[1,2,3,2,1,3],
    odds||ARRAY[odds[2],odds[1],odds[3]]),'slot-sim-v1',now());
  -- Three teams split slot odds into thirds one slot each: 0.6*700+0.3*500+0.1*300 and 0.1*700+0.3*500+0.6*300.
  priced:=jsonb_build_array(
    jsonb_build_object('id',a,'slot',NULL,'slotProjectedAt',(SELECT slot_projected_at FROM public.draft_picks WHERE id=a),
      'odds',jsonb_build_object('early',0.6,'mid',0.3,'late',0.1),'bands',bands,'value',600,
      'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1.5,'years',1)),
    jsonb_build_object('id',c,'slot',NULL,'slotProjectedAt',(SELECT slot_projected_at FROM public.draft_picks WHERE id=c),
      'odds',jsonb_build_object('early',0.1,'mid',0.3,'late',0.6),'bands',bands,'value',400,
      'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',2.5,'years',1)));
  saved:=public.save_pick_predictions(f.league_id,priced,source);
  PERFORM pg_temp.check_rules(saved=2,'both traded picks are priced from their slot odds');
  saved:=public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids,ARRAY[3,2,1,1,2,3],odds||odds),'slot-sim-v1',
    now()-interval '1 minute');
  PERFORM pg_temp.check_rules(saved IS NULL AND (SELECT count(*)=2 FROM public.draft_picks WHERE id IN (a,c) AND predicted_trade_value IS NOT NULL),
    'a projection read before the saved one leaves the prices made from the saved one');
  -- An open offer between the second and third teams, each giving the other its 2092 first.
  INSERT INTO public.trades(league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(f.league_id,f.season_id,f.member_ids[2],f.member_ids[3],'pending') RETURNING id INTO trade;
  INSERT INTO public.trade_participants(trade_id,league_id,member_id,sort_order,is_initiator,proposed_at)
    VALUES(trade,f.league_id,f.member_ids[2],0,true,now()),(trade,f.league_id,f.member_ids[3],1,false,now());
  INSERT INTO public.trade_items(trade_id,league_id,side,pick_id,from_member_id,to_member_id)
    VALUES(trade,f.league_id,'proposer',a,f.member_ids[2],f.member_ids[3]),(trade,f.league_id,'recipient',c,f.member_ids[3],f.member_ids[2]);
  INSERT INTO price_fixture VALUES(trade);
END;
$$;
SELECT set_config('request.jwt.claim.sub','',true);
-- Trade cards, details and the public page price a pick here. A quote and a re-analysis price it in the trade
-- service's scorer, so each named state keeps their real inputs; pick-slot-quote-scoring.mts scores them and checks
-- the prices this recipe names for that state.
CREATE TEMP TABLE scored_inputs(ord bigserial, state text, pick uuid, kind text, input jsonb);
CREATE FUNCTION pg_temp.pick_prices(p_pick uuid, p_state text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE f record; trade uuid:=(SELECT trade_id FROM price_fixture); key text:=repeat('c',64); estimate jsonb; reanalysis jsonb;
  public_row jsonb;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[2]::text,true);
  estimate:=private.build_trade_estimate_inputs(f.user_ids[2],f.member_ids[2],jsonb_build_array(
    jsonb_build_object('fromMemberId',f.member_ids[2],'toMemberId',f.member_ids[3],'pickId',f.pick_ids[5]),
    jsonb_build_object('fromMemberId',f.member_ids[3],'toMemberId',f.member_ids[2],'pickId',f.pick_ids[6])),false);
  DELETE FROM public.trade_estimate_history WHERE trade_id=trade AND formula_version='pick-slot-fixture';
  reanalysis:=public.get_trade_estimate_reanalysis_inputs(trade,'pick-slot-fixture');
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[2]::text,true);
  SELECT item INTO public_row FROM jsonb_array_elements(public.public_read_v2(f.league_id,'pick-values','{}',key)->'items') item
    WHERE item->>'id'=p_pick::text;
  IF p_state IS NOT NULL THEN
    INSERT INTO scored_inputs(state,pick,kind,input) VALUES(p_state,p_pick,'estimate',estimate),(p_state,p_pick,'reanalysis',reanalysis);
  END IF;
  RETURN jsonb_build_object(
    'card',(SELECT item->'tradeValue' FROM jsonb_array_elements(public.get_trade_cards(f.league_id,f.member_ids[2],ARRAY[trade])->0->'routedItems') item
      WHERE item->>'pickId'=p_pick::text),
    'detail',(SELECT item->'tradeValue' FROM jsonb_array_elements(public.view_trade_details(f.league_id,f.member_ids[2],
      jsonb_build_object('tradeId',trade,'includeRosterPreview',false))->'trade'->'routedItems') item WHERE item->>'pickId'=p_pick::text),
    'public',public_row->'predictedTradeValue');
END;
$$;
-- The practice room's order sets no pick's slot: the slot job and pricing inputs, the picks screen, the trade block,
-- trade cards and details all leave the linked pick without one. Each reader returns one row for the pick.
DO $$
DECLARE f record; trade uuid:=(SELECT trade_id FROM price_fixture); a uuid;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  a:=f.pick_ids[5];
  INSERT INTO public.trade_block_items(league_id,member_id,pick_id) VALUES(f.league_id,f.member_ids[2],a);
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[2]::text,true);
  PERFORM pg_temp.check_rules(jsonb_build_array(
    (SELECT jsonb_agg(pick->'slot') FROM jsonb_array_elements(public.get_pick_slot_inputs(f.league_id)->'picks') pick WHERE pick->>'id'=a::text),
    (SELECT jsonb_agg(pick->'slot') FROM jsonb_array_elements(public.get_pick_prediction_inputs(f.league_id)->'picks') pick WHERE pick->>'id'=a::text),
    (SELECT jsonb_agg(pick->'draftSlot') FROM jsonb_array_elements(public.view_picks(f.league_id,f.member_ids[2])->'picks') pick WHERE pick->>'id'=a::text),
    (SELECT jsonb_agg(item->'asset'->'draftSlot') FROM jsonb_array_elements(public.view_trade_block(f.league_id,f.member_ids[2])->'items') item
      WHERE item->'asset'->>'pickId'=a::text),
    (SELECT jsonb_agg(item->'draftSlot') FROM jsonb_array_elements(public.get_trade_cards(f.league_id,f.member_ids[2],ARRAY[trade])->0->'routedItems') item
      WHERE item->>'pickId'=a::text),
    (SELECT jsonb_agg(item->'draftSlot') FROM jsonb_array_elements(public.view_trade_details(f.league_id,f.member_ids[2],
      jsonb_build_object('tradeId',trade,'includeRosterPreview',false))->'trade'->'routedItems') item WHERE item->>'pickId'=a::text))
    ='[[null],[null],[null],[null],[null],[null]]'::jsonb,'a practice room''s order gives no reader a slot for the pick it links');
  PERFORM set_config('request.jwt.claim.sub','',true);
  DELETE FROM public.trade_block_items WHERE pick_id=a;
END;
$$;
DO $$
DECLARE f record; draft uuid; odds jsonb[]:=ARRAY['[0.6,0.3,0.1]','[0.3,0.4,0.3]','[0.1,0.3,0.6]']::jsonb[];
BEGIN
  SELECT * INTO f FROM slot_fixture;
  PERFORM pg_temp.check_rules(pg_temp.pick_prices(f.pick_ids[5],'priced from slot odds')='{"card":600,"detail":600,"public":600}'::jsonb,
    'trade cards, details and the public page show a price made from the current slot odds');
  PERFORM pg_temp.check_rules((pg_temp.pick_prices(f.pick_ids[6])->>'card')::numeric=400,'trade cards show the other pick''s price');
  -- The draft order now sets the third team's pick first, after it was priced as likely third.
  SELECT draft_id INTO draft FROM public.snake_draft_picks WHERE draft_pick_id=f.pick_ids[4];
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
  VALUES(draft,1,1,1,f.member_ids[3],f.pick_ids[6]);
  PERFORM pg_temp.check_rules(pg_temp.pick_prices(f.pick_ids[6])->'card'='700'::jsonb
    AND pg_temp.pick_prices(f.pick_ids[6])->'detail'='700'::jsonb,
    'trade cards and details value a pick by its set draft slot before it is priced again');
  -- The next projection saves new odds, and the pricing after it fails.
  PERFORM public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids,ARRAY[1,2,3,2,1,3],
    odds||ARRAY[odds[3],odds[2],odds[1]]),'slot-sim-v1',now());
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=ANY(f.pick_ids) AND num_nonnulls(predicted_tier_odds,
    predicted_trade_value,predicted_value_bands,prediction_details,prediction_version,predicted_at,prediction_source_sha256)>0),
    'new slot odds drop every price and its details made from the earlier odds');
  PERFORM pg_temp.check_rules(pg_temp.pick_prices(f.pick_ids[5],'new odds, pricing failed')='{"card":500,"detail":500,"public":null}'::jsonb,
    'after new odds and a failed pricing, trade cards and details fall back to the round''s middle value');
END;
$$;

-- A set slot's tier comes from thirds of the league's own team count and the round's bands from the nearest draft year
-- that has them, as the pricing job reads them: in this three-team league the second slot is the middle tier and the
-- third the late one.
DO $$
DECLARE f record; prices jsonb;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  UPDATE public.snake_draft_picks SET pick_in_round=2 WHERE draft_pick_id=f.pick_ids[6];
  prices:=pg_temp.pick_prices(f.pick_ids[6],'second slot of three');
  PERFORM pg_temp.check_rules(prices-'public'='{"card":500,"detail":500}'::jsonb,
    'trade cards and details value the second slot of three at the middle tier');
  UPDATE public.snake_draft_picks SET pick_in_round=3 WHERE draft_pick_id=f.pick_ids[6];
  prices:=pg_temp.pick_prices(f.pick_ids[6],'third slot of three');
  PERFORM pg_temp.check_rules(prices-'public'='{"card":300,"detail":300}'::jsonb,
    'trade cards and details value the third slot of three at the late tier');
  -- The pick's stored price and bands were dropped with the earlier odds, so only the nearest year's bands remain.
  UPDATE public.dynasty_pick_values SET draft_year=2093,trade_value=trade_value+10 WHERE draft_year=2092 AND round=1;
  prices:=pg_temp.pick_prices(f.pick_ids[6],'nearest year bands');
  PERFORM pg_temp.check_rules(prices-'public'='{"card":310,"detail":310}'::jsonb,
    'with no bands for the pick''s own year, trade cards and details use the nearest year''s');
  UPDATE public.dynasty_pick_values SET draft_year=2092,trade_value=trade_value-10 WHERE draft_year=2093 AND round=1;
  UPDATE public.snake_draft_picks SET pick_in_round=1 WHERE draft_pick_id=f.pick_ids[6];
END;
$$;
-- A projection that leaves a pick out drops its odds and the price made from them.
DO $$
DECLARE f record; source text:='slot-fixture-source'; read_at timestamptz; saved integer;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  SELECT slot_projected_at INTO read_at FROM public.draft_picks WHERE id=f.pick_ids[5];
  saved:=public.save_pick_predictions(f.league_id,jsonb_build_array(jsonb_build_object('id',f.pick_ids[5],'slot',NULL,
    'slotProjectedAt',read_at,'odds',jsonb_build_object('early',0.3,'mid',0.4,'late',0.3),'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'value',500,'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',2,'years',1))),source);
  PERFORM pg_temp.check_rules(saved=1,'the pick is priced from its new odds');
  PERFORM public.save_pick_slot_projections(f.league_id,pg_temp.slot_rows(f.pick_ids[1:3],ARRAY[1,2,3],
    ARRAY['[0.6,0.3,0.1]','[0.3,0.4,0.3]','[0.1,0.3,0.6]']::jsonb[]),'slot-sim-v1',now());
  PERFORM pg_temp.check_rules((SELECT num_nonnulls(projected_slot_odds,predicted_tier_odds,predicted_trade_value,predicted_value_bands,
    prediction_details,prediction_version,predicted_at,prediction_source_sha256)=0 FROM public.draft_picks WHERE id=f.pick_ids[5]),
    'a pick the projection leaves out loses its odds and its price');
  -- A price from the retired season-finish model sits on a pick from before the release, beside a slot model price.
  UPDATE public.draft_picks SET predicted_tier_odds='{"early":0.5,"mid":0.5,"late":0}',predicted_trade_value=600,
    predicted_value_bands='{"early":700,"mid":500,"late":300}',prediction_details='{"model":"pick-finish-v1"}',
    prediction_version='pick-finish-v1',predicted_at=now()-interval '1 day',prediction_source_sha256=source WHERE id=f.used_pick;
  SELECT slot_projected_at INTO read_at FROM public.draft_picks WHERE id=f.pick_ids[1];
  saved:=public.save_pick_predictions(f.league_id,jsonb_build_array(jsonb_build_object('id',f.pick_ids[1],'slot',NULL,
    'slotProjectedAt',read_at,'odds',jsonb_build_object('early',0.6,'mid',0.3,'late',0.1),'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'value',600,'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1.5,'years',0))),source);
  PERFORM pg_temp.check_rules(saved=1,'a pick is priced under the slot model before the release clears old prices');
END;
$$;
SELECT set_config('request.jwt.claim.sub','',true);
\ir ../../supabase/migrations/20270112000300_retire_season_finish_pick_prices.sql
SELECT pg_temp.check_rules((SELECT num_nonnulls(predicted_tier_odds,predicted_trade_value,predicted_value_bands,prediction_details,
  prediction_version,predicted_at,prediction_source_sha256)=0 FROM public.draft_picks WHERE id=f.used_pick),
  'the release clears a price and its details from the retired season-finish model')
FROM slot_fixture f;
SELECT pg_temp.check_rules((SELECT predicted_trade_value=600 AND prediction_version='slot-sim-v1' FROM public.draft_picks WHERE id=f.pick_ids[1]),
  'the release keeps a price made from slot odds')
FROM slot_fixture f;

-- Pricing projects a league first only for a pick the projection can fill: the league's future pick years, and last
-- season's once every team has a standing from it.
DO $$
DECLARE f record; input jsonb; previous uuid:=gen_random_uuid(); member uuid;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  UPDATE public.leagues SET future_pick_years=4 WHERE id=f.league_id;
  input:=public.get_pick_prediction_inputs(f.league_id);
  PERFORM pg_temp.check_rules(input->'futurePickYears'='4'::jsonb AND input->'previousStandings'='false'::jsonb,
    'pricing reads the league''s future pick years and that no season came before');
  INSERT INTO public.league_seasons(id,league_id,season_year,is_current) VALUES(previous,f.league_id,2090,false);
  FOREACH member IN ARRAY f.member_ids[1:2] LOOP
    INSERT INTO public.standings(league_id,league_season_id,member_id,week_number,wins,losses,ties,points_for)
    VALUES(f.league_id,previous,member,20,10,10,0,2000);
  END LOOP;
  PERFORM pg_temp.check_rules(public.get_pick_prediction_inputs(f.league_id)->'previousStandings'='false'::jsonb,
    'last season''s picks wait while a team has no standing from it');
  INSERT INTO public.standings(league_id,league_season_id,member_id,week_number,wins,losses,ties,points_for)
  VALUES(f.league_id,previous,f.member_ids[3],20,10,10,0,2000);
  PERFORM pg_temp.check_rules(public.get_pick_prediction_inputs(f.league_id)->'previousStandings'='true'::jsonb,
    'last season''s picks can be projected once every team has a standing from it');
  DELETE FROM public.standings WHERE league_season_id=previous;
  DELETE FROM public.league_seasons WHERE id=previous;
END;
$$;

-- The 5 AM Eastern item fans out to one item per league, once per day, and each league item calls the slot job.
DO $$
DECLARE f record; queued integer; item bigint; token uuid;
BEGIN
  SELECT * INTO f FROM slot_fixture;
  DELETE FROM private.work_items WHERE kind='pick-slot-projections';
  PERFORM private.enqueue_scheduled_work('2091-01-08 04:59 America/New_York');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='pick-slot-projections'),
    'the daily projection waits until five Eastern, after the player sync');
  PERFORM private.enqueue_scheduled_work('2091-01-08 05:00 America/New_York');
  PERFORM pg_temp.check_rules((SELECT count(*)=1 AND bool_and(payload->>'day'='2091-01-08') FROM private.work_items WHERE kind='pick-slot-projections'),
    'five Eastern queues one league-wide projection item carrying its scheduled day');
  queued:=public.enqueue_pick_slot_projections();
  PERFORM pg_temp.check_rules(queued>=2 AND (SELECT count(*)=1 FROM private.work_items WHERE kind='pick-slot-projections'
    AND league_id=f.league_id AND payload->>'leagueId'=f.league_id::text),'the league-wide item queues one item for each league');
  PERFORM set_config('app.supabase_url','http://127.0.0.1:1',true);
  PERFORM set_config('app.edge_internal_token','pick-slot-test',true);
  UPDATE private.work_items SET status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
    WHERE kind='pick-slot-projections' AND league_id=f.league_id RETURNING id,lease_token INTO item,token;
  PERFORM private.work_execute(item,token);
  PERFORM pg_temp.check_rules((SELECT request.url='http://127.0.0.1:1/functions/v1/api/picks/slot-projections-work'
    AND convert_from(request.body,'UTF8')::jsonb->>'leagueId'=f.league_id::text FROM net.http_request_queue request ORDER BY request.id DESC LIMIT 1),
    'a league item posts its league to the api function''s slot projection route');
  -- A retried league-wide item can fan out again after the league items ran; each league still runs once a day.
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=item;
  PERFORM public.enqueue_pick_slot_projections();
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.work_items WHERE kind='pick-slot-projections' AND league_id=f.league_id),
    'a second fan-out on the same day queues nothing new, even after the league item ran');
END;
$$;

\if :{?emit_scored_inputs}
\pset tuples_only on
\pset format unaligned
SELECT concat_ws(chr(9),'scored-input',state,pick,kind,input::text) FROM scored_inputs ORDER BY ord;
\pset tuples_only off
\pset format aligned
\endif
SELECT count(*) AS checks_passed FROM rules_checks;
ROLLBACK;
