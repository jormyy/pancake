-- Intent: one Profile save could store the team name and lose the display name while other league updates ran.
-- Both names store together or neither does, and a repeated request applies once.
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
\ir idempotency-cleanup.sql
