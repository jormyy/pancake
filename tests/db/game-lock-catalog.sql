BEGIN;
DO $$
DECLARE writers text[]; guarded boolean;
BEGIN
  SELECT array_agg(format('%I.%I', namespace.nspname, procedure.proname) ORDER BY procedure.proname) INTO writers
  FROM pg_proc procedure JOIN pg_namespace namespace ON namespace.oid = procedure.pronamespace
  WHERE procedure.prosecdef AND namespace.nspname IN ('public', 'private')
    AND procedure.prosrc ~* 'UPDATE\s+(public\.)?roster_players(\s+(AS\s+)?\w+)?\s+SET[^;]*is_on_(ir|taxi)\s*=';
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger trigger JOIN pg_proc procedure ON procedure.oid = trigger.tgfoid
    WHERE trigger.tgrelid = 'public.roster_players'::regclass AND NOT trigger.tgisinternal
      AND trigger.tgtype & 2 = 2 AND trigger.tgtype & 16 = 16
      AND procedure.prosrc LIKE '%roster_status_game_started%'
  ) INTO guarded;
  IF NOT guarded THEN
    RAISE EXCEPTION '% SECURITY DEFINER functions write roster_players IR/taxi columns with no game-lock trigger (%). Add a BEFORE UPDATE trigger on roster_players that calls private.roster_status_game_started; the DB owns game locks.',
      coalesce(cardinality(writers), 0), coalesce(array_to_string(writers, ', '), 'none found');
  END IF;
  RAISE NOTICE 'game-lock trigger guards % IR/taxi writers', coalesce(cardinality(writers), 0);
END;
$$;

INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
VALUES ('00000000-0000-0000-0000-00005a091001','authenticated','authenticated','s09@example.test','x',now(),'{}','{}',now(),now()),
       ('00000000-0000-0000-0000-00005a091002','authenticated','authenticated','s09b@example.test','x',now(),'{}','{}',now(),now());
INSERT INTO profiles(id,username) VALUES ('00000000-0000-0000-0000-00005a091001','s09_owner'),('00000000-0000-0000-0000-00005a091002','s09_rival')
ON CONFLICT(id) DO NOTHING;
INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,ir_slots,taxi_slots,allow_inactive_trades) VALUES
('00000000-0000-0000-0000-00005a091101','S09 Locks','s09-locks','00000000-0000-0000-0000-00005a091001','active',10,3,2,true),
('00000000-0000-0000-0000-00005a091102','S09 Rival League','s09-rival-locks','00000000-0000-0000-0000-00005a091002','active',10,3,2,true);
INSERT INTO league_members(id,league_id,user_id,role,team_name) VALUES
('00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091001','commissioner','S09 Owner'),
('00000000-0000-0000-0000-00005a091202','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091002','manager','S09 Rival'),
('00000000-0000-0000-0000-00005a091203','00000000-0000-0000-0000-00005a091102','00000000-0000-0000-0000-00005a091002','commissioner','S09 Other League');
INSERT INTO league_seasons(id,league_id,season_year,is_current) VALUES
('00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091101',2105,true),
('00000000-0000-0000-0000-00005a091302','00000000-0000-0000-0000-00005a091102',2105,true);
INSERT INTO season_weeks(season_year,week_number,week_start,week_end)
VALUES (2105,1,(now() AT TIME ZONE 'America/New_York')::date - 1,(now() AT TIME ZONE 'America/New_York')::date + 5)
ON CONFLICT (season_year,week_number) DO NOTHING;
INSERT INTO matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
VALUES ('00000000-0000-0000-0000-00005a091351','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301',1,'00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091202',0,0);
INSERT INTO players(id,first_name,last_name,nba_team,position,eligible_positions,injury_status,years_exp) VALUES
('00000000-0000-0000-0000-00005a091401','Tipped','Starter','QLK','PG',ARRAY['PG'],'Out',3),
('00000000-0000-0000-0000-00005a091402','Traded','Today','QOT','SG',ARRAY['SG'],'Out',3),
('00000000-0000-0000-0000-00005a091403','Traded','Away','QLK','SF',ARRAY['SF'],'Out',3),
('00000000-0000-0000-0000-00005a091404','Postponed','Starter','QPD','PF',ARRAY['PF'],'Out',3),
('00000000-0000-0000-0000-00005a091405','Suspended','Played','QSM','C',ARRAY['C'],'Out',3);
INSERT INTO nba_games(id,week_number,season_year,game_date,home_team,away_team,status,game_status_text,game_time,started_at,home_score,away_score,live_scoreboard_elapsed_seconds)
SELECT id::uuid,1,2105,(now() AT TIME ZONE 'America/New_York')::date,home,away,status,status_text,now()+tip,
  CASE WHEN started IS NOT NULL THEN now()+started END,
  home_score,away_score,scoreboard_elapsed
