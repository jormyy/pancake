-- A chunk's own insert is visible to its delivery check at any clock, so only chunks that commit separately
-- show a scan whose stored time is older than the alert it created.
\set ON_ERROR_STOP on
\ir dispatcher-support.sql
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE scan_fixture AS SELECT f.*, gen_random_uuid() AS draft_id, gen_random_uuid() AS pick_id, clock_timestamp() AS began, NULL::text AS failure,
  (SELECT to_jsonb(state) FROM private.notification_scan_state state WHERE id) AS saved FROM pg_temp.rules_fixture(2, 2046) f;
INSERT INTO public.notification_preferences(user_id, event_settings)
  SELECT unnest(user_ids), '{"draft_timer_expiring":true}' FROM scan_fixture;

-- Only for a transaction that is rolled back, so the counted invocation is never sent; its address is a closed local port.
CREATE FUNCTION pg_temp.quiet_queue() RETURNS text LANGUAGE sql AS $$
  SELECT format($sql$
    SET LOCAL app.supabase_url='http://127.0.0.1:1';
    SET LOCAL app.edge_internal_token='scan-dispatch-fixture';
    UPDATE private.worker_controls SET paused=false WHERE id;
    UPDATE public.trades SET expires_at=now()+interval '1 day',veto_window_expires_at=now()+interval '1 day';
    UPDATE public.leagues SET deleted_at=now() WHERE id<>%L AND deleted_at IS NULL;
    DELETE FROM private.work_items;
    DELETE FROM public.notification_outbox WHERE event_type<>'draft_timer_expiring' OR member_id<>ALL(%L::uuid[]);
  $sql$, league_id, member_ids) FROM scan_fixture;
$$;
CREATE FUNCTION pg_temp.dispatched() RETURNS text LANGUAGE sql AS $$
  SELECT $sql$SELECT CASE WHEN count(*)=0 THEN 'no delivery' ELSE count(*) FILTER (WHERE item.status='running' AND item.lease_until>clock_timestamp()
      AND EXISTS(SELECT 1 FROM public.edge_invocations sent WHERE sent.work_item_id=item.id AND sent.function_name='process-trades'))||' started' END
    FROM private.work_items item WHERE item.kind='process-trades'$sql$;
$$;
COMMIT;

-- An explicit scan time decides when a postponed message is due, in either direction from the real clock.
BEGIN;
DO $$
DECLARE f scan_fixture; scenario record; stored text; result jsonb; seen text;
BEGIN
  SELECT * INTO f FROM scan_fixture;
  EXECUTE pg_temp.quiet_queue();
  PERFORM private.notif_enqueue('trade_deadline_approaching', 'postponed', f.league_id, f.member_ids[1]);
  FOR scenario IN SELECT * FROM (VALUES
    ('a simulated future scan sends what is due by then', timestamptz '2030-01-01 00:00+00', timestamptz '2029-12-31 23:59+00', '1 started'),
    ('a simulated future scan waits for what is due later', timestamptz '2030-01-01 00:00+00', timestamptz '2030-01-01 00:01+00', 'no delivery'),
    ('a simulated past scan waits for what is due since', now()-interval '1 hour', now()-interval '30 minutes', 'no delivery')
  ) AS t(label, scan_at, due_at, expected) LOOP
    DELETE FROM private.work_items;
    UPDATE public.notification_outbox SET created_at=now()-interval '2 hours', available_at=scenario.due_at WHERE member_id=f.member_ids[1];
    UPDATE private.notification_scan_state SET available_at=scenario.scan_at, scan_at=NULL, after_member_id=NULL WHERE id;
    PERFORM public.notif_scan_due_atomic(scenario.scan_at);
    SELECT payload->>'at' INTO stored FROM private.work_items WHERE kind='notification-scan';
    PERFORM pg_temp.check_rules(stored::timestamptz=scenario.scan_at, 'the queued scan keeps its explicit time: '||scenario.label);
    DELETE FROM private.work_items;
    FOR step IN 1..10 LOOP
      result := public.run_scheduler_chunk('notifications', false, stored::timestamptz);
      EXIT WHEN NOT (result->>'remaining')::boolean;
    END LOOP;
    EXECUTE pg_temp.dispatched() INTO seen;
    PERFORM pg_temp.check_rules(result='{"processed":0,"remaining":false}' AND seen=scenario.expected, scenario.label||'; got '||seen);
    PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='process-trades' AND due_at<>scenario.scan_at),
      'delivery work is due at the explicit time: '||scenario.label);
  END LOOP;
END;
$$;
ROLLBACK;

BEGIN;
INSERT INTO public.drafts(id, league_id, league_season_id, draft_type, status, is_mock, rounds, pick_timer_seconds)
  SELECT draft_id, league_id, season_id, 'snake', 'in_progress', false, 1, 90 FROM scan_fixture;
INSERT INTO public.snake_draft_picks(id, draft_id, member_id, round, pick_in_round, overall_pick, timer_expires_at)
  SELECT pick_id, draft_id, member_ids[1], 1, 1, 1, clock_timestamp()+interval '40 seconds' FROM scan_fixture;
UPDATE public.notification_outbox SET delivered_at=now() WHERE member_id = ANY ((SELECT member_ids FROM scan_fixture)::uuid[]);
DELETE FROM private.work_items WHERE kind='notification-scan';
UPDATE private.notification_scan_state SET available_at=now(), scan_at=NULL, after_member_id=NULL WHERE id;
COMMIT;

