-- Intent: one Profile save could store the team name and lose the display name while other league updates ran.
-- Both names store together or neither does, a repeated request applies once, and two people who
-- share leagues can save at the same moment.
\ir idempotency-support.sql
CREATE TRIGGER idempotency_audit AFTER UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION idempotency_test.audit();
CREATE FUNCTION pg_temp.saved_names(p_member uuid) RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY[p.display_name, m.team_name] FROM public.league_members m JOIN public.profiles p ON p.id=m.user_id WHERE m.id=p_member;
$$;
DO $$
DECLARE
  f record;
  request uuid := gen_random_uuid();
  save text;
  before_names text[];
  refused text;
  connection text := 'host=' || host(inet_server_addr()) || ' port=' || current_setting('port') || ' dbname=' || current_database() || ' user=postgres password=postgres';
BEGIN
  SELECT * INTO f FROM idempotency_fixture;

  PERFORM pg_temp.retry('profile names', f.user_ids[1],
    format('public.save_profile_names_atomic(%L,%L,%L)', 'June Maple', f.member_ids[1], 'Oak Grove'), 'public.save_profile_names_atomic');
  PERFORM pg_temp.check_rules(pg_temp.saved_names(f.member_ids[1]) = ARRAY['June Maple','Oak Grove'], 'one request stores both names');

  PERFORM pg_temp.retry('display name alone', f.user_ids[1],
    format('public.save_profile_names_atomic(%L)', 'June Birch'), 'public.save_profile_names_atomic');
  PERFORM pg_temp.check_rules(pg_temp.saved_names(f.member_ids[1]) = ARRAY['June Birch','Oak Grove'], 'a display name alone keeps the team name');

  before_names := pg_temp.saved_names(f.member_ids[2]);
  save := format('SELECT idempotency_test.apply(%L,%L,%L)', request, f.user_ids[2],
    format('public.save_profile_names_atomic(%L,%L,%L)', 'Robin Vale', f.member_ids[2], 'Stone Pines'));
  PERFORM extensions.dblink_connect('league_update', connection);
  PERFORM extensions.dblink_exec('league_update', 'BEGIN');
  PERFORM * FROM extensions.dblink('league_update', format('SELECT 1 FROM public.league_versions WHERE league_id=%L FOR UPDATE', f.league_id)) AS t(locked integer);
  PERFORM extensions.dblink_connect('names', connection);
  PERFORM extensions.dblink_exec('names', $sql$SET lock_timeout='500ms'$sql$);
  BEGIN
    PERFORM * FROM extensions.dblink('names', save) AS t(result jsonb);
  EXCEPTION WHEN OTHERS THEN refused := SQLSTATE;
  END;
  PERFORM pg_temp.check_rules(refused = '55P03', 'a running league update refuses the save');
  PERFORM pg_temp.check_rules(pg_temp.saved_names(f.member_ids[2]) = before_names, 'a refused save stores neither name');
  PERFORM extensions.dblink_exec('league_update', 'ROLLBACK');
  PERFORM * FROM extensions.dblink('names', save) AS t(result jsonb);
  PERFORM * FROM extensions.dblink('names', save) AS t(result jsonb);
  PERFORM extensions.dblink_disconnect('names');
  PERFORM extensions.dblink_disconnect('league_update');
  PERFORM pg_temp.check_rules(pg_temp.saved_names(f.member_ids[2]) = ARRAY['Robin Vale','Stone Pines'], 'the repeated request stores both names');
  PERFORM pg_temp.check_rules((SELECT array_agg(relation ORDER BY relation) = ARRAY['league_members','profiles']
    FROM idempotency_test.applications WHERE request_id=request), 'the repeated request applies once');
END;
$$;
DO $$
DECLARE f record; before_names text[];
BEGIN
  SELECT * INTO f FROM idempotency_fixture;
  before_names := pg_temp.saved_names(f.member_ids[3]);
  PERFORM pg_temp.reject_rules(format('SELECT idempotency_test.apply(gen_random_uuid(),%L,%L)', f.user_ids[3],
    format('public.save_profile_names_atomic(%L,%L,%L)', 'Intruder', f.member_ids[4], 'Taken')), 'Team membership required.', 'another member''s team is refused');
  PERFORM pg_temp.reject_rules(format('SELECT idempotency_test.apply(gen_random_uuid(),%L,%L)', f.user_ids[3],
    format('public.save_profile_names_atomic(%L,%L,%L)', 'Half saved', f.member_ids[3], '   ')), '%league_members_team_name_valid%', 'a blank team name is refused');
  PERFORM pg_temp.reject_rules(format('SELECT idempotency_test.apply(gen_random_uuid(),%L,%L)', f.user_ids[3],
    format('public.save_profile_names_atomic(%L,%L,%L)', '   ', f.member_ids[3], 'Half saved')), 'Display name cannot be empty.', 'a blank display name is refused');
  PERFORM pg_temp.check_rules(pg_temp.saved_names(f.member_ids[3]) = before_names, 'refused values store neither name');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('anon','public.save_profile_names_atomic(text,uuid,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.save_profile_names_atomic(text,uuid,text)','EXECUTE'), 'only signed-in accounts can save names');
