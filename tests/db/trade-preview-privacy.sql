\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
DO $$
DECLARE
  f record; p uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  first_offer uuid; counter uuid; by_id text; by_check text;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(3,9633);
  UPDATE leagues SET trade_veto_mode='commissioner',trade_veto_window_hours=24 WHERE id=f.league_id;
  INSERT INTO players(id,first_name,last_name,position,eligible_positions)
    SELECT id,'Private','Player '||n,'PG',ARRAY['PG'] FROM unnest(p) WITH ORDINALITY AS ids(id,n);
  INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(f.league_id,f.season_id,f.member_ids[1],p[1],'draft'),
      (f.league_id,f.season_id,f.member_ids[2],p[2],'draft'),(f.league_id,f.season_id,f.member_ids[2],p[3],'draft');
  first_offer:=public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],ARRAY[p[1]],ARRAY[p[2]],'{}','{}');
  by_id:='SELECT public.get_trade_roster_preview(%L,%L)';
  by_check:='SELECT public.preview_trade_legality(%L,%L,NULL,NULL,''{}'',%L)';
  PERFORM pg_temp.reject_rules(format(by_id,first_offer,f.user_ids[3]),'%cannot view%','another team cannot open a pending offer');
  PERFORM pg_temp.reject_rules(format(by_check,f.user_ids[3],f.league_id,first_offer),'%cannot view%','another team cannot check a pending offer');
  PERFORM pg_temp.check_rules(jsonb_array_length(public.get_trade_roster_preview(first_offer,f.user_ids[2]))=2,'the receiving team opens it');

  counter:=public.submit_trade_offer_atomic(f.user_ids[2],gen_random_uuid(),f.member_ids[2],'counter',jsonb_build_object(
    'tradeId',first_offer,'offerPlayerIds',ARRAY[p[3]],'requestPlayerIds',ARRAY[p[1]]));
  PERFORM public.accept_trade_atomic(counter,f.member_ids[1]);
  PERFORM pg_temp.check_rules(jsonb_array_length(public.get_trade_roster_preview(counter,f.user_ids[3]))=2,'the league opens an accepted trade');
  PERFORM pg_temp.check_rules((SELECT countered_from_trade_id=first_offer FROM trades WHERE id=counter),'an accepted counter names the first offer');
  PERFORM pg_temp.reject_rules(format(by_id,first_offer,f.user_ids[3]),'%cannot view%','the first offer stays private');
  PERFORM pg_temp.check_rules(jsonb_array_length(public.get_trade_roster_preview(first_offer,f.user_ids[1]))=2,'its own team still opens it');
END;
$$;
DO $$
DECLARE
  f record; p uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  accepted uuid; rival jsonb; own jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4,9635);
  UPDATE leagues SET roster_size=3,ir_slots=1,trade_veto_mode='commissioner',trade_veto_window_hours=24 WHERE id=f.league_id;
  INSERT INTO players(id,first_name,last_name,position,eligible_positions,injury_status)
    SELECT id,'Held','Player '||n,'PG',ARRAY['PG'],'Out' FROM unnest(p) WITH ORDINALITY AS ids(id,n);
  -- Team 2: 1 is in a pending offer, 2 is a waiver drop, 3 is in an accepted trade and 4 is free.
  INSERT INTO roster_players(league_id,league_season_id,member_id,player_id,acquired_via,is_on_ir)
    SELECT f.league_id,f.season_id,f.member_ids[CASE WHEN n<=4 THEN 2 ELSE 4 END],p[n],'draft',n=4 FROM generate_series(1,5) n;
  PERFORM public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[2],f.member_ids[3],ARRAY[p[1]],'{}','{}','{}',NULL,NULL,0,1);
  INSERT INTO waiver_claims(league_id,league_season_id,member_id,player_id,drop_player_id,priority_at_submission,status,process_date)
    VALUES(f.league_id,f.season_id,f.member_ids[2],p[6],p[2],1,'pending',current_date+1);
  accepted:=public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[2],f.member_ids[4],ARRAY[p[3]],ARRAY[p[5]],'{}','{}');
  PERFORM public.accept_trade_atomic(accepted,f.member_ids[4]);

  UPDATE leagues SET roster_size=2 WHERE id=f.league_id;
  rival:=public.preview_trade_legality(f.user_ids[1],f.league_id,f.member_ids[1:2],'[]')->1;
  own:=public.preview_trade_legality(f.user_ids[2],f.league_id,f.member_ids[1:2],'[]')->1;
  PERFORM pg_temp.check_rules(rival->'unavailableMoves'=jsonb_build_object(p[3],'Reserved by another trade.'),
    'a rival sees only the hold of an accepted trade');
  PERFORM pg_temp.check_rules(own->'unavailableMoves'=jsonb_build_object(p[1],'Reserved by another trade.',
    p[2],'Reserved as a pending waiver drop.',p[3],'Reserved by another trade.'),'a team still sees all of its own holds');
  PERFORM pg_temp.check_rules((SELECT array_agg(DISTINCT move->>'playerId' ORDER BY move->>'playerId')=(SELECT array_agg(id::text ORDER BY id::text) FROM unnest(p[1:2]) id)
    FROM jsonb_array_elements(rival->'reasons') reason,jsonb_array_elements(reason->'suggestedMoves') move WHERE reason->>'rule'='active_slots'),
    'a rival cannot read a private hold from a missing suggestion');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(own->'reasons') reason,jsonb_array_elements(reason->'suggestedMoves') move
    WHERE move->>'playerId'=ANY(p[1:3]::text[])),'a team is not told to move a held player');
END;
$$;
ROLLBACK;
