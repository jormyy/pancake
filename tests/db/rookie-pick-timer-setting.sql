BEGIN;
CREATE FUNCTION pg_temp.assert_true(value boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF value IS DISTINCT FROM true THEN RAISE EXCEPTION '%',label; END IF; END;
$$;
CREATE FUNCTION pg_temp.purge_league(p_league uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_table record;
BEGIN
  SET LOCAL session_replication_role = replica;
  FOR v_table IN SELECT table_schema, table_name FROM information_schema.columns
    WHERE column_name = 'league_id' AND table_schema IN ('public','private')
      AND (table_schema, table_name) IN (SELECT table_schema, table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE')
  LOOP
    EXECUTE format('DELETE FROM %I.%I WHERE league_id = $1', v_table.table_schema, v_table.table_name) USING p_league;
  END LOOP;
  DELETE FROM leagues WHERE id = p_league;
  SET LOCAL session_replication_role = origin;
END;
$$;
CREATE FUNCTION pg_temp.seed(p_league uuid, p_name text) RETURNS uuid[] LANGUAGE plpgsql AS $$
DECLARE
  v_users uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  v_members uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
BEGIN
  PERFORM pg_temp.purge_league(p_league);
  INSERT INTO auth.users(id,aud,role,email,raw_user_meta_data) SELECT id,'authenticated','authenticated',id||'@example.test','{}' FROM unnest(v_users)id;
  INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,playoff_entrants,playoff_round_lengths)
    VALUES(p_league,p_name,p_league::text,v_users[1],'offseason',10,2,ARRAY[1]);
  INSERT INTO league_seasons(league_id,season_year,is_current) VALUES(p_league,2091,true);
  INSERT INTO league_members(id,league_id,user_id,role) VALUES(v_members[1],p_league,v_users[1],'commissioner'),(v_members[2],p_league,v_users[2],'manager');
  INSERT INTO draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
    SELECT p_league,2090,r,m,m FROM unnest(v_members)m CROSS JOIN generate_series(1,2)r;
  PERFORM set_config('request.jwt.claim.sub',v_users[1]::text,true);
  RETURN v_members;
END;
$$;
CREATE FUNCTION pg_temp.as_user(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub',p_user::text,true);
  SELECT set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'role','authenticated')::text,true);
$$;
CREATE FUNCTION pg_temp.save_timer(p_league uuid, p_settings jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.as_user((SELECT commissioner_id FROM leagues WHERE id=p_league));
  PERFORM update_league_settings_atomic(p_league,p_settings);
END;
$$;
DO $$
DECLARE
  v_official uuid := 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd';
  v_control uuid := gen_random_uuid();
  v_two_weeks int := 1209600;
  v_members uuid[];
  v_draft uuid;
  v_control_draft uuid;
  v_before jsonb;
  v_after jsonb;
  v_pick uuid;
  v_seconds numeric;
  v_rejected boolean;
  v_window_start timestamptz;
  v_window_end timestamptz;
BEGIN
  INSERT INTO players(first_name,last_name,position,eligible_positions,years_exp,nba_draft_number,nba_id,draft_status,draft_year,draft_round,draft_overall_pick)
    SELECT 'Pick timer',gen_random_uuid()::text,'PG',ARRAY['PG'],0,n,'pick-timer-'||n,'drafted',2090,1,n FROM generate_series(1,8)n;

  v_members := pg_temp.seed(v_official,'Renamed Club');
  PERFORM pg_temp.assert_true(private.league_rookie_pick_timer_seconds(v_official)=v_two_weeks,'Renamed Official League resolves two weeks by id');
  PERFORM pg_temp.assert_true((draft_timer_start_warning(v_official,2)->>'timerSeconds')::int=v_two_weeks,'Official start warning reports two weeks');
  PERFORM pg_temp.assert_true((draft_timer_start_warning(v_official,2)->>'code') IS NULL,'Official start warning has no opening-night cutoff');
  v_window_start := clock_timestamp();
  v_draft := (start_rookie_draft_atomic(v_official,2)->>'id')::uuid;
  v_window_end := clock_timestamp();
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=v_two_weeks AND NOT opening_night_completion FROM drafts WHERE id=v_draft),'Official League omitted timer stores two weeks without the opening-night finish');
  PERFORM pg_temp.assert_true((SELECT timer_expires_at BETWEEN v_window_start+make_interval(secs=>v_two_weeks) AND v_window_end+make_interval(secs=>v_two_weeks)
    FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=1),'First deadline is exactly two weeks after the clock starts');
  PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM snake_draft_picks WHERE draft_id=v_draft AND timer_expires_at IS NOT NULL),'Only the first pick has a deadline');
  INSERT INTO nba_games(nba_game_id,season_year,game_date,week_number,game_time,home_team,away_team,status)
    VALUES('0029100001',2091,current_date-1,1,now()-interval '1 day','BOS','NYK','Final');
  PERFORM pg_temp.assert_true(private.draft_timer_opening_night_cutoff(2091) < clock_timestamp(),'Opening night has passed for the test season');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM private.draft_timer_complete_opening_night(500) WHERE draft_id=v_draft),'Opening night does not finish a new Official draft');
  DELETE FROM nba_games WHERE nba_game_id='0029100001';
  PERFORM pg_temp.assert_true((SELECT status='in_progress' FROM drafts WHERE id=v_draft),'New Official draft stays open after opening night');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM process_expired_snake_pick_atomic(v_draft) WHERE picked),'Client expiry before two weeks does nothing');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM process_expired_snake_picks_atomic(500) WHERE draft_id=v_draft),'Scheduled worker before two weeks does nothing');
  PERFORM pg_temp.assert_true((SELECT count(*)=0 FROM snake_draft_picks WHERE draft_id=v_draft AND player_id IS NOT NULL),'Two-week board unchanged before its deadline');
  UPDATE snake_draft_picks SET timer_expires_at=clock_timestamp()-interval '1 second' WHERE draft_id=v_draft AND overall_pick=1;
  PERFORM pg_temp.assert_true(EXISTS(SELECT 1 FROM process_expired_snake_picks_atomic(500) WHERE draft_id=v_draft AND picked),'Two-week pick follows its timeout behavior after the deadline');
  v_seconds := (SELECT extract(epoch FROM timer_expires_at-clock_timestamp()) FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=2);
  PERFORM pg_temp.assert_true(v_seconds BETWEEN v_two_weeks-5 AND v_two_weeks,'Next manager gets a full new two-week clock');

  PERFORM pg_temp.seed(v_official,'Renamed Club');
  v_draft := (start_rookie_draft_atomic(v_official,1,false,NULL,'skip_pick')->>'id')::uuid;
  UPDATE snake_draft_picks SET timer_expires_at=clock_timestamp()-interval '1 second' WHERE draft_id=v_draft AND overall_pick=1;
  PERFORM process_expired_snake_picks_atomic(500);
  PERFORM pg_temp.assert_true((SELECT player_id IS NULL AND skipped_at IS NOT NULL FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=1),'Two-week skip behavior skips the expired pick');
  v_seconds := (SELECT extract(epoch FROM timer_expires_at-clock_timestamp()) FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=2);
  PERFORM pg_temp.assert_true(v_seconds BETWEEN v_two_weeks-5 AND v_two_weeks,'After a skip the next manager gets a full two-week clock');

  PERFORM pg_temp.seed(v_official,'Renamed Club');
  v_draft := (start_rookie_draft_atomic(v_official,1,false,60)->>'id')::uuid;
  UPDATE drafts SET opening_night_completion=true WHERE id=v_draft;
  INSERT INTO nba_games(nba_game_id,season_year,game_date,week_number,game_time,home_team,away_team,status)
    VALUES('0029100001',2091,current_date-1,1,now()-interval '1 day','BOS','NYK','Final');
  PERFORM private.draft_timer_complete_opening_night(500);
  DELETE FROM nba_games WHERE nba_game_id='0029100001';
  PERFORM pg_temp.assert_true((SELECT status='completed' FROM drafts WHERE id=v_draft),'An existing timed Official draft keeps the opening-night finish');
  PERFORM pg_temp.assert_true((SELECT column_default='true' FROM information_schema.columns WHERE table_schema='public' AND table_name='drafts' AND column_name='opening_night_completion'),'Existing drafts keep the opening-night finish by default');

  v_members := pg_temp.seed(v_official,'Renamed Club');
  PERFORM pg_temp.as_user((SELECT user_id FROM league_members WHERE id=v_members[2]));
  v_rejected := false;
  BEGIN
    PERFORM update_league_settings_atomic(v_official,'{"rookie_pick_timer_unlimited":true}');
  EXCEPTION WHEN insufficient_privilege THEN v_rejected := true;
  END;
  PERFORM pg_temp.assert_true(v_rejected AND private.league_rookie_pick_timer_seconds(v_official)=v_two_weeks,'A manager cannot change the pick timer');
  FOREACH v_seconds IN ARRAY ARRAY[59,1209601,90.5] LOOP
    v_rejected := false;
    BEGIN
      PERFORM pg_temp.save_timer(v_official,jsonb_build_object('rookie_pick_timer_seconds',v_seconds));
    EXCEPTION WHEN invalid_parameter_value THEN v_rejected := true;
    END;
    PERFORM pg_temp.assert_true(v_rejected,'Unsupported pick timer is rejected: '||v_seconds);
  END LOOP;
  PERFORM pg_temp.save_timer(v_official,'{"rookie_pick_timer_unlimited":true}');
  PERFORM pg_temp.assert_true((SELECT rookie_pick_timer_unlimited FROM leagues WHERE id=v_official) AND private.league_rookie_pick_timer_seconds(v_official) IS NULL,'Commissioner saves Unlimited');
  PERFORM pg_temp.assert_true((draft_timer_start_warning(v_official,2)->>'timerSeconds') IS NULL
    AND (draft_timer_start_warning(v_official,2)->>'code') IS NULL,'Unlimited start warning has no clock or cutoff warning');
  v_draft := (start_rookie_draft_atomic(v_official,2)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds IS NULL FROM drafts WHERE id=v_draft),'Saved Unlimited is used when the timer is omitted');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM snake_draft_picks WHERE draft_id=v_draft AND timer_expires_at IS NOT NULL),'Unlimited start arms no deadline');
  PERFORM pg_temp.assert_true(EXISTS(SELECT 1 FROM notification_outbox WHERE event_type='draft_on_clock' AND data->>'draftId'=v_draft::text
    AND NOT private.notif_is_stale(event_type,data)),'Unlimited turn still notifies the manager on the clock');

  v_pick := (SELECT id FROM snake_draft_picks WHERE draft_id=v_draft ORDER BY overall_pick LIMIT 1);
  UPDATE snake_draft_picks SET timer_expires_at=clock_timestamp()-interval '2 minutes' WHERE id=v_pick;
  v_before := (SELECT jsonb_agg(to_jsonb(p)-'timer_expires_at'-'updated_at' ORDER BY overall_pick) FROM snake_draft_picks p WHERE draft_id=v_draft);
  PERFORM pg_temp.assert_true(private.notif_is_stale('draft_timer_expiring',jsonb_build_object('draftId',v_draft,'pickId',v_pick)),'A stale expiring notice is dropped for Unlimited');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM process_expired_snake_pick_atomic(v_draft)),'Stale client expiry does nothing on Unlimited');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM process_expired_snake_picks_atomic(500) WHERE draft_id=v_draft),'Scheduled expiry worker skips Unlimited');
  INSERT INTO nba_games(nba_game_id,season_year,game_date,week_number,game_time,home_team,away_team,status)
    VALUES('0029100001',2091,current_date-1,1,now()-interval '1 day','BOS','NYK','Final');
  PERFORM pg_temp.assert_true(private.draft_timer_opening_night_cutoff(2091) < clock_timestamp(),'Opening night has passed for the test season');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM private.draft_timer_complete_opening_night(500) WHERE draft_id=v_draft),'Opening-night backstop skips Unlimited');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM process_expired_snake_picks_atomic(500) WHERE draft_id=v_draft),'Worker after opening night still skips Unlimited');
  v_after := (SELECT jsonb_agg(to_jsonb(p)-'timer_expires_at'-'updated_at' ORDER BY overall_pick) FROM snake_draft_picks p WHERE draft_id=v_draft);
  PERFORM pg_temp.assert_true(v_before=v_after,'Unlimited board did not change');
  PERFORM pg_temp.assert_true((SELECT status='in_progress' FROM drafts WHERE id=v_draft),'Unlimited draft is still waiting');
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM draft_audit_logs WHERE draft_id=v_draft AND action IN ('auto_pick','skip_pick','timer_expired_pause','timer_expired_commissioner_pick','opening_night_completion')),'No timeout history on Unlimited');
  DELETE FROM nba_games WHERE nba_game_id='0029100001';
  UPDATE snake_draft_picks SET timer_expires_at=NULL WHERE id=v_pick;

  PERFORM pg_temp.as_user((SELECT commissioner_id FROM leagues WHERE id=v_official));
  PERFORM pause_draft_atomic(v_draft);
  PERFORM resume_draft_atomic(v_draft);
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM snake_draft_picks WHERE draft_id=v_draft AND timer_expires_at IS NOT NULL),'Resume restores no one-minute clock');
  PERFORM pg_temp.assert_true((SELECT metadata->'remainingSeconds'='null'::jsonb FROM draft_audit_logs WHERE draft_id=v_draft AND action='resume' ORDER BY created_at DESC LIMIT 1),'Resume history records no remaining time');
  PERFORM make_snake_pick_atomic(v_draft,(SELECT member_id FROM snake_draft_picks WHERE draft_id=v_draft AND overall_pick=1),
    (SELECT id FROM players WHERE nba_id='pick-timer-1'));
  PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM snake_draft_picks WHERE draft_id=v_draft AND player_id IS NOT NULL),'Manual pick stores exactly one selection');
  PERFORM pg_temp.assert_true((SELECT overall_pick=2 AND timer_expires_at IS NULL FROM snake_draft_picks WHERE draft_id=v_draft AND player_id IS NULL ORDER BY overall_pick LIMIT 1),'Turn advances once with no clock');
  PERFORM reset_draft_atomic(v_draft);
  PERFORM pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM snake_draft_picks WHERE draft_id=v_draft AND timer_expires_at IS NOT NULL),'Reset restores no one-minute clock');

  PERFORM pg_temp.seed(v_official,'Renamed Club');
  PERFORM pg_temp.save_timer(v_official,'{"rookie_pick_timer_seconds":300}');
  PERFORM pg_temp.assert_true((SELECT NOT rookie_pick_timer_unlimited AND rookie_pick_timer_seconds=300 FROM leagues WHERE id=v_official),'Commissioner saves a shorter timer');
  v_draft := (start_rookie_draft_atomic(v_official,1)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=300 FROM drafts WHERE id=v_draft),'Saved shorter Official timer is used');
  PERFORM pg_temp.assert_true((SELECT extract(epoch FROM min(timer_expires_at)-clock_timestamp()) BETWEEN 298 AND 300 FROM snake_draft_picks WHERE draft_id=v_draft),'Saved shorter Official timer arms its deadline');
  UPDATE snake_draft_picks SET timer_expires_at=clock_timestamp()-interval '1 second' WHERE draft_id=v_draft AND overall_pick=1;
  PERFORM pg_temp.assert_true(EXISTS(SELECT 1 FROM process_expired_snake_picks_atomic(500) WHERE draft_id=v_draft AND picked),'Shorter Official draft still auto-picks after its deadline');
  PERFORM pg_temp.seed(v_official,'Renamed Club');
  v_draft := (start_rookie_draft_atomic(v_official,1,false,60)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=60 FROM drafts WHERE id=v_draft),'Explicit start timer is kept');

  v_members := pg_temp.seed(v_control,'OFFICIAL LEAGUE');
  PERFORM pg_temp.assert_true((draft_timer_start_warning(v_control,1)->>'timerSeconds')::int=60,'Other league warning keeps one minute');
  FOREACH v_after IN ARRAY ARRAY['{"rookie_pick_timer_unlimited":true}','{"rookie_pick_timer_seconds":300}']::jsonb[] LOOP
    v_rejected := false;
    BEGIN
      PERFORM pg_temp.save_timer(v_control,v_after);
    EXCEPTION WHEN invalid_parameter_value THEN v_rejected := SQLERRM LIKE '%only available in the Official League%';
    END;
    PERFORM pg_temp.assert_true(v_rejected,'A league named OFFICIAL LEAGUE cannot save '||v_after::text);
  END LOOP;
  BEGIN
    UPDATE leagues SET rookie_pick_timer_unlimited=true WHERE id=v_control;
    RAISE EXCEPTION 'Another league stored Unlimited';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  FOREACH v_seconds IN ARRAY ARRAY[604801,1209600] LOOP
    v_rejected := false;
    BEGIN
      PERFORM start_rookie_draft_atomic(v_control,1,false,v_seconds::int);
    EXCEPTION WHEN raise_exception THEN v_rejected := SQLERRM LIKE '%between 60 and 604800%';
    END;
    PERFORM pg_temp.assert_true(v_rejected,'Other league keeps the seven-day maximum: '||v_seconds);
  END LOOP;
  BEGIN
    INSERT INTO drafts(league_id,league_season_id,draft_type,is_mock,pick_timer_seconds)
      VALUES(v_control,(SELECT id FROM league_seasons WHERE league_id=v_control),'snake',false,NULL);
    RAISE EXCEPTION 'Another league stored an Unlimited draft';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  v_control_draft := (start_rookie_draft_atomic(v_control,1,false,300)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=300 AND opening_night_completion FROM drafts WHERE id=v_control_draft),'Other league keeps its per-start custom timer and opening-night finish');
  PERFORM pg_temp.assert_true((SELECT extract(epoch FROM timer_expires_at-clock_timestamp()) BETWEEN 295 AND 300
    FROM snake_draft_picks WHERE draft_id=v_control_draft AND overall_pick=1),'Other league arms its custom deadline');
  INSERT INTO nba_games(nba_game_id,season_year,game_date,week_number,game_time,home_team,away_team,status)
    VALUES('0029100001',2091,current_date-1,1,now()-interval '1 day','BOS','NYK','Final');
  PERFORM private.draft_timer_complete_opening_night(500);
  DELETE FROM nba_games WHERE nba_game_id='0029100001';
  PERFORM pg_temp.assert_true((SELECT status='completed' FROM drafts WHERE id=v_control_draft),'Other league still finishes at opening night');
  PERFORM pg_temp.seed(v_control,'OFFICIAL LEAGUE');
  v_control_draft := (start_rookie_draft_atomic(v_control,1)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=60 FROM drafts WHERE id=v_control_draft),'A league named OFFICIAL LEAGUE keeps the one-minute default');
  PERFORM pg_temp.assert_true(EXISTS(SELECT 1 FROM snake_draft_picks WHERE draft_id=v_control_draft AND timer_expires_at IS NOT NULL),'Other league arms its one-minute deadline');
  v_draft := (start_rookie_draft_atomic(v_control,1,true)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=60 FROM drafts WHERE id=v_draft),'Mock rookie draft keeps one minute');
  PERFORM pg_temp.as_user((SELECT commissioner_id FROM leagues WHERE id=v_official));
  v_draft := (start_rookie_draft_atomic(v_official,1,true)->>'id')::uuid;
  PERFORM pg_temp.assert_true((SELECT pick_timer_seconds=60 FROM drafts WHERE id=v_draft),'Official League mock keeps one minute');
  v_rejected := false;
  BEGIN
    PERFORM start_rookie_draft_atomic(v_control,1,true,v_two_weeks);
  EXCEPTION WHEN raise_exception THEN v_rejected := true;
  END;
  PERFORM pg_temp.assert_true(v_rejected,'Mock rookie drafts keep the seven-day maximum');
  v_rejected := false;
  BEGIN
    PERFORM start_rookie_draft_atomic(v_official,1,true,v_two_weeks);
  EXCEPTION WHEN raise_exception THEN v_rejected := true;
  END;
  PERFORM pg_temp.assert_true(v_rejected,'Official League mocks keep the seven-day maximum');
  PERFORM pg_temp.assert_true((SELECT opening_night_completion FROM drafts WHERE id=v_draft),'Official League mocks are unchanged');

  BEGIN
    INSERT INTO drafts(league_id,league_season_id,draft_type,is_mock,pick_timer_seconds)
      VALUES(v_control,(SELECT id FROM league_seasons WHERE league_id=v_control),'snake',true,NULL);
    RAISE EXCEPTION 'Mock drafts accept Unlimited';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drafts(league_id,league_season_id,draft_type,is_mock,pick_timer_seconds)
      VALUES(v_control,(SELECT id FROM league_seasons WHERE league_id=v_control),'auction',false,NULL);
    RAISE EXCEPTION 'Auctions accept Unlimited';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drafts(league_id,league_season_id,draft_type,is_mock,pick_timer_seconds)
      VALUES(v_control,(SELECT id FROM league_seasons WHERE league_id=v_control),'auction',false,3601);
    RAISE EXCEPTION 'Auctions accept longer timers';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM pg_temp.assert_true((SELECT column_default='60' FROM information_schema.columns WHERE table_schema='public' AND table_name='drafts' AND column_name='pick_timer_seconds'),'Direct inserts still default to one minute');
END;
$$;
SELECT 'rookie pick timer setting: all checks passed';
ROLLBACK;