FROM (VALUES
  ('00000000-0000-0000-0000-00005a091501','QLK','QY1','InProgress',NULL,interval '-1 hour',NULL::interval,0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091502','QOT','QY2','InProgress',NULL,interval '-1 hour',NULL::interval,0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091503','QNT','QY3','Scheduled',NULL,interval '3 hours',NULL::interval,0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091504','QPD','QY4','Scheduled','PPD - postponed',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091505','QCN','QY5','Scheduled','Cancelled: absent from complete schedule',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091506','QSP','QY6','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric),
  ('00000000-0000-0000-0000-00005a091507','QSM','QY7','InProgress','Suspended',interval '-1 hour',interval '-1 hour',28,24,900::numeric)
) AS fixture(id,home,away,status,status_text,tip,started,home_score,away_score,scoreboard_elapsed);
INSERT INTO player_game_stats(player_id,game_id,season_year,week_number,points)
VALUES ('00000000-0000-0000-0000-00005a091402','00000000-0000-0000-0000-00005a091503',2105,1,0);
INSERT INTO roster_players(id,league_id,league_season_id,member_id,player_id,is_on_ir,acquired_via) VALUES
('00000000-0000-0000-0000-00005a091601','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091401',false,'draft'),
('00000000-0000-0000-0000-00005a091602','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091402',false,'draft'),
('00000000-0000-0000-0000-00005a091603','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091403',false,'draft'),
('00000000-0000-0000-0000-00005a091604','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091404',false,'draft'),
('00000000-0000-0000-0000-00005a091605','00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091301','00000000-0000-0000-0000-00005a091201','00000000-0000-0000-0000-00005a091405',false,'draft');

DO $$
DECLARE rejected boolean := false; suspended_rejected boolean := false;
BEGIN
  BEGIN
    UPDATE roster_players SET is_on_ir = true WHERE id = '00000000-0000-0000-0000-00005a091601';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%game has already started%' THEN RAISE; END IF;
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'A direct roster_players IR write skipped the game lock. The game-lock trigger on roster_players must reject it.';
  END IF;
  BEGIN
    UPDATE roster_players SET is_on_ir = true WHERE id = '00000000-0000-0000-0000-00005a091605';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%game has already started%' THEN RAISE; END IF;
    suspended_rejected := true;
  END;
  IF NOT suspended_rejected THEN
    RAISE EXCEPTION 'A game suspended after play began must still reject same-team IR/taxi updates.';
  END IF;
  UPDATE roster_players SET is_on_ir = true WHERE id = '00000000-0000-0000-0000-00005a091602';
  UPDATE roster_players SET is_on_ir = true WHERE id = '00000000-0000-0000-0000-00005a091604';
  UPDATE roster_players SET member_id = '00000000-0000-0000-0000-00005a091202', is_on_ir = true
  WHERE id = '00000000-0000-0000-0000-00005a091603';
END;
$$;

