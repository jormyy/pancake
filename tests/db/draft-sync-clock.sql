-- Guards the fixed bug where Sync Traded Picks erased the deadline of the team on the clock,
-- so the minute job never picked for an absent manager and the rookie draft stopped.
BEGIN;
CREATE FUNCTION pg_temp.started_rookie_draft(p_name text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_users uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  v_members uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  v_league uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id,aud,role,email,raw_user_meta_data) SELECT id,'authenticated','authenticated',id||'@example.test','{}' FROM unnest(v_users) id;
  INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,playoff_entrants,playoff_round_lengths)
    VALUES(v_league,p_name,v_league::text,v_users[1],'offseason',10,2,ARRAY[1]);
  INSERT INTO league_seasons(league_id,season_year,is_current) VALUES(v_league,2096,true);
  INSERT INTO league_members(id,league_id,user_id,role,team_name)
    VALUES(v_members[1],v_league,v_users[1],'commissioner','First'),(v_members[2],v_league,v_users[2],'manager','Second');
  INSERT INTO draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
    SELECT v_league,2095,r,m,m FROM unnest(v_members) m CROSS JOIN generate_series(1,3) r;
  PERFORM set_config('request.jwt.claim.sub',v_users[1]::text,true);
  RETURN (public.start_rookie_draft_atomic(v_league,3,false,60,'auto_pick')->>'id')::uuid;
END;
$$;
DO $$
DECLARE
  v_draft uuid;
  v_on_clock uuid;
  v_deadline timestamptz;
  v_slot snake_draft_picks%ROWTYPE;
  v_job record;
  v_at timestamptz;
BEGIN
  INSERT INTO players(first_name,last_name,position,eligible_positions,years_exp,nba_draft_number,nba_id,draft_status,draft_year,draft_round,draft_overall_pick)
    SELECT 'Synthetic sync',gen_random_uuid()::text,'PG',ARRAY['PG'],0,n,'draft-sync-clock-'||n,'drafted',2095,1,n FROM generate_series(1,6) n;

  v_draft := pg_temp.started_rookie_draft('Sync keeps the clock');
  -- The clock is a second from running out, so the minute job's turn below finds it expired.
  UPDATE snake_draft_picks SET timer_expires_at=clock_timestamp()+interval '1 second'
   WHERE draft_id=v_draft AND overall_pick=1 RETURNING member_id,timer_expires_at INTO v_on_clock,v_deadline;
  PERFORM public.reseed_rookie_draft_picks_atomic(v_draft,3);
  SELECT * INTO v_slot FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=1;
  IF v_slot.member_id IS DISTINCT FROM v_on_clock OR v_slot.timer_expires_at IS DISTINCT FROM v_deadline THEN
    RAISE EXCEPTION 'Sync changes the deadline of the team on the clock: expected % for %, got % for %',
      v_deadline,v_on_clock,v_slot.timer_expires_at,v_slot.member_id;
  END IF;
  IF (SELECT count(*) FROM snake_draft_picks WHERE draft_id=v_draft AND timer_expires_at IS NOT NULL)<>1 THEN
    RAISE EXCEPTION 'Sync puts a clock on a pick that is not on the clock';
  END IF;
  PERFORM pg_sleep(1.1);
  SELECT * INTO v_job FROM public.process_expired_snake_picks_atomic() job WHERE job.draft_id=v_draft;
  IF v_job.pick_id IS DISTINCT FROM v_slot.id OR v_job.member_id IS DISTINCT FROM v_on_clock OR v_job.picked IS DISTINCT FROM true
     OR (SELECT player_id FROM snake_draft_picks WHERE id=v_slot.id) IS DISTINCT FROM v_job.player_id THEN
    RAISE EXCEPTION 'The minute job does not pick for the team whose clock ran out after a sync: %',to_jsonb(v_job);
  END IF;

  v_draft := pg_temp.started_rookie_draft('Sync restores a lost clock');
  UPDATE snake_draft_picks SET timer_expires_at=NULL WHERE draft_id=v_draft;
  v_at := clock_timestamp();
  PERFORM public.reseed_rookie_draft_picks_atomic(v_draft,3);
  SELECT * INTO v_slot FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=1;
  IF v_slot.timer_expires_at IS NULL OR extract(epoch FROM v_slot.timer_expires_at-v_at) NOT BETWEEN 59.9 AND 61 THEN
    RAISE EXCEPTION 'Sync leaves a draft that had lost its clock without a full 60 second clock: %',v_slot.timer_expires_at-v_at;
  END IF;
END;
$$;
ROLLBACK;
