CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
-- The cron job's own guard keeps its dispatcher away from these leagues until this session ends.
SELECT pg_advisory_lock(hashtext('work-dispatcher'));
CREATE FUNCTION pg_temp.connect(p_session text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE pid integer;
BEGIN
  PERFORM extensions.dblink_connect(p_session,format('host=%s port=%s dbname=%s user=postgres password=postgres',
    host(inet_server_addr()),current_setting('port'),current_database()));
  SELECT backend INTO pid FROM extensions.dblink(p_session,'SELECT pg_backend_pid()') AS t(backend integer);
  RETURN pid;
END;
$$;
-- The default limits are those of the cron job. Its transaction sees only this test's work and is always rolled back.
CREATE FUNCTION pg_temp.start_dispatcher(p_publication uuid,p_lock_timeout text DEFAULT '250ms') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM extensions.dblink_exec('dispatcher',format($sql$
    BEGIN;
    SET LOCAL statement_timeout='5s';
    SET LOCAL lock_timeout=%2$L;
    SET LOCAL app.supabase_url='http://127.0.0.1:1';
    SET LOCAL app.edge_internal_token='lock-order-fixture';
    DELETE FROM private.work_items;
    DELETE FROM cron.job_run_details;
    UPDATE private.worker_controls SET paused=false,scheduler_level='normal' WHERE id;
    UPDATE private.work_kinds SET cadence=NULL,due_offset=NULL,cadence_zone=NULL WHERE cadence IS NOT NULL;
    DO $do$ BEGIN PERFORM private.work_enqueue('trade-publication',%1$L,now(),jsonb_build_object('publicationId',%1$L)); END $do$;
  $sql$,p_publication,p_lock_timeout));
END;
$$;
CREATE FUNCTION pg_temp.ask(p_session text,p_query text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE answer text;
BEGIN
  SELECT value INTO answer FROM extensions.dblink(p_session,p_query) AS t(value text);
  RETURN answer;
END;
$$;
-- With a session name, the wait also ends when that session's query does.
CREATE FUNCTION pg_temp.wait_until_blocked(p_waiter integer,p_holder integer,p_session text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz:=clock_timestamp()+interval '4 seconds';
BEGIN
  WHILE NOT p_holder=ANY(pg_blocking_pids(p_waiter)) LOOP
    EXIT WHEN p_session IS NOT NULL AND extensions.dblink_is_busy(p_session)=0;
    IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'FAIL: the second session never waited for the first'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
END;
$$;
