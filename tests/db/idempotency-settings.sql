\ir idempotency-support.sql
DO $$
DECLARE f record; detected boolean := false;
BEGIN
  SELECT * INTO f FROM idempotency_fixture;
  BEGIN
    PERFORM pg_temp.retry('negative control', f.user_ids[1], format('public.update_league_settings_atomic(%L, %L::jsonb)', f.league_id, '{"trade_veto_window_hours":13}'), 'public.update_league_settings_atomic', true);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FAIL: negative control: one receipt' THEN RAISE; END IF;
    detected := true;
  END;
  PERFORM pg_temp.check_rules(detected, 'disabled guard fails the receipt test');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM idempotency_test.applications WHERE relation='leagues' GROUP BY request_id HAVING count(*)=2), 'disabled guard applies duplicate writes');
  PERFORM pg_temp.retry('settings', f.user_ids[1], format('public.update_league_settings_atomic(%L, %L::jsonb)', f.league_id, '{"trade_veto_window_hours":12}'), 'public.update_league_settings_atomic');
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM idempotency_test.applications a JOIN private.request_receipts r ON r.request_id=a.request_id WHERE r.actor=f.user_ids[1] AND r.function='public.update_league_settings_atomic' AND a.relation='leagues'), 'protected settings apply one write');
  PERFORM pg_temp.retry('configuration', f.user_ids[1], format('public.update_league_configuration_atomic(%L, %L::jsonb)', f.league_id, '{"trade_veto_window_hours":14}'), 'public.update_league_configuration_atomic');
  PERFORM pg_temp.retry('daily optimizer settings', f.user_ids[1], format('public.save_client_settings_atomic(%L,%L::jsonb)','lineup_optimizer',jsonb_build_object('memberId',f.member_ids[1],'leagueId',f.league_id,'seasonId',f.season_id,'enabled',true)), 'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('team settings', f.user_ids[1], format('public.save_client_settings_atomic(%L,%L::jsonb)','team',jsonb_build_object('memberId',f.member_ids[1],'teamName','Saved team')), 'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('notification settings', f.user_ids[1], format('public.save_client_settings_atomic(%L,%L::jsonb)','notifications',jsonb_build_object('userId',f.user_ids[1],'tradeEnabled',false,'waiverEnabled',true,'draftEnabled',true,'activityEnabled',true)), 'public.save_client_settings_atomic');
END;
$$;
DO $$
DECLARE
  v_actor uuid := (SELECT user_ids[2] FROM idempotency_fixture);
  v_target uuid := (SELECT user_ids[3] FROM idempotency_fixture);
  legacy jsonb := jsonb_build_object('userId',v_actor,'tradeEnabled',true,'waiverEnabled',true,
    'draftEnabled',false,'activityEnabled',false,'masterEnabled',true,
    'categories',jsonb_build_object('lineup',false),'events',jsonb_build_object('trade_offered',false));
BEGIN
  PERFORM pg_temp.retry('queued notification snapshot',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notifications',legacy),'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('notification master opt-out',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
      jsonb_build_object('userId',v_actor,'masterEnabled',false)),'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('second device category opt-out',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
      jsonb_build_object('userId',v_actor,'categories',jsonb_build_object('trade',false))),'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('second device event opt-out',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
      jsonb_build_object('userId',v_actor,'events',jsonb_build_object('trade_countered',false))),'public.save_client_settings_atomic');
  PERFORM pg_temp.check_rules((SELECT NOT master_enabled AND NOT trade_enabled AND NOT draft_enabled AND waiver_enabled
    AND category_settings = '{"lineup":false,"trade":false}'::jsonb
    AND event_settings = '{"trade_offered":false,"trade_countered":false}'::jsonb
    FROM public.notification_preferences WHERE user_id=v_actor), 'device edits retain every unrelated opt-out');
  PERFORM pg_temp.check_rules((SELECT count(*)=4 FROM idempotency_test.applications a
    JOIN private.request_receipts r ON r.request_id=a.request_id
    WHERE r.actor=v_actor AND r.function='public.save_client_settings_atomic' AND a.relation='notification_preferences'),
    'each notification request changes the row once');
  PERFORM pg_temp.retry('restore one legacy activity category',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
      jsonb_build_object('userId',v_actor,'categories',jsonb_build_object('matchup',true))),'public.save_client_settings_atomic');
  PERFORM pg_temp.retry('restore another activity category',v_actor,
    format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
      jsonb_build_object('userId',v_actor,'categories',jsonb_build_object('player',true))),'public.save_client_settings_atomic');
  PERFORM pg_temp.check_rules((SELECT activity_enabled AND NOT master_enabled AND NOT trade_enabled
    AND category_settings = '{"lineup":false,"player":true,"matchup":true,"league":false,"playoff":false,"trade":false}'::jsonb
    FROM public.notification_preferences WHERE user_id=v_actor), 'activity opt-ins preserve both new choices and legacy opt-outs');
  BEGIN
    PERFORM idempotency_test.apply(gen_random_uuid(),v_actor,
      format('public.save_client_settings_atomic(%L,%L::jsonb)','notification_patch',
        jsonb_build_object('userId',v_target,'masterEnabled',false)));
    RAISE EXCEPTION 'An account changed another account''s notification settings';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

\ir dispatcher-support.sql
-- Distinct request IDs bypass duplicate-request serialization. Force the second device to wait
-- for the first insert, so a merge using a pre-lock snapshot would lose the first opt-out.
DELETE FROM public.notification_preferences WHERE user_id=(SELECT user_ids[4] FROM idempotency_fixture);
DO $$
DECLARE
  actor uuid := (SELECT user_ids[4] FROM idempotency_fixture);
  first_pid integer := pg_temp.connect('first_device');
  second_pid integer := pg_temp.connect('second_device');
  command text := 'SELECT idempotency_test.apply(%L, %L, %L)';
  patch text := 'public.save_client_settings_atomic(''notification_patch'', %L::jsonb)';
BEGIN
  PERFORM extensions.dblink_exec('first_device', 'BEGIN');
  PERFORM pg_temp.ask('first_device', format(command, gen_random_uuid(), actor,
    format(patch, jsonb_build_object('userId',actor,'events',jsonb_build_object('trade_offered',false)))));
  PERFORM extensions.dblink_send_query('second_device', format(command, gen_random_uuid(), actor,
    format(patch, jsonb_build_object('userId',actor,'events',jsonb_build_object('trade_countered',false)))));
  PERFORM pg_temp.wait_until_blocked(second_pid, first_pid);
  PERFORM extensions.dblink_exec('first_device', 'COMMIT');
  PERFORM * FROM extensions.dblink_get_result('second_device') AS t(result jsonb);
  PERFORM extensions.dblink_disconnect('first_device'), extensions.dblink_disconnect('second_device');
  PERFORM pg_temp.check_rules((SELECT event_settings = '{"trade_offered":false,"trade_countered":false}'::jsonb
    FROM public.notification_preferences WHERE user_id=actor), 'two devices keep distinct opt-outs on concurrent first saves');
END;
$$;
\ir idempotency-cleanup.sql
