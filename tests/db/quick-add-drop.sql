BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  a uuid; b uuid; r uuid;
  pa uuid; pb uuid; pr uuid;
  activating boolean;
  stale boolean;
  v_request_id uuid;
  label text;
BEGIN
  FOREACH activating IN ARRAY ARRAY[false,true] LOOP
    FOREACH stale IN ARRAY ARRAY[false,true] LOOP
      label := CASE WHEN activating THEN 'activation' ELSE 'trim' END || CASE WHEN stale THEN ' stale' ELSE ' required' END;
      SELECT * INTO f FROM pg_temp.rules_fixture(2,9551);
      UPDATE leagues SET roster_size=2, ir_slots=1 WHERE id=f.league_id;
      pa:=gen_random_uuid(); pb:=gen_random_uuid(); pr:=gen_random_uuid();
      a:=gen_random_uuid(); b:=gen_random_uuid(); r:=gen_random_uuid();
      INSERT INTO players(id,first_name,last_name,position,eligible_positions,years_exp,injury_status)
        VALUES(pa,'Player','A','PG',ARRAY['PG'],4,NULL),(pb,'Player','B','PG',ARRAY['PG'],4,NULL),
              (pr,'Player','R','PG',ARRAY['PG'],4,'Out');
      INSERT INTO roster_players(id,league_id,league_season_id,member_id,player_id,acquired_via,is_on_ir)
        VALUES(a,f.league_id,f.season_id,f.member_ids[1],pa,'draft',false),
              (b,f.league_id,f.season_id,f.member_ids[1],pb,'draft',false),
              (r,f.league_id,f.season_id,f.member_ids[1],pr,'draft',activating);
      UPDATE players SET injury_status=NULL WHERE id=pr;
      PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
      PERFORM set_config('request.headers','{}',true);
      SET LOCAL ROLE authenticated;
      IF stale THEN PERFORM public.drop_player_atomic(a); END IF;
      v_request_id:=gen_random_uuid();
      PERFORM set_config('request.headers',jsonb_build_object('x-request-id',v_request_id)::text,true);
      FOR attempt IN 1..2 LOOP
        PERFORM public.drop_player_atomic(b,f.league_id,f.member_ids[1],pb,'active',
          CASE WHEN activating THEN r END,CASE WHEN activating THEN pr END,CASE WHEN activating THEN 'ir' END);
      END LOOP;
      RESET ROLE;
      PERFORM pg_temp.check_rules((SELECT count(*)=2 AND bool_and(player_id IN (pr,CASE WHEN stale THEN pb ELSE pa END))
          AND bool_and(is_on_ir=(player_id=pr AND activating AND stale)) FROM roster_players WHERE league_id=f.league_id),label||' roster');
      PERFORM pg_temp.check_rules((SELECT count(*)=1 AND bool_and(player_id=CASE WHEN stale THEN pa ELSE pb END)
          FROM waiver_wire_log WHERE league_id=f.league_id),label||' waivers');
      PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM roster_transactions WHERE league_id=f.league_id AND transaction_type='fa_drop'),label||' drops');
      PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.request_receipts WHERE request_id=v_request_id),label||' replay');
    END LOOP;
  END LOOP;
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
