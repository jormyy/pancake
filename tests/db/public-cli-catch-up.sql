BEGIN;
\ir rules-support.sql
SET LOCAL session_replication_role=replica;
DO $$
DECLARE
  league uuid; season uuid; completed uuid; members uuid[]; users uuid[];
  player1 uuid:=gen_random_uuid(); player2 uuid:=gen_random_uuid(); rookie uuid:=gen_random_uuid();
  game1 uuid:=gen_random_uuid(); game2 uuid:=gen_random_uuid();
  auction uuid:=gen_random_uuid(); snake uuid:=gen_random_uuid(); pick uuid:=gen_random_uuid(); swap uuid:=gen_random_uuid();
  trade uuid:=gen_random_uuid(); pending uuid:=gen_random_uuid();
  token_key text:=repeat('b',64); r jsonb; v jsonb; name text;
BEGIN
  SELECT league_id,season_id,member_ids,user_ids INTO league,season,members,users FROM pg_temp.rules_fixture(4,2027);
  UPDATE public.leagues SET scoring_settings='{"points":1,"rebounds":1.2,"assists":1.5,"steals":2,"blocks":2,"turnovers":-1,"three_pointers_made":0.5,"double_double":1,"triple_double":2}',invite_code='ABCDEFGHIJKLMNOP' WHERE id=league;
  UPDATE public.league_seasons SET playoff_seed_member_ids=ARRAY[members[1],members[2],members[3],members[4]],playoff_bracket_seed_ids=ARRAY[members[1],members[2],members[3],members[4]],
    playoff_round_weeks=ARRAY[4,5],skipped_weeks=ARRAY[2],nba_trade_deadline='2027-02-01',regular_season_start='2026-10-20',
    regular_season_end='2027-03-20',playoff_start_week=18 WHERE id=season;
  completed:=gen_random_uuid();
  INSERT INTO public.league_seasons(id,league_id,season_year,is_current,playoff_seed_member_ids,playoff_bracket_seed_ids,playoff_round_weeks,skipped_weeks,nba_trade_deadline)
    VALUES(completed,league,2026,false,ARRAY[members[1],members[2],members[3],members[4]],ARRAY[members[1],members[2],members[3],members[4]],ARRAY[3],ARRAY[1],'2026-02-01');

  INSERT INTO public.players(id,first_name,last_name,nba_team,position,eligible_positions,nba_id,headshot_url,injury_status)
    VALUES(player1,'Victor','Wembanyama','SAS','C','{C}','1629001','https://example.invalid/v.png',NULL),
      (player2,'Stephen','Curry','GSW','PG','{PG,SG}','201939','https://example.invalid/s.png','Questionable');
  INSERT INTO public.players(id,first_name,last_name,nba_team,position,eligible_positions,nba_id,draft_status,draft_year,draft_round,draft_overall_pick)
    VALUES(rookie,'Cooper','Flagg','DAL','SF','{SF,PF}','1629002','drafted',2026,1,1);

  INSERT INTO public.nba_games(id,sportsdata_game_id,season_year,game_date,week_number,home_team,away_team,status,nba_game_id,game_time,game_status_text,home_score,away_score)
    VALUES(game1,game1::text,2027,'2026-12-01',1,'SAS','NYK','Final','0022500001','2026-12-01 19:30:00-05','Final',112,104),
      (game2,game2::text,2027,current_date-1,1,'GSW','LAL','Final','0022500002',(current_date + time '22:00')::timestamptz,'Final',118,121);
  INSERT INTO public.nba_games(sportsdata_game_id,season_year,game_date,week_number,home_team,away_team,status,nba_game_id,game_time,game_status_text,home_score,away_score)
    SELECT 'catch-up-'||n,n2.season_year,(DATE '2026-10-20' + n),1+(n/7),'BOS','MIA','Final','002251'||lpad(n::text,4,'0'),(DATE '2026-10-20' + n + time '19:00')::timestamptz,'Final',100+n,99+n
    FROM generate_series(1,60) n, LATERAL (SELECT 2027 AS season_year) n2;

  INSERT INTO public.player_game_stats(player_id,game_id,season_year,week_number,game_date,is_home,did_not_play,minutes_played,points,rebounds,offensive_rebounds,defensive_rebounds,assists,steals,blocks,turnovers,personal_fouls,field_goals_made,field_goals_attempted,three_pointers_made,three_pointers_attempted,free_throws_made,free_throws_attempted,plus_minus,double_double,triple_double)
    VALUES(player1,game1,2027,1,'2026-12-01',true,false,34.5,28,12,3,9,4,1,3,2,2,11,18,2,5,4,5,9,true,false),
      (player1,game2,2027,1,current_date-1,false,false,36,31,10,2,8,6,2,1,3,1,12,20,4,8,3,4,-4,true,false);

  INSERT INTO analytics.player_season_totals(player_id,season_year,games_played,minutes_played,minutes_played_count,points,points_count,rebounds,rebounds_count,offensive_rebounds,offensive_rebounds_count,defensive_rebounds,defensive_rebounds_count,assists,assists_count,steals,steals_count,blocks,blocks_count,turnovers,turnovers_count,personal_fouls,personal_fouls_count,field_goals_made,field_goals_made_count,field_goals_attempted,field_goals_attempted_count,three_pointers_made,three_pointers_made_count,three_pointers_attempted,three_pointers_attempted_count,free_throws_made,free_throws_made_count,free_throws_attempted,free_throws_attempted_count,plus_minus,plus_minus_count,double_double,triple_double)
    VALUES(player1,2027,2,70.5,2,59,2,22,2,5,2,17,2,10,2,3,2,4,2,5,2,3,2,23,2,38,2,6,2,13,2,7,2,9,2,5,2,2,0);

  INSERT INTO public.standings(league_id,league_season_id,member_id,week_number,wins,losses,ties,points_for,points_against,max_possible_points,waiver_priority)
    VALUES(league,season,members[1],1,1,0,0,120.5,110,140,1),(league,season,members[2],1,0,1,0,110,120.5,132,2),
      (league,season,members[1],2,2,0,0,245,220,280,1),(league,season,members[2],2,0,2,0,220,245,265,2),
      (league,completed,members[1],3,9,4,0,1400,1300,1500,1),(league,completed,members[2],3,8,5,0,1380,1310,1490,2);

  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES
    (2027,1,'2026-10-20','2026-10-26'),(2027,2,'2026-10-27','2026-11-02'),(2026,1,'2025-10-21','2025-10-27');

  INSERT INTO public.matchups(league_id,league_season_id,week_number,home_member_id,away_member_id,matchup_type,home_points,away_points,winner_member_id,is_finalized,playoff_round,playoff_position)
    VALUES(league,season,1,members[1],members[2],'regular_season',120.5,110,members[1],true,NULL,NULL),
      (league,season,3,members[1],members[2],'playoff_semifinal',130,125,members[1],true,2,1),
      (league,completed,3,members[1],members[2],'playoff_final',140,138,members[1],true,1,1);

  INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock) VALUES
    (auction,league,season,'auction','pending',false),(snake,league,season,'snake','pending',false);
  INSERT INTO public.draft_orders(draft_id,member_id,position) VALUES(auction,members[1],1),(auction,members[2],2),(snake,members[1],1),(snake,members[2],2);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,current_owner_id,original_owner_id,predicted_trade_value,predicted_value_bands,predicted_tier_odds,predicted_at,prediction_version)
    VALUES(pick,league,2027,1,members[1],members[2],420,'{"early":500,"mid":420,"late":340}','{"early":0.3,"mid":0.5,"late":0.2}',now(),'catch-up-v1');
  INSERT INTO public.draft_pick_swaps(id,league_id,season_year,round,holder_member_id,counterparty_member_id,status,holder_overall_pick,counterparty_overall_pick,draft_id)
    VALUES(swap,league,2027,1,members[1],members[2],'open',1,2,auction);
  INSERT INTO public.dynasty_rankings(source,source_rank,source_player_name,scoring_format,player_id,trade_value,rank_change,fetched_at,source_team,source_positions)
    VALUES('catch-up-source',1,'Victor Wembanyama','points',player1,500,2,now(),'SAS','{C}');
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,source,derived,fetched_at)
    VALUES(2026,1,'early',400,'catch-up-source',false,now());

  INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status,accepted_at,completed_at,notes,proposer_faab_amount,recipient_faab_amount)
    VALUES(trade,league,season,members[1],members[2],'completed',now(),now(),'PRIVATE_SENTINEL',654321098,543210987),
      (pending,league,season,members[1],members[2],'pending',NULL,NULL,'PRIVATE_SENTINEL',0,0);
  INSERT INTO public.trade_items(trade_id,league_id,from_member_id,to_member_id,side,player_id,faab_amount,to_ir,to_taxi)
    VALUES(trade,league,members[1],members[2],'proposer',player2,0,true,false),(trade,league,members[1],members[2],'proposer',NULL,987654321,false,false);

  INSERT INTO public.waiver_claims(league_id,league_season_id,member_id,player_id,status,priority_at_submission,process_date,bid_amount)
    VALUES(league,season,members[1],player2,'pending',1,current_date,876543210);
  INSERT INTO public.faab_balances(league_id,league_season_id,member_id,balance)
    VALUES(league,season,members[1],765432109);
  PERFORM set_config('request.jwt.claim.sub',users[1]::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',users[1],'role','authenticated')::text,true);

  PERFORM pg_temp.check_rules((public.public_read_v2(league,'player-games','{}',token_key)->>'status')::integer=200,'player-games reads');
  r:=public.public_read_v2(league,'player-games',jsonb_build_object('limit',50),token_key);
  v:=public.view_player(league,members[1],jsonb_build_object('section','games','playerId',player1,'seasonYear',2027,'gameLimit',100));
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('id',x->>'id','gameDate',x->>'gameDate','minutes',(x->>'minutesPlayed')::numeric,'points',(x->>'points')::numeric,'oreb',(x->>'offensiveRebounds')::numeric,'dreb',(x->>'defensiveRebounds')::numeric,'plusMinus',(x->>'plusMinus')::numeric) ORDER BY x->>'id') FROM jsonb_array_elements(r->'items') x)
    =(SELECT jsonb_agg(jsonb_build_object('id',x->>'id','gameDate',x->>'game_date','minutes',(x->>'minutes_played')::numeric,'points',(x->>'points')::numeric,'oreb',(x->>'offensive_rebounds')::numeric,'dreb',(x->>'defensive_rebounds')::numeric,'plusMinus',(x->>'plus_minus')::numeric) ORDER BY x->>'id') FROM jsonb_array_elements(v->'lines') x),
    'player game log matches view_player games');
  PERFORM pg_temp.check_rules(NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(r->'items') x JOIN public.v_fantasy_points fp ON fp.stat_id=(x->>'id')::uuid AND fp.league_id=league
    WHERE (x->>'fantasyPoints')::numeric IS DISTINCT FROM fp.fantasy_points),'player game fantasy points match v_fantasy_points');

  r:=public.public_read_v2(league,'nba-games',jsonb_build_object('limit',50),token_key);
  v:=public.public_read_v2(league,'nba-games',jsonb_build_object('limit',50,'offset',50),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=50 AND jsonb_array_length(v->'items')=12,'nba games page walk has no gap');
  PERFORM pg_temp.check_rules(NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(r->'items') a JOIN jsonb_array_elements(v->'items') b ON a->>'id'=b->>'id'),'nba games page walk has no duplicate');
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('id',g.id,'date',g.game_date,'home',g.home_team,'away',g.away_team,'homeScore',g.home_score,'awayScore',g.away_score) ORDER BY g.game_date,g.id)::jsonb FROM public.nba_games g WHERE g.nba_game_id LIKE '002%')
    =(SELECT jsonb_agg(jsonb_build_object('id',x.value->>'id','date',x.value->>'gameDate','home',x.value->>'homeTeam','away',x.value->>'awayTeam','homeScore',(x.value->>'homeScore')::integer,'awayScore',(x.value->>'awayScore')::integer) ORDER BY x.value->>'gameDate',x.value->>'id')::jsonb FROM (SELECT value FROM jsonb_array_elements(r->'items') UNION ALL SELECT value FROM jsonb_array_elements(v->'items')) x),
    'nba games match nba_games');
  r:=public.public_read_v2(league,'nba-games',jsonb_build_object('date','2026-12-01'),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')>0 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r->'items') x WHERE x->>'gameDate'<>'2026-12-01'),'nba games date filter matches');
  r:=public.public_read_v2(league,'player-games',jsonb_build_object('player',player1,'season',2027,'week',1),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=2 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r->'items') x WHERE x->>'playerId'<>player1::text OR (x->>'weekNumber')::integer<>1),'player game filters match');
  PERFORM pg_temp.check_rules((public.public_read_v2(league,'nba-games',jsonb_build_object('date','2026-02-30'),token_key)->>'status')::integer=400,'impossible date rejected');

  r:=public.public_read_v2(league,'league-history','{}',token_key);
  v:=public.view_league_history(league,members[1],'{}');
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=1,'league history reads');
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('id',x->>'id','year',(x->>'seasonYear')::integer,
      'champion',jsonb_build_object('memberId',x->>'championId','teamName',x->>'championName'),
      'standings',x->'standings','stats',jsonb_build_object('teams',(x->>'teamCount')::integer,'games',(x->>'gameCount')::integer,'pointsFor',(x->>'pointsFor')::numeric))
      ORDER BY (x->>'seasonYear')::integer DESC,x->>'id') FROM jsonb_array_elements(r->'items') x)=v->'seasons',
    'league history matches view_league_history seasons');
  PERFORM pg_temp.check_rules(r->'items'->0->>'runnerUpId'=v->'seasons'->0->'standings'->1->>'memberId' AND r->'items'->0->>'runnerUpName'=v->'seasons'->0->'standings'->1->>'teamName','league history runner-up matches view_league_history');

  r:=public.public_read_v2(league,'playoff-bracket','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND r->'items'->0->>'matchupType'='playoff_semifinal' AND (r->'items'->0->>'homeSeed')::integer=1 AND (r->'items'->0->>'awaySeed')::integer=2,'playoff bracket seeds match league season');
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('id',m.id,'round',m.playoff_round,'position',m.playoff_position,'home',m.home_member_id,'away',m.away_member_id) ORDER BY m.id)
      FROM public.matchups m WHERE m.league_id=league AND m.league_season_id=season AND m.matchup_type<>'regular_season' AND NOT m.is_voided)
    =(SELECT jsonb_agg(jsonb_build_object('id',x->>'id','round',(x->>'playoffRound')::integer,'position',(x->>'playoffPosition')::integer,'home',x->>'homeTeamId','away',x->>'awayTeamId') ORDER BY x->>'id') FROM jsonb_array_elements(r->'items') x),
    'playoff bracket matches matchups');

  r:=public.public_read_v2(league,'playoff-seeds','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=4 AND r->'items'->0->>'teamId'=members[1]::text AND r->'items'->1->>'teamId'=members[2]::text,'playoff seeds follow bracket order');

  r:=public.public_read_v2(league,'season-settings','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND r->'items'->0->'skippedWeeks'='[2]'::jsonb AND r->'items'->0->>'tradeDeadline'='2027-02-01' AND (r->'items'->0->>'playoffEntrants')::integer=4,'season settings expose skipped weeks and deadline');

  r:=public.public_read_v2(league,'weekly-standings',jsonb_build_object('season',2027,'week',1),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=2 AND NOT r::text LIKE '%waiver_priority%','weekly standings read without waiver priority');
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('team',st.member_id,'week',st.week_number,'wins',st.wins,'losses',st.losses,'ties',st.ties,'pf',st.points_for,'pa',st.points_against,'max',st.max_possible_points) ORDER BY st.week_number,st.member_id)
      FROM public.standings st WHERE st.league_id=league AND st.league_season_id=season AND st.week_number=1)
    =(SELECT jsonb_agg(jsonb_build_object('team',x->>'teamId','week',(x->>'weekNumber')::integer,'wins',(x->>'wins')::integer,'losses',(x->>'losses')::integer,'ties',(x->>'ties')::integer,'pf',(x->>'pointsFor')::numeric,'pa',(x->>'pointsAgainst')::numeric,'max',(x->>'maxPossiblePoints')::numeric) ORDER BY (x->>'weekNumber')::integer,x->>'teamId') FROM jsonb_array_elements(r->'items') x),
    'weekly standings match standings');
  r:=public.public_read_v2(league,'weekly-standings',jsonb_build_object('limit',50),token_key);
  PERFORM pg_temp.check_rules(
    (SELECT jsonb_agg(jsonb_build_object('season',s.season_year,'week',st.week_number,'team',st.member_id) ORDER BY s.season_year,st.week_number,st.member_id)
      FROM public.standings st JOIN public.league_seasons s ON s.id=st.league_season_id WHERE st.league_id=league)
    =(SELECT jsonb_agg(jsonb_build_object('season',(x.value->>'seasonYear')::integer,'week',(x.value->>'weekNumber')::integer,'team',x.value->>'teamId') ORDER BY x.ordinality) FROM jsonb_array_elements(r->'items') WITH ORDINALITY x(value,ordinality))
    AND r->'items'->0->>'seasonYear'='2026','weekly standings order seasons before weeks');
  r:=public.public_read_v2(league,'weekly-standings',jsonb_build_object('limit',3),token_key);
  v:=public.public_read_v2(league,'weekly-standings',jsonb_build_object('limit',3,'offset',3),token_key);
  PERFORM pg_temp.check_rules((r->'items')||(v->'items')=public.public_read_v2(league,'weekly-standings',jsonb_build_object('limit',6),token_key)->'items' AND (r->>'hasMore')::boolean AND NOT (v->>'hasMore')::boolean,'weekly standings page walk is stable');

  r:=public.public_read_v2(league,'weeks','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=2 AND r->'items'->0->>'weekStart'='2026-10-20','weeks match season_weeks');

  r:=public.public_read_v2(league,'player-season-totals',jsonb_build_object('player',player1),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND (r->'items'->0->>'points')::numeric=59 AND (r->'items'->0->>'threePointersAttempted')::numeric=13 AND (r->'items'->0->>'plusMinus')::numeric=5,'player season totals match analytics');

  r:=public.public_read_v2(league,'player-windows',jsonb_build_object('days',7),token_key);
  v:=(SELECT jsonb_agg(to_jsonb(w)) FROM public.player_window_averages(league,7,NULL) w);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND (r->'items'->0->>'days')::integer=7 AND (r->'items'->0->>'playerId')::uuid=player1,'player windows read');
  PERFORM pg_temp.check_rules((SELECT (x->>'avgFantasyPoints')::numeric FROM jsonb_array_elements(r->'items') x WHERE x->>'playerId'=player1::text)=(SELECT (x->>'avg_fantasy_points')::numeric FROM jsonb_array_elements(v) x WHERE x->>'player_id'=player1::text),'player windows match player_window_averages');

  r:=public.public_read_v2(league,'dynasty-rankings',jsonb_build_object('source','catch-up-source'),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND (r->'items'->0->>'tradeValue')::numeric=500 AND (r->'items'->0->>'scoringFormat')='points' AND (r->'items'->0->>'playerId')::uuid=player1,'dynasty rankings match dynasty_rankings');

  r:=public.public_read_v2(league,'dynasty-pick-values',jsonb_build_object('season',2026,'tier','early'),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND (r->'items'->0->>'tradeValue')::numeric=400 AND (r->'items'->0->>'source')='catch-up-source','dynasty pick values match dynasty_pick_values');

  r:=public.public_read_v2(league,'pick-values',jsonb_build_object('team',members[1]),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND (r->'items'->0->>'predictedTradeValue')::numeric=420 AND (r->'items'->0->'predictedTierOdds'->>'mid')::numeric=0.5,'pick values match draft_picks predictions');

  r:=public.public_read_v2(league,'draft-order',jsonb_build_object('draft',auction),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=2 AND r->'items'->0->>'teamId'=members[1]::text,'draft order matches draft_orders');

  r:=public.public_read_v2(league,'draft-swaps','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=1 AND (r->'items'->0->>'holderOverallPick')::integer=1,'pick swaps match draft_pick_swaps');

  r:=public.public_read_v2(league,'trade-terms',jsonb_build_object('trade',trade),token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=2 AND (SELECT count(*) FROM jsonb_array_elements(r->'items') x WHERE x->>'kind'='budget' AND x->>'side'='proposer' AND NOT (x ? 'faabAmount'))=1 AND r->'items'->0->>'toIR' IN ('true','false') AND r::text NOT LIKE '%987654321%','completed trade terms expose roster destinations without budget amounts');
  PERFORM pg_temp.check_rules(public.public_read_v2(league,'trade-terms',jsonb_build_object('trade',pending),token_key)=public.public_read_v2(league,'trade-terms',jsonb_build_object('trade',gen_random_uuid()),token_key),'pending trade terms stay private');

  r:=public.public_read_v2(league,'rookie-prospects','{}',token_key);
  PERFORM pg_temp.check_rules((r->>'status')::integer=200 AND jsonb_array_length(r->'items')=1 AND (r->'items'->0->>'id')::uuid=rookie AND (r->'items'->0->>'draftOverallPick')::integer=1,'rookie pool matches rookie_draft_pool');

  FOR name IN SELECT unnest(ARRAY['player-games','nba-games','player-season-totals','player-windows','weekly-standings','weeks','league-history','playoff-bracket','playoff-seeds','season-settings','dynasty-rankings','dynasty-pick-values','pick-values','draft-order','draft-swaps','trade-terms','rookie-prospects']) LOOP
    r:=public.public_read_v2(league,name,'{}',token_key);
    PERFORM pg_temp.check_rules(r::text NOT LIKE '%PRIVATE_SENTINEL%' AND r::text NOT LIKE '%ABCDEFGHIJKLMNOP%' AND r::text NOT LIKE '%987654321%' AND r::text NOT LIKE '%876543210%' AND r::text NOT LIKE '%765432109%' AND r::text NOT LIKE '%654321098%' AND r::text NOT LIKE '%543210987%' AND r::text NOT LIKE '%bid_amount%' AND r::text NOT LIKE '%waiver_priority%' AND r::text NOT LIKE '%email%' AND r::text NOT LIKE '%lineup%','private values absent from catch-up resource '||name);
  END LOOP;

  PERFORM pg_temp.check_rules(NOT has_function_privilege('anon','public.public_read_v2(uuid,text,jsonb,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.public_read_v2(uuid,text,jsonb,text)','EXECUTE'),'reader remains service-only');
  PERFORM pg_temp.check_rules(NOT has_table_privilege('anon','public.trades','INSERT') AND NOT has_table_privilege('authenticated','public.trades','INSERT') AND NOT has_table_privilege('anon','public.players','UPDATE') AND NOT has_table_privilege('authenticated','public.players','UPDATE'),'anonymous and account roles cannot write');
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
