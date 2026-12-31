-- Offers must count personal decisions before paging, not all open conversations.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE inbox AS SELECT * FROM pg_temp.rules_fixture(6, 2027, 'offseason');
GRANT SELECT ON inbox TO authenticated;
CREATE TEMP TABLE deals (n int PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO deals(n) SELECT generate_series(1, 19);
GRANT SELECT ON deals TO authenticated;
DO $$
DECLARE f record; old_season uuid := gen_random_uuid(); players uuid[];
BEGIN
  SELECT * INTO f FROM inbox;
  INSERT INTO league_seasons(id, league_id, season_year, is_current) VALUES (old_season, f.league_id, 2026, false);
  UPDATE leagues SET trade_veto_mode='member_vote', roster_size=16, ir_slots=0, taxi_slots=0 WHERE id=f.league_id;
  UPDATE league_members SET role='co_commissioner' WHERE id=f.member_ids[2];
  INSERT INTO trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status,proposed_at,
      expires_at,veto_window_expires_at,is_multi_team)
    SELECT id,f.league_id,CASE WHEN n=13 THEN old_season ELSE f.season_id END,f.member_ids[5],
      CASE WHEN n IN (15,16,17) THEN f.member_ids[6] ELSE f.member_ids[3] END,
      CASE WHEN n>=15 THEN 'accepted' ELSE 'pending' END::trade_status,now()-interval '1 day',
      CASE WHEN n=12 THEN now() WHEN n=11 THEN NULL ELSE now()+interval '1 hour' END,
      CASE WHEN n=16 THEN now() WHEN n IN (15,17) THEN now()+interval '2 hours' END,n IN (14,17) FROM deals;
  INSERT INTO trade_participants(trade_id,member_id,sort_order,is_initiator,accepted_at)
    SELECT t.id,CASE i WHEN 1 THEN t.proposer_member_id WHEN 2 THEN t.recipient_member_id
      ELSE CASE WHEN n=14 THEN f.member_ids[4] ELSE f.member_ids[3] END END,i-1,i=1,
      CASE WHEN n>=15 OR i=1 OR (n=14 AND i=2) THEN t.proposed_at END
    FROM deals JOIN trades t USING(id) CROSS JOIN generate_series(1,3) i WHERE i<3 OR n IN (14,17);
  INSERT INTO trade_items(trade_id,side,from_member_id,to_member_id,faab_amount)
    SELECT t.id,'proposer',t.proposer_member_id,t.recipient_member_id,n FROM deals JOIN trades t USING(id) WHERE n<>18;
  PERFORM public.hold_trade_for_legality_atomic((SELECT id FROM deals WHERE n=19),'Processing failed');
  PERFORM pg_temp.check_rules((SELECT legality_issues#>>'{0,rule}'='execution' FROM trades JOIN deals USING(id) WHERE n=19),
    'processing failure has no personal roster reason');
  -- One incoming player on a full roster violates both the total and active limits.
  SELECT array_agg(gen_random_uuid()) INTO players FROM generate_series(1,17);
  INSERT INTO public.players(id,first_name,last_name,position) SELECT id,'Robin',id::text,'PG' FROM unnest(players) id;
  INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    SELECT f.league_id,f.season_id,CASE WHEN i=17 THEN f.member_ids[5] ELSE f.member_ids[3] END,players[i],'verification'
    FROM generate_series(1,17) i;
  INSERT INTO trade_items(trade_id,side,from_member_id,to_member_id,player_id)
    SELECT id,'proposer',f.member_ids[5],f.member_ids[3],players[17] FROM deals WHERE n=18;
  PERFORM public.hold_trade_for_legality_atomic((SELECT id FROM deals WHERE n=18));
  PERFORM pg_temp.check_rules((SELECT jsonb_array_length(legality_issues)=2 FROM trades JOIN deals USING(id) WHERE n=18),
    'one held trade has two issues');
END;
$$;
CREATE FUNCTION pg_temp.offers(manager int, params jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE f record;
BEGIN
  SELECT * INTO f FROM inbox;
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[manager]::text,true);
  RETURN public.view_trades(f.league_id,f.member_ids[manager],'{"tab":"offers","offerDecisions":true,"limit":10}'::jsonb || params);
END;
$$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE f record; first_page jsonb; last_page jsonb; legacy jsonb; ids uuid[];
BEGIN
  SELECT * INTO f FROM inbox;
  first_page := pg_temp.offers(3);
  PERFORM pg_temp.check_rules(first_page->>'pendingIncomingCount'='11' AND first_page#>>'{context,pendingIncomingCount}'='11'
    AND first_page->'offerCounts' @> '{"incoming":11,"vetoes":1,"fixes":1,"waiting":1,"review":0}'
    AND first_page->>'hasMore'='true' AND jsonb_array_length(first_page->'trades')=10,
    'eleven current replies before paging, excluding exact expiry and prior seasons');
  PERFORM pg_temp.check_rules(first_page#>>'{trades,1,rosterFix,rule}' IN ('active_slots','roster_size')
    AND NOT (first_page#>'{trades,1,rosterFix}') ? 'suggestedMoves'
    AND NOT (first_page#>'{trades,1,participants,0}') ?| ARRAY['rosterMoves','dropPlayerIds'],
    'only a personal reason and no other manager plan');
  last_page := pg_temp.offers(3,jsonb_build_object('cursor',first_page#>>'{nextCursor,token}'));
  ids := ARRAY(SELECT (card->>'id')::uuid FROM jsonb_array_elements((first_page->'trades') || (last_page->'trades')) card);
  PERFORM pg_temp.check_rules(ids=ARRAY(SELECT id FROM deals WHERE n<=11 OR n IN (14,15,18)
      ORDER BY CASE n WHEN 15 THEN 1 WHEN 18 THEN 2 WHEN 14 THEN 4 ELSE 3 END, id DESC)
    AND last_page->'offerCounts'=first_page->'offerCounts' AND last_page->>'hasMore'='false',
    'stable groups across tied timestamps; no own veto, closed window or execution-only hold');
  PERFORM pg_temp.check_rules(pg_temp.offers(3,jsonb_build_object('offerId',ids[14]))->'trades'
      =jsonb_build_array(last_page#>'{trades,3}') AND pg_temp.offers(3,jsonb_build_object('offerId',
      (SELECT id FROM deals WHERE n=12)))->'trades'='[]', 'a linked offer beyond page one uses the same eligibility and privacy rules');
  PERFORM pg_temp.check_rules(public.view_league_schedule(f.league_id,f.member_ids[3])#>'{context,pendingIncomingExpiries}'
      =first_page#>'{context,pendingIncomingExpiries}' AND jsonb_array_length(first_page#>'{context,pendingIncomingExpiries}')=10,
      'schedule keeps reply deadlines without inventing one for indefinite offers');
  legacy := pg_temp.offers(3,'{"offerDecisions":false}');
  PERFORM pg_temp.check_rules(NOT legacy ? 'offerCounts' AND legacy ? 'block' AND legacy ? 'members', 'legacy contract');
  PERFORM pg_temp.reject_rules(format('SELECT public.view_trades(%L,%L,%L)',f.league_id,f.member_ids[2],'{"tab":"offers","offerDecisions":true}'),
    'This screen is not available.', 'cannot request another member inbox');
  PERFORM pg_temp.check_rules(pg_temp.offers(5)#>>'{offerCounts,fixes}'='0','other team does not inherit roster issues');
END;
$$;
RESET ROLE;
UPDATE leagues SET trade_veto_mode='commissioner' WHERE id=(SELECT league_id FROM inbox);
SELECT pg_temp.check_rules(pg_temp.offers(3)->'offerCounts' @> '{"vetoes":0,"review":1}'
  AND pg_temp.offers(1)#>>'{offerCounts,vetoes}'='2' AND pg_temp.offers(2)#>>'{offerCounts,vetoes}'='2',
  'commissioner and co-commissioner only; keep review windows');
UPDATE leagues SET trade_veto_mode='disabled' WHERE id=(SELECT league_id FROM inbox);
SELECT pg_temp.check_rules(pg_temp.offers(1)->'offerCounts' @> '{"vetoes":0,"review":2}', 'disabled vetoes');
UPDATE leagues SET trade_veto_mode='member_vote', trade_veto_threshold_percent=100 WHERE id=(SELECT league_id FROM inbox);
SELECT public.veto_trade_atomic((SELECT id FROM deals WHERE n=15),(SELECT member_ids[3] FROM inbox));
SELECT pg_temp.check_rules(pg_temp.offers(3)->'offerCounts' @> '{"vetoes":0,"review":1}', 'recorded vote moves to review');
-- A recovered IR player can still have suggested moves even while a second offer disables all of them.
DO $$
DECLARE f record; held uuid := gen_random_uuid(); player uuid := gen_random_uuid(); locks uuid := (SELECT id FROM deals WHERE n=14);
  free_player uuid := gen_random_uuid(); opponent uuid := gen_random_uuid(); taxi uuid := gen_random_uuid();
BEGIN
  SELECT * INTO f FROM inbox;
  UPDATE leagues SET ir_slots=2, taxi_slots=1, allow_inactive_trades=true WHERE id=f.league_id;
  INSERT INTO players(id,first_name,last_name,position,injury_status) VALUES
    (player,'Kevin','Durant','SF','Out'),(free_player,'Jamal','Murray','PG','Out'),(opponent,'Anthony','Davis','PF','Out');
  INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_ir)
    VALUES(f.league_id,f.season_id,f.member_ids[4],player,'verification',true),
      (f.league_id,f.season_id,f.member_ids[4],free_player,'verification',true),
      (f.league_id,f.season_id,f.member_ids[6],opponent,'verification',true);
  INSERT INTO trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status,proposed_at)
    VALUES(held,f.league_id,f.season_id,f.member_ids[4],f.member_ids[6],'accepted',now());
  INSERT INTO trade_participants(trade_id,member_id,sort_order,is_initiator,accepted_at)
    VALUES(held,f.member_ids[4],0,true,now()),(held,f.member_ids[6],1,false,now());
  INSERT INTO trade_items(trade_id,side,from_member_id,to_member_id,faab_amount)
    VALUES(held,'proposer',f.member_ids[4],f.member_ids[6],1);
  UPDATE trade_participants SET drop_player_ids=ARRAY[player] WHERE trade_id=locks AND member_id=f.member_ids[4];
  UPDATE players SET injury_status=NULL WHERE id=player;
  PERFORM public.hold_trade_for_legality_atomic(held);
  PERFORM pg_temp.check_rules((SELECT legality_issues#>>'{0,rule}'='ir_eligibility'
    AND jsonb_array_length(legality_issues#>'{0,suggestedMoves}')=2 FROM trades WHERE id=held), 'real IR hold suggests moving or dropping the recovered player');
  PERFORM pg_temp.check_rules(pg_temp.offers(4)#>>'{offerCounts,fixes}'='0' AND
    pg_temp.offers(4,jsonb_build_object('offerId',held))->'trades'='[]', 'a locked player has no editable fix');
  UPDATE players SET injury_status=NULL WHERE id IN (free_player,opponent);
  PERFORM public.hold_trade_for_legality_atomic(held);
  PERFORM pg_temp.check_rules((SELECT jsonb_array_length(legality_issues)=3 FROM trades WHERE id=held)
    AND pg_temp.offers(4)#>>'{offerCounts,fixes}'='0' AND pg_temp.offers(4,jsonb_build_object('offerId',held))->'trades'='[]',
    'another editable IR move cannot resolve the locked player on the same team');
  PERFORM pg_temp.check_rules(pg_temp.offers(6,jsonb_build_object('offerId',held))#>>'{trades,0,rosterFix,rule}'='ir_eligibility',
    'the other manager still sees a personal repair');
  PERFORM public.set_trade_roster_plan_atomic(held,f.member_ids[6],f.user_ids[6],'{}','{}','{}',
    jsonb_build_array(jsonb_build_object('playerId',opponent,'destination','active')));
  PERFORM pg_temp.check_rules((SELECT jsonb_array_length(legality_issues)=2 FROM trades WHERE id=held)
    AND pg_temp.offers(6,jsonb_build_object('offerId',held))->'trades'='[]',
    'the other manager can save while this roster remains blocked');
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[5]::text,true);
  PERFORM public.withdraw_trade_atomic(locks,f.member_ids[5],f.user_ids[5]);
  PERFORM pg_temp.check_rules(pg_temp.offers(4)#>>'{offerCounts,fixes}'='1' AND
    pg_temp.offers(4,jsonb_build_object('offerId',held))#>>'{trades,0,rosterFix,rule}'='ir_eligibility',
    'releasing the competing offer makes both IR issues one editable fix');
  INSERT INTO players(id,first_name,last_name,position,years_exp,career_regular_season_games) VALUES(taxi,'Alex','Sarr','C',0,0);
  PERFORM private.authorize_taxi_acquisition(f.league_id,f.season_id,f.member_ids[6],taxi,'draft',gen_random_uuid());
  INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_taxi)
    VALUES(f.league_id,f.season_id,f.member_ids[6],taxi,'draft',true);
  INSERT INTO trade_items(trade_id,side,from_member_id,to_member_id,player_id,to_taxi)
    VALUES(held,'recipient',f.member_ids[6],f.member_ids[4],taxi,true);
  UPDATE players SET years_exp=2,career_regular_season_games=65 WHERE id=taxi;
  PERFORM public.hold_trade_for_legality_atomic(held);
  PERFORM pg_temp.check_rules((SELECT legality_issues @> '[{"rule":"taxi_eligibility"}]' FROM trades WHERE id=held)
    AND pg_temp.offers(4)#>>'{offerCounts,fixes}'='0' AND pg_temp.offers(4,jsonb_build_object('offerId',held))->'trades'='[]',
    'a mandatory invalid taxi destination blocks Save despite editable IR moves');
END;
$$;
-- The second league in the browser fixture has an open veto window without participant rows.
DO $$
DECLARE f record; deal uuid; listed jsonb; linked jsonb; viewer int;
  before_counts jsonb[] := ARRAY(SELECT pg_temp.offers(i)->'offerCounts' FROM generate_series(1,6) i ORDER BY i);
BEGIN
  SELECT * INTO f FROM inbox;
  INSERT INTO trades(league_id,league_season_id,proposer_member_id,recipient_member_id,status,accepted_at,veto_window_expires_at)
    VALUES(f.league_id,f.season_id,f.member_ids[5],f.member_ids[6],'accepted',now(),now()+interval '1 day') RETURNING id INTO deal;
  FOREACH viewer IN ARRAY ARRAY[3,5,6] LOOP
    PERFORM pg_temp.check_rules(pg_temp.offers(viewer)->'offerCounts'=before_counts[viewer]
      AND pg_temp.offers(viewer,jsonb_build_object('offerId',deal))->'trades'='[]'
      AND pg_temp.offers(viewer,'{"tab":"history"}')->'trades' @> jsonb_build_array(jsonb_build_object('id',deal)),
      format('a trade without participants or terms is History only for member %s',viewer));
  END LOOP;
  INSERT INTO trade_items(trade_id,side,from_member_id,to_member_id,faab_amount)
    VALUES(deal,'proposer',f.member_ids[5],f.member_ids[6],5);
  FOREACH viewer IN ARRAY ARRAY[5,6] LOOP
    PERFORM pg_temp.check_rules(pg_temp.offers(viewer)->'offerCounts'=before_counts[viewer]
      AND pg_temp.offers(viewer,jsonb_build_object('offerId',deal))->'trades'='[]',
      format('routed member %s cannot veto their own trade without participant rows',viewer));
  END LOOP;
  SELECT card INTO listed FROM jsonb_array_elements(pg_temp.offers(3)->'trades') card WHERE card->>'id'=deal::text;
  linked := pg_temp.offers(3,jsonb_build_object('offerId',deal))#>'{trades,0}';
  PERFORM pg_temp.check_rules(listed->'participants'='[]' AND linked=listed
    AND (pg_temp.offers(3)#>>'{offerCounts,vetoes}')::int=(before_counts[3]->>'vetoes')::int+1,
    'list and linked veto cards preserve an empty participant array');
END;
$$;
TABLE rules_checks;
ROLLBACK;