DO $$
DECLARE c record; failures text[] := '{}';
BEGIN
  INSERT INTO players(id,first_name,last_name,nba_team,position,eligible_positions,years_exp)
  SELECT fixture.player_id, 'Slate', fixture.team, fixture.team, 'PG', ARRAY['PG'], 3
  FROM (VALUES
    ('00000000-0000-0000-0000-00005a091701'::uuid,'QW1'),('00000000-0000-0000-0000-00005a091702'::uuid,'QW2'),
    ('00000000-0000-0000-0000-00005a091703'::uuid,'QW3'),('00000000-0000-0000-0000-00005a091704'::uuid,'QW4'),
    ('00000000-0000-0000-0000-00005a091705'::uuid,'QW5'),('00000000-0000-0000-0000-00005a091706'::uuid,'QW6'),
    ('00000000-0000-0000-0000-00005a091707'::uuid,'QW7'),('00000000-0000-0000-0000-00005a091708'::uuid,'QW8'),
    ('00000000-0000-0000-0000-00005a091709'::uuid,'QW9'),('00000000-0000-0000-0000-00005a091710'::uuid,'QWA'),
    ('00000000-0000-0000-0000-00005a091711'::uuid,'QWB'),('00000000-0000-0000-0000-00005a091712'::uuid,'QWC'),
    ('00000000-0000-0000-0000-00005a091713'::uuid,'QWD'),('00000000-0000-0000-0000-00005a091714'::uuid,'QWE')
  ) AS fixture(player_id, team);
  -- Each case reads the lock at its own clock: last night's games stay locked only until
  -- midnight Pacific, so a clock taken from now() would flip these cases by the hour they run.
  CREATE TEMP TABLE slate_case(label text, player_id uuid, team text, game_date date, status text, game_status_text text, game_time timestamptz, started_at timestamptz, home_score int, away_score int, clock timestamptz, locked boolean) ON COMMIT DROP;
  INSERT INTO slate_case VALUES
    ('yesterday''s late game still in progress','00000000-0000-0000-0000-00005a091701','QW1','2105-01-14','InProgress',NULL,NULL,NULL,0,0,'2105-01-15 05:00-05',true),
    ('yesterday''s late game final 2.5 hours after tip-off','00000000-0000-0000-0000-00005a091702','QW2','2105-01-14','Final',NULL,'2105-01-14 22:30-05',NULL,0,0,'2105-01-15 01:00-05',true),
    ('yesterday''s game final 12.5 hours after tip-off','00000000-0000-0000-0000-00005a091703','QW3','2105-01-14','Final',NULL,'2105-01-14 22:30-05',NULL,0,0,'2105-01-15 11:00-05',false),
    ('today''s game final','00000000-0000-0000-0000-00005a091704','QW4','2105-01-15','Final',NULL,NULL,NULL,0,0,'2105-01-15 23:00-05',true),
    ('today''s game tips off later','00000000-0000-0000-0000-00005a091705','QW5','2105-01-15','Scheduled',NULL,'2105-01-15 19:00-05',NULL,0,0,'2105-01-15 14:00-05',false),
    ('yesterday''s late game past tip-off with no status poll','00000000-0000-0000-0000-00005a091706','QW6','2105-01-14','Scheduled',NULL,'2105-01-14 22:30-05',NULL,0,0,'2105-01-15 01:00-05',true),
    ('yesterday''s unplayed suspended game still marked in progress','00000000-0000-0000-0000-00005a091707','QW7','2105-01-14','InProgress','Suspended','2105-01-14 22:30-05','2105-01-14 22:30-05',0,0,'2105-01-15 11:00-05',false),
    ('yesterday''s postponed game before midnight Pacific','00000000-0000-0000-0000-00005a091708','QW8','2105-01-14','Scheduled','PPD - postponed','2105-01-14 22:30-05','2105-01-14 22:30-05',0,0,'2105-01-15 01:00-05',false),
    ('today''s postponed game past tip-off','00000000-0000-0000-0000-00005a091709','QW9','2105-01-15','Scheduled','PPD - postponed','2105-01-15 14:00-05','2105-01-15 14:00-05',0,0,'2105-01-15 16:00-05',false),
    ('today''s cancelled game past tip-off','00000000-0000-0000-0000-00005a091710','QWA','2105-01-15','Scheduled','Cancelled: absent from complete schedule','2105-01-15 14:00-05','2105-01-15 14:00-05',0,0,'2105-01-15 16:00-05',false),
    ('today''s unplayed suspended game past tip-off','00000000-0000-0000-0000-00005a091711','QWB','2105-01-15','InProgress','Suspended','2105-01-15 14:00-05','2105-01-15 14:00-05',0,0,'2105-01-15 16:00-05',false),
    ('today''s suspended game after play began','00000000-0000-0000-0000-00005a091712','QWC','2105-01-15','InProgress','Suspended','2105-01-15 14:00-05','2105-01-15 14:00-05',28,24,'2105-01-15 16:00-05',true),
    ('yesterday''s suspended game after play began before midnight Pacific','00000000-0000-0000-0000-00005a091713','QWD','2105-01-14','InProgress','Suspended','2105-01-14 22:30-05','2105-01-14 22:30-05',28,24,'2105-01-15 01:00-05',true),
    ('yesterday''s suspended game after play began after midnight Pacific','00000000-0000-0000-0000-00005a091714','QWE','2105-01-14','InProgress','Suspended','2105-01-14 22:30-05','2105-01-14 22:30-05',28,24,'2105-01-15 11:00-05',false);
  INSERT INTO nba_games(id,week_number,season_year,game_date,home_team,away_team,status,game_status_text,game_time,started_at,home_score,away_score)
  SELECT gen_random_uuid(),1,2105,game_date,team,'QZ'||right(team,1),status,game_status_text,game_time,started_at,home_score,away_score FROM slate_case;
  FOR c IN SELECT * FROM slate_case ORDER BY label LOOP
    IF private.roster_status_game_started(c.player_id, c.clock) IS DISTINCT FROM c.locked THEN
      failures := failures || format('%s: expected locked=%s', c.label, c.locked);
    END IF;
  END LOOP;
  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Roster slate lock is wrong: %', array_to_string(failures, '; ');
  END IF;
