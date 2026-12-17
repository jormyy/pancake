BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE pick_fixture AS SELECT * FROM pg_temp.rules_fixture(3,2027,'offseason');
CREATE TEMP TABLE pick_trade (id uuid);
GRANT SELECT ON pick_fixture,pick_trade TO authenticated;
DO $$
DECLARE f record; picks uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()]; offer uuid;
BEGIN
  SELECT * INTO f FROM pick_fixture;
  UPDATE league_members SET team_name=CASE id WHEN f.member_ids[1] THEN 'Matthew' WHEN f.member_ids[2] THEN 'Mike' ELSE 'Justin' END WHERE league_id=f.league_id;
  INSERT INTO draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
  VALUES(picks[1],f.league_id,2028,1,f.member_ids[3],f.member_ids[2]),(picks[2],f.league_id,2029,2,f.member_ids[2],f.member_ids[2]);
  UPDATE draft_picks SET projected_slot=CASE id WHEN picks[1] THEN 2 ELSE 1 END,projected_slot_odds=ARRAY[0.5,0.3,0.2]::real[],
    slot_projection_version='slot-sim-v1',slot_projected_at=now() WHERE id=ANY(picks);
  offer:=public.propose_trade_atomic(f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'{}','{}','{}',picks,NULL,NULL,1,0);
  INSERT INTO pick_trade VALUES(offer);
END;
$$;
SELECT set_config('request.jwt.claim.sub',(SELECT user_ids[1]::text FROM pick_fixture),true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.get_league_activity_feed((SELECT league_id FROM pick_fixture)) WHERE transaction_type='trade_offered'),'pending offers stay private');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT public.accept_trade_atomic((SELECT id FROM pick_trade),(SELECT member_ids[2] FROM pick_fixture));
UPDATE trades SET veto_window_expires_at=now()-interval '1 minute' WHERE id=(SELECT id FROM pick_trade);
SELECT public.complete_accepted_trade_atomic((SELECT id FROM pick_trade));
-- The league's draft order sets the second-round pick third. A practice (mock) room links the first-round pick at the
-- top of its own order, which is no pick's real slot.
DO $$
DECLARE f record; draft uuid:=gen_random_uuid(); practice uuid:=gen_random_uuid();
BEGIN
  SELECT * INTO f FROM pick_fixture;
  INSERT INTO drafts(id,league_id,league_season_id) VALUES(draft,f.league_id,f.season_id);
  INSERT INTO snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
  SELECT draft,6,2,3,f.member_ids[1],id FROM draft_picks WHERE league_id=f.league_id AND round=2;
  INSERT INTO drafts(id,league_id,league_season_id,is_mock) VALUES(practice,f.league_id,f.season_id,true);
  INSERT INTO snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
  SELECT practice,1,1,1,f.member_ids[1],id FROM draft_picks WHERE league_id=f.league_id AND round=1 AND season_year=2028 AND original_owner_id=f.member_ids[3];
END;
$$;
SELECT set_config('request.jwt.claim.sub',(SELECT user_ids[1]::text FROM pick_fixture),true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_rules(jsonb_array_length(trade_picks)=2,'completed activity includes both picks')
FROM public.get_league_activity_feed((SELECT league_id FROM pick_fixture)) WHERE transaction_type='trade_completed';
SELECT pg_temp.check_rules(
  (SELECT bool_and(pick->>'fromMemberId'=(SELECT member_ids[2]::text FROM pick_fixture) AND pick->>'toMemberId'=(SELECT member_ids[1]::text FROM pick_fixture)) FROM jsonb_array_elements(trade_picks) pick),
  'activity keeps sender and recipient after ownership changes')
FROM public.get_league_activity_feed((SELECT league_id FROM pick_fixture)) WHERE transaction_type='trade_completed';
SELECT pg_temp.check_rules(
  (SELECT pick->>'originalTeamName'='Justin' AND pick->>'fromTeamName'='Mike' AND pick->>'toTeamName'='Matthew' FROM jsonb_array_elements(trade_picks) pick WHERE pick->>'round'='1'),
  'original team stays distinct from sender')
FROM public.get_league_activity_feed((SELECT league_id FROM pick_fixture)) WHERE transaction_type='trade_completed';
-- Completed trades show each pick's slot as the other pick screens do: the projection, and the league's draft order
-- slot once it is set, never a practice room's.
SELECT pg_temp.check_rules(
  (SELECT jsonb_agg(jsonb_build_array(pick->'round',pick->'projectedSlot',pick->'draftSlot') ORDER BY pick->>'round') FROM jsonb_array_elements(trade_picks) pick)
    ='[[1,2,null],[2,1,3]]'::jsonb,
  'completed activity gives each pick its projected slot and its draft order slot')
FROM public.get_league_activity_feed((SELECT league_id FROM pick_fixture)) WHERE transaction_type='trade_completed';
SELECT pg_temp.check_rules(
  (SELECT jsonb_agg(asset ORDER BY asset->>'label') FROM jsonb_array_elements(public.view_league_history(f.league_id,f.member_ids[1])->'trades') trade,
    jsonb_array_elements(trade->'participants') participant, jsonb_array_elements(participant->'received') asset WHERE asset->>'kind'='pick')
    ='[{"kind":"pick","label":"2028 Round 1 (orig. Justin)","seasonYear":2028,"round":1,"originalTeamName":"Justin","projectedSlot":2,"draftSlot":null},
       {"kind":"pick","label":"2029 Round 2 (orig. Mike)","seasonYear":2029,"round":2,"originalTeamName":"Mike","projectedSlot":1,"draftSlot":3}]'::jsonb,
  'league history gives each traded pick its year, round, original team and slots')
FROM pick_fixture f;
SELECT pg_temp.check_rules(
  EXISTS(SELECT 1 FROM jsonb_array_elements(public.view_activity((SELECT league_id FROM pick_fixture),(SELECT member_ids[1] FROM pick_fixture))->'rows') row WHERE jsonb_array_length(row->'tradePicks')=2),
  'screen reader preserves both pick routes');
SELECT pg_temp.reject_rules(format('SELECT * FROM public.get_league_activity_feed(%L::uuid)',gen_random_uuid()),'Access denied.','nonmembers cannot read pick routes');
RESET ROLE;
SELECT pg_temp.check_rules((SELECT count(*) FROM rules_checks)=8,'all eight feed assertions execute');
SELECT count(*) AS passed FROM rules_checks;
ROLLBACK;
