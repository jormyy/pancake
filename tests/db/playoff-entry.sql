BEGIN;

CREATE FUNCTION pg_temp.check_playoff_entry(teams int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  league uuid := gen_random_uuid();
  season uuid := gen_random_uuid();
  manager uuid;
  year int := 9300 + teams;
  draft drafts;
  leader uuid;
  seeds uuid[];
  result jsonb;
  payload jsonb;
  token jsonb;
  i int;
BEGIN
  INSERT INTO season_weeks(season_year,week_number,week_start,week_end)
    SELECT year,w,make_date(year,1,1)+7*(w-1),make_date(year,1,7)+7*(w-1) FROM generate_series(1,24) w;
  FOR i IN 1..teams LOOP
    manager := gen_random_uuid();
    INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
      VALUES(manager,'authenticated','authenticated',manager||'@example.test','{}','{}');
    IF i=1 THEN
      INSERT INTO leagues(id,name,slug,commissioner_id,status,playoff_start_week)
        VALUES(league,'Playoff entry',league::text,manager,'setup',17);
      INSERT INTO league_seasons(id,league_id,season_year,is_current) VALUES(season,league,year,true);
    END IF;
    INSERT INTO league_members(league_id,user_id,role,team_name)
      VALUES(league,manager,CASE WHEN i=1 THEN 'commissioner' ELSE 'manager' END::league_member_role,'Team '||i);
  END LOOP;

  -- The last opening-day tiebreaker must still be able to win the regular season.
  SELECT member_id INTO leader FROM private.playoff_seed_rankings(league,season,17) WHERE seed_rank=teams;
  IF teams=6 THEN
    BEGIN
      PERFORM generate_playoff_bracket_atomic(league);
      RAISE EXCEPTION 'Setup froze the opening standings before the schedule existed';
    EXCEPTION WHEN SQLSTATE '22023' THEN
      IF SQLERRM NOT LIKE '%regular season schedule%' THEN RAISE; END IF;
    END;
    IF EXISTS (SELECT 1 FROM league_seasons WHERE id=season AND (playoff_seed_member_ids IS NOT NULL OR playoff_bracket_seed_ids IS NOT NULL))
      OR EXISTS (SELECT 1 FROM matchups WHERE league_season_id=season) THEN
      RAISE EXCEPTION 'Failed generation left a bracket behind';
    END IF;
    result := replace_regular_season_matchups_atomic(league,season);
    IF (result->>'inserted')::int IS DISTINCT FROM 48 THEN RAISE EXCEPTION 'Schedule was blocked: %',result; END IF;
  END IF;
  result := replace_regular_season_matchups_atomic(league,season,teams=6);
  IF (result->>'inserted')::int IS DISTINCT FROM (teams/2)*16 THEN RAISE EXCEPTION 'Incomplete schedule: %',result; END IF;
  draft := start_auction_draft_atomic(league);
  IF draft.is_mock OR (SELECT count(*) FROM draft_orders WHERE draft_id=draft.id) <> teams THEN
    RAISE EXCEPTION 'Expected a real auction for % teams',teams;
  END IF;
  UPDATE drafts SET status='completed',completed_at=now() WHERE id=draft.id;
  UPDATE leagues SET status='active' WHERE id=league;
  FOR i IN 1..16 LOOP
    token := capture_score_inputs(season,i);
    SELECT jsonb_agg(jsonb_build_object('id',id,'input_token',token,
      'winner_member_id',CASE WHEN away_member_id=leader THEN away_member_id ELSE home_member_id END,
      'home_points',100,'away_points',CASE WHEN away_member_id=leader THEN 110 ELSE 90 END)) INTO payload
      FROM matchups WHERE league_season_id=season AND week_number=i;
    PERFORM finalize_score_week_atomic(league,season,i,payload,'[]');
  END LOOP;
  IF teams=6 THEN
    PERFORM generate_playoff_bracket_atomic(league);
    IF NOT EXISTS (SELECT 1 FROM private.playoff_seed_rankings(league,season,17) WHERE member_id=leader AND wins=16 AND seed_rank=1)
      OR NOT EXISTS (SELECT 1 FROM league_seasons WHERE id=season AND playoff_seed_member_ids[1]=leader AND cardinality(playoff_seed_member_ids)=4)
      OR NOT EXISTS (SELECT 1 FROM matchups WHERE league_season_id=season AND matchup_type='playoff_semifinal' AND home_member_id=leader) THEN
      RAISE EXCEPTION 'The 16–0 winner missed the top seed';
    END IF;
    RETURN;
  END IF;

  result := apply_season_boundary_after_grace(league,season,'generate',make_timestamptz(year,5,1,12,0,0,'UTC'));
  SELECT playoff_bracket_seed_ids INTO seeds FROM league_seasons WHERE id=season;
  IF result->>'applied' IS DISTINCT FROM 'true' OR cardinality(seeds) IS DISTINCT FROM teams OR seeds[1] IS DISTINCT FROM leader
    OR NOT EXISTS (SELECT 1 FROM leagues WHERE id=league AND status='playoffs' AND playoff_entrants IS NULL AND playoff_round_lengths IS NULL) THEN
    RAISE EXCEPTION 'Default % team generation did not advance with frozen seeds: %',teams,result;
  END IF;
  IF teams=3 THEN
    UPDATE matchups SET winner_member_id=away_member_id,is_finalized=true,finalized_at=now()
      WHERE league_season_id=season AND matchup_type='playoff_semifinal' AND week_number=17 AND home_member_id=seeds[2] AND away_member_id=seeds[3];
    IF NOT FOUND THEN RAISE EXCEPTION 'The top seed did not get the bye'; END IF;
    PERFORM advance_playoff_bracket_atomic(league);
  END IF;
  UPDATE matchups SET winner_member_id=home_member_id,is_finalized=true,finalized_at=now()
    WHERE league_season_id=season AND matchup_type='playoff_final' AND home_member_id=leader AND away_member_id=seeds[teams]
      AND week_number=CASE WHEN teams=2 THEN 17 ELSE 18 END AND end_week_number=18;
  IF NOT FOUND OR (SELECT count(*) FROM matchups WHERE league_season_id=season AND matchup_type<>'regular_season')<>teams-1 THEN
    RAISE EXCEPTION 'Wrong championship window or finalists for % teams',teams;
  END IF;
  IF generate_playoff_bracket_atomic(league)->>'skipped' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Replaced a finished bracket'; END IF;
  PERFORM advance_season_atomic(league);
  PERFORM set_config('request.jwt.claim.sub',(SELECT user_id::text FROM league_members WHERE id=leader),true);
  IF view_league_history(league,leader)#>>'{seasons,0,champion,memberId}' IS DISTINCT FROM leader::text THEN
    RAISE EXCEPTION 'Missing champion after rollover for % teams',teams;
  END IF;
END;
$$;

SELECT pg_temp.check_playoff_entry(2);
SELECT pg_temp.check_playoff_entry(3);
SELECT pg_temp.check_playoff_entry(6);
ROLLBACK;