END;
$$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00005a091001',true);
SELECT set_config('request.jwt.claims',json_build_object('sub','00000000-0000-0000-0000-00005a091001','role','authenticated')::text,true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  locked_flags jsonb;
  today_et date := (now() AT TIME ZONE 'America/New_York')::date;
  v_view record;
  v_started jsonb;
  v_unavailable text[] := ARRAY['QPD','QY4','QCN','QY5','QSP','QY6'];
  v_team text;
  v_auth_case record;
  v_denied boolean;
BEGIN
  SELECT jsonb_object_agg(r.id, public.locked_until_slate_end(r)) INTO locked_flags
  FROM roster_players r WHERE r.member_id = '00000000-0000-0000-0000-00005a091201';
  IF locked_flags IS DISTINCT FROM jsonb_build_object(
    '00000000-0000-0000-0000-00005a091601', true,
    '00000000-0000-0000-0000-00005a091602', false,
    '00000000-0000-0000-0000-00005a091604', false,
    '00000000-0000-0000-0000-00005a091605', true) THEN
    RAISE EXCEPTION 'locked_until_slate_end must follow the server game lock for the owner''s visible rows: %', locked_flags;
  END IF;

  FOR v_view IN
    SELECT 'view_game_day' AS name, public.view_game_day('00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091201',jsonb_build_object('date',today_et))->'startedTeams' AS teams
    UNION ALL SELECT 'view_lineup', public.view_lineup('00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091201',jsonb_build_object('date',today_et))->'startedTeams'
    UNION ALL SELECT 'view_home', public.view_home('00000000-0000-0000-0000-00005a091101','00000000-0000-0000-0000-00005a091201',jsonb_build_object('date',today_et,'matchupId','00000000-0000-0000-0000-00005a091351'))->'startedTeams'
  LOOP
    v_started := v_view.teams;
    IF NOT (v_started @> '["QLK","QY1","QSM","QY7"]'::jsonb) THEN
      RAISE EXCEPTION '% must include playable started and suspended-after-play teams in startedTeams: %', v_view.name, v_started;
    END IF;
    FOREACH v_team IN ARRAY v_unavailable LOOP
      IF v_started @> to_jsonb(ARRAY[v_team]) THEN
        RAISE EXCEPTION '% must omit unplayed unavailable team % from startedTeams: %', v_view.name, v_team, v_started;
      END IF;
    END LOOP;
  END LOOP;

  FOR v_auth_case IN
    SELECT * FROM (VALUES
      ('cross-member in same league','00000000-0000-0000-0000-00005a091101'::uuid,'00000000-0000-0000-0000-00005a091202'::uuid),
      ('cross-league with rival member','00000000-0000-0000-0000-00005a091102'::uuid,'00000000-0000-0000-0000-00005a091203'::uuid),
      ('cross-league with own member','00000000-0000-0000-0000-00005a091102'::uuid,'00000000-0000-0000-0000-00005a091201'::uuid)
    ) AS cases(label, league_id, member_id)
  LOOP
    v_denied := false;
    BEGIN
      PERFORM public.view_game_day(v_auth_case.league_id, v_auth_case.member_id, jsonb_build_object('date', today_et));
    EXCEPTION WHEN SQLSTATE '42501' THEN
      v_denied := true;
    END;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'SECURITY DEFINER public.view_game_day must reject % with 42501', v_auth_case.label;
    END IF;
  END LOOP;
END;
$$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.locked_until_slate_end(public.roster_players)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not read roster game locks';
  END IF;
  IF has_function_privilege('anon', 'public.view_game_day(uuid,uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must not call public.view_game_day';
  END IF;
END;
$$;
RESET ROLE;
ROLLBACK;
