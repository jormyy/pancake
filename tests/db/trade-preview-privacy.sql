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
ROLLBACK;
