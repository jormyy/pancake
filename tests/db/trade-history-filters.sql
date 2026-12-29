-- Trade History search must filter visible deals before paging, including private totals and tied proposals.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE history_league AS SELECT * FROM pg_temp.rules_fixture(4, 2027, 'offseason');
CREATE TEMP TABLE proposals (n int PRIMARY KEY, id uuid DEFAULT gen_random_uuid(), status public.trade_status);
INSERT INTO proposals(n,status) SELECT n, 'completed' FROM generate_series(1,12) n;
INSERT INTO proposals(n,status) VALUES (13,'accepted'),(14,'rejected'),(15,'withdrawn'),(16,'vetoed'),
  (17,'expired'),(18,'countered'),(19,'edited'),(20,'pending');
GRANT SELECT ON history_league, proposals TO authenticated;
DO $$
DECLARE f record; player uuid := gen_random_uuid(); first_pick uuid := gen_random_uuid(); second_pick uuid := gen_random_uuid();
BEGIN
  SELECT * INTO f FROM history_league;
  UPDATE league_members SET team_name = 'North Stars' WHERE id = f.member_ids[3];
  -- Unnamed fixture managers become user, user1 and so on, which a search for R1 or a number would match.
  INSERT INTO profiles(id, display_name, username) VALUES (f.user_ids[1], 'Ana Quill', 'ana_quill'),
      (f.user_ids[2], 'Ben Osei', 'ben_osei'), (f.user_ids[3], 'Zoë Marín', 'zoe_stars')
    ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, username = excluded.username;
  INSERT INTO players(id, sportsdata_id, first_name, last_name, position) VALUES (player, player::text, 'Nikola', 'Jokić', 'C');
  INSERT INTO draft_picks(id, league_id, season_year, round, original_owner_id, current_owner_id)
    VALUES(first_pick, f.league_id, 2028, 1, f.member_ids[4], f.member_ids[1]),
          (second_pick, f.league_id, 2029, 2, f.member_ids[2], f.member_ids[2]);
  UPDATE draft_picks SET projected_slot=4, projected_slot_odds=ARRAY[0.1,0.1,0.2,0.6]::real[],
    slot_projection_version='slot-sim-v1', slot_projected_at=now() WHERE id=first_pick;
  INSERT INTO trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status,proposed_at,notes,is_multi_team)
    SELECT id,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],status,
      CASE WHEN n=1 THEN now()-interval '1 day' ELSE now() END,'Only in notes',n IN (1,20) FROM proposals;
  INSERT INTO trade_participants(trade_id,league_id,member_id,sort_order,is_initiator,accepted_at,proposed_at)
    SELECT t.id,t.league_id,f.member_ids[i],i-1,i=1,
      CASE WHEN t.status IN ('accepted','completed') OR i=1 OR (n=20 AND i=2) THEN t.proposed_at END,t.proposed_at
    FROM proposals JOIN trades t USING(id) CROSS JOIN generate_series(1,3) i WHERE i<3 OR n IN (1,20);
  INSERT INTO trade_items(trade_id,league_id,side,from_member_id,to_member_id,player_id,pick_id,faab_amount) VALUES
    ((SELECT id FROM proposals WHERE n=1),f.league_id,'recipient',f.member_ids[3],f.member_ids[1],player,NULL,0),
    ((SELECT id FROM proposals WHERE n=1),f.league_id,'proposer',f.member_ids[1],f.member_ids[2],NULL,first_pick,0),
    ((SELECT id FROM proposals WHERE n=1),f.league_id,'recipient',f.member_ids[2],f.member_ids[3],NULL,second_pick,0),
    ((SELECT id FROM proposals WHERE n=14),f.league_id,'recipient',f.member_ids[2],f.member_ids[1],NULL,NULL,73);
END;
$$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE f record; page jsonb; ids uuid[]; query text;
  opening jsonb := '{"tab":"history","statuses":["completed","accepted"],"limit":10}';
  closed jsonb := '{"tab":"history","statuses":["rejected","withdrawn","vetoed","expired","countered","edited"]}';
BEGIN
  SELECT * INTO f FROM history_league;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  page := public.view_trades(f.league_id, f.member_ids[1], opening);
  PERFORM pg_temp.check_rules((page->>'historyCount')::int=13 AND jsonb_array_length(page->'trades')=10,
    'opening count includes a fully accepted deal but not partial agreement or closed offers');
  ids := ARRAY(SELECT (row->>'id')::uuid FROM jsonb_array_elements(page->'trades') row);
  page := public.view_trades(f.league_id, f.member_ids[1], opening || jsonb_build_object('cursor',page#>>'{nextCursor,token}'));
  ids := ids || ARRAY(SELECT (row->>'id')::uuid FROM jsonb_array_elements(page->'trades') row);
  PERFORM pg_temp.check_rules(ids=ARRAY(SELECT id FROM proposals WHERE n<=13 ORDER BY n=1,id DESC)
    AND page->>'historyCount'='13' AND page->>'hasMore'='false', 'cursor splits tied times without duplicates or missing trades');
  FOREACH query IN ARRAY ARRAY['  NIK   jokic ', 'North St', 'zoe marin', '@zoe_stars', '2028 Round 1', '2028 1st', 'R1', '1.04', '2028 Rules team 4'] LOOP
    page := public.view_trades(f.league_id,f.member_ids[1],opening || jsonb_build_object('search',query));
    PERFORM pg_temp.check_rules(page->>'historyCount'='1' AND (page#>>'{trades,0,id}')::uuid=(SELECT id FROM proposals WHERE n=1),
      'oldest trade matches ' || query);
  END LOOP;
  FOREACH query IN ARRAY ARRAY['2029 1st','2028 Round 2','Only in notes','73','example.test','%','zoeXstars'] LOOP
    page := public.view_trades(f.league_id,f.member_ids[1],jsonb_build_object('tab','history','search',query));
    PERFORM pg_temp.check_rules(page->>'historyCount'='0', 'no cross-asset, wildcard or private field match for ' || query);
  END LOOP;
  page := public.view_trades(f.league_id,f.member_ids[1],closed);
  PERFORM pg_temp.check_rules(page->>'historyCount'='6' AND jsonb_array_length(page->'trades')=6,'party sees all closed outcomes');
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[3]::text,true);
  page := public.view_trades(f.league_id,f.member_ids[3],closed);
  PERFORM pg_temp.check_rules(page->>'historyCount'='0' AND page->'trades'='[]','nonparty sees no closed cards or counts');
  page := public.view_trades(f.league_id,f.member_ids[3],opening || '{"mine":true}'::jsonb);
  PERFORM pg_temp.check_rules(page->>'historyCount'='1' AND (page#>>'{trades,0,id}')::uuid=(SELECT id FROM proposals WHERE n=1),
    'Mine includes participation beyond proposer and recipient');
END;
$$;
RESET ROLE;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