DO $$
DECLARE f scan_fixture; stored text; continued text; result jsonb; seen text; scenario record; warning record; finished boolean := false;
BEGIN
  SELECT * INTO f FROM scan_fixture;
  PERFORM pg_temp.connect('worker');
  PERFORM pg_temp.ask('worker', 'SELECT public.notif_scan_due_atomic()::text');
  stored := pg_temp.ask('worker', $q$UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='notification-scan' AND status='pending' RETURNING payload->>'at'$q$);
  FOR step IN 1..1000 LOOP
    finished := pg_temp.ask('worker', $q$SELECT (state.scan_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.league_members member
      JOIN public.leagues league ON league.id=member.league_id AND league.deleted_at IS NULL
      WHERE state.after_member_id IS NULL OR member.id>state.after_member_id))::text FROM private.notification_scan_state state WHERE id$q$);
    EXIT WHEN finished;
    PERFORM pg_temp.ask('worker', format($q$SELECT public.run_scheduler_chunk('notifications',false,%L)::text$q$, stored));
  END LOOP;
  SELECT * INTO warning FROM public.notification_outbox WHERE event_type='draft_timer_expiring' AND data->>'pickId'=f.pick_id::text;
  PERFORM pg_temp.check_rules(finished AND warning.available_at>stored::timestamptz AND warning.available_at=warning.created_at,
    'the timer warning was created by a later transaction than the scan time');

  PERFORM pg_temp.ask('worker', format($q$SELECT public.run_scheduler_chunk('notifications',true,%L)::text$q$, stored));
  continued := pg_temp.ask('worker', $q$SELECT string_agg(payload->>'at',',') FROM private.work_items WHERE kind='notification-scan' AND status='pending'$q$);
  PERFORM pg_temp.check_rules(continued::timestamptz=stored::timestamptz, 'a continued scan keeps the time it started with');

  FOR scenario IN SELECT * FROM (VALUES
    ('a worker that sends no scan time', $q$SELECT public.run_scheduler_chunk('notifications')::text$q$),
    ('a worker that sends the stored scan time', format($q$SELECT public.run_scheduler_chunk('notifications',false,%L)::text$q$, continued))
  ) AS t(label, command) LOOP
    PERFORM extensions.dblink_exec('worker', 'BEGIN');
    PERFORM extensions.dblink_exec('worker', pg_temp.quiet_queue());
    result := pg_temp.ask('worker', scenario.command);
    seen := pg_temp.ask('worker', pg_temp.dispatched());
    PERFORM pg_temp.check_rules(result='{"processed":0,"remaining":false}' AND seen='1 started',
      scenario.label||' starts one delivery for the fresh warning; got '||seen);
    seen := pg_temp.ask('worker', $q$SELECT string_agg(claimed.data->>'notificationEvent'||' '||public.notif_admit_delivery_atomic(claimed.id,claimed.claim_token),',')
      FROM public.claim_notification_outbox_atomic(200,60) claimed$q$);
    PERFORM pg_temp.check_rules(seen='draft_timer_expiring true', scenario.label||' delivers the warning while the clock runs; got '||COALESCE(seen,'nothing'));
    PERFORM extensions.dblink_exec('worker', 'ROLLBACK');
  END LOOP;

  PERFORM extensions.dblink_exec('worker', 'BEGIN');
  PERFORM extensions.dblink_exec('worker', format('UPDATE public.snake_draft_picks SET timer_expires_at=clock_timestamp() WHERE id=%L', f.pick_id));
  PERFORM extensions.dblink_exec('worker', pg_temp.quiet_queue());
  seen := pg_temp.ask('worker', $q$SELECT count(*)::text FROM public.claim_notification_outbox_atomic(200,60)$q$)
    ||' '||pg_temp.ask('worker', format('SELECT suppression_reason FROM public.notification_outbox WHERE id=%L', warning.id));
  PERFORM pg_temp.check_rules(seen='0 stale', 'the warning is suppressed once the clock has run out; got '||seen);
  PERFORM extensions.dblink_exec('worker', 'ROLLBACK');
  PERFORM extensions.dblink_disconnect('worker');
EXCEPTION WHEN OTHERS THEN
  -- The chunks above are committed. A half-finished scan would make later recipes fail, so the failure waits for the cleanup.
  UPDATE scan_fixture SET failure=SQLERRM;
  PERFORM extensions.dblink_disconnect('worker') WHERE 'worker'=ANY(extensions.dblink_get_connections());
END;
$$;

BEGIN;
DELETE FROM private.work_items WHERE kind='notification-scan';
DELETE FROM public.notification_outbox WHERE created_at>=(SELECT began FROM scan_fixture);
DELETE FROM public.drafts WHERE id=(SELECT draft_id FROM scan_fixture);
DELETE FROM public.leagues WHERE id=(SELECT league_id FROM scan_fixture);
DELETE FROM auth.users WHERE id = ANY ((SELECT user_ids FROM scan_fixture)::uuid[]);
UPDATE private.notification_scan_state state SET available_at=(saved->>'available_at')::timestamptz, scan_at=(saved->>'scan_at')::timestamptz,
  after_member_id=(saved->>'after_member_id')::uuid FROM scan_fixture WHERE state.id;
COMMIT;
DO $$
DECLARE failed text := (SELECT failure FROM scan_fixture);
BEGIN
  IF failed IS NOT NULL THEN RAISE EXCEPTION '%', failed; END IF;
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