END;
$$;
CREATE TEMP TABLE shared_league AS SELECT gen_random_uuid() AS league_id, ARRAY[gen_random_uuid(),gen_random_uuid()] AS member_ids;
INSERT INTO public.leagues(id, name, slug, commissioner_id, status) SELECT s.league_id, 'Second league', s.league_id::text, f.user_ids[1], 'active' FROM shared_league s, idempotency_fixture f;
INSERT INTO public.league_seasons(league_id, season_year, is_current) SELECT league_id, 2901, true FROM shared_league;
INSERT INTO public.league_members(id, league_id, user_id, role, team_name)
SELECT s.member_ids[n], s.league_id, f.user_ids[n], (ARRAY['commissioner','manager'])[n]::public.league_member_role, 'Second team ' || n
FROM shared_league s, idempotency_fixture f, generate_series(1, 2) n;
DO $$
DECLARE
  first_user uuid; second_user uuid; later_member uuid; earlier_member uuid;
  first_pid integer; second_pid integer;
  outcomes text[] := ARRAY[]::text[];
  outcome text;
  session text;
  deadline timestamptz := clock_timestamp() + interval '10 seconds';
  connection text := 'host=' || host(inet_server_addr()) || ' port=' || current_setting('port') || ' dbname=' || current_database() || ' user=postgres password=postgres';
BEGIN
  -- Publishing goes through leagues in id order, so the first save starts in the later league and the second in the earlier one.
  SELECT f.user_ids[1], f.user_ids[2],
    CASE WHEN s.league_id > f.league_id THEN s.member_ids[1] ELSE f.member_ids[1] END,
    CASE WHEN s.league_id > f.league_id THEN f.member_ids[2] ELSE s.member_ids[2] END
  INTO first_user, second_user, later_member, earlier_member FROM idempotency_fixture f, shared_league s;
  FOREACH session IN ARRAY ARRAY['first','second'] LOOP
    PERFORM extensions.dblink_connect(session, connection);
    PERFORM extensions.dblink_exec(session, 'BEGIN');
  END LOOP;
  SELECT pid INTO first_pid FROM extensions.dblink('first', 'SELECT pg_backend_pid()') AS t(pid integer);
  SELECT pid INTO second_pid FROM extensions.dblink('second', 'SELECT pg_backend_pid()') AS t(pid integer);
  PERFORM * FROM extensions.dblink('first', format('SELECT idempotency_test.apply(gen_random_uuid(),%L,%L)', first_user,
    format('public.save_profile_names_atomic(%L,%L,%L)', 'June Willow', later_member, 'Later Pines'))) AS t(result jsonb);
  PERFORM extensions.dblink_send_query('second', format('SELECT idempotency_test.apply(gen_random_uuid(),%L,%L)', second_user,
    format('public.save_profile_names_atomic(%L,%L,%L)', 'Robin Cedar', earlier_member, 'Earlier Pines')));
  WHILE extensions.dblink_is_busy('second') = 1 AND NOT first_pid = ANY(pg_blocking_pids(second_pid)) LOOP
    IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'The second save neither finished nor waited for the first.'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_send_query('first', 'COMMIT');
  PERFORM * FROM extensions.dblink_get_result('second') AS t(result jsonb);
  -- dblink accepts the next command only after an empty result has been read.
  PERFORM * FROM extensions.dblink_get_result('second') AS t(result jsonb);
  PERFORM extensions.dblink_send_query('second', 'COMMIT');
  FOREACH session IN ARRAY ARRAY['first','second'] LOOP
    BEGIN
      SELECT status INTO outcome FROM extensions.dblink_get_result(session) AS t(status text);
    EXCEPTION WHEN OTHERS THEN outcome := SQLSTATE;
    END;
    outcomes := outcomes || outcome;
    PERFORM extensions.dblink_disconnect(session);
  END LOOP;
  PERFORM pg_temp.check_rules(outcomes = ARRAY['COMMIT','COMMIT'], 'saves in two shared leagues do not deadlock: ' || array_to_string(outcomes, ', '));
  PERFORM pg_temp.check_rules(pg_temp.saved_names(later_member) = ARRAY['June Willow','Later Pines']
    AND pg_temp.saved_names(earlier_member) = ARRAY['Robin Cedar','Earlier Pines'], 'both people keep both names');
END;
$$;
\ir idempotency-cleanup.sql
