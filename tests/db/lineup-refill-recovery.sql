\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
SELECT pg_advisory_xact_lock(hashtext('work-dispatcher'));
CREATE TEMP TABLE refill_team AS SELECT f.*, gen_random_uuid() AS player_id FROM pg_temp.rules_fixture(2, 9198) f;
DELETE FROM private.lineup_refill_requests;
DELETE FROM private.work_items;
UPDATE public.lineup_optimizer_settings SET enabled = true WHERE member_id = (SELECT member_ids[1] FROM refill_team);
INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, nba_team)
  SELECT player_id, 'Refill', 'Recovery', 'PG', ARRAY['PG'], 'RF1' FROM refill_team;
INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
  SELECT league_id, season_id, member_ids[1], player_id, 'draft' FROM refill_team;

-- The dispatcher normally binds this key when sending the HTTP request. Keep the queue local.
CREATE FUNCTION pg_temp.start_refill(age interval DEFAULT interval '0') RETURNS private.work_items LANGUAGE plpgsql AS $$
DECLARE job private.work_items;
BEGIN
  SELECT * INTO STRICT job FROM private.work_claim(1);
  IF job.kind <> 'lineup-refill' OR job.payload->>'mode' IS DISTINCT FROM 'roster_refill' THEN
    RAISE EXCEPTION 'Unexpected job: %', job.kind;
  END IF;
  UPDATE private.work_items SET invocation_key = gen_random_uuid() WHERE id = job.id RETURNING * INTO job;
  INSERT INTO public.edge_invocations(function_name, invocation_key, work_item_id, work_lease_token, queued_at, worker_started_at)
    VALUES ('lineup-optimizer', job.invocation_key, job.id, job.lease_token, now() - age, now() - age);
  PERFORM set_config('request.headers', jsonb_build_object('x-pancake-work-key', job.invocation_key)::text, true);
  RETURN job;
END;
$$;

DO $$
DECLARE
  member uuid := (SELECT member_ids[1] FROM refill_team);
  original private.work_items; retry private.work_items; recovery private.work_items;
  first_request timestamptz; current_request timestamptz; next_request timestamptz;
  wakeups integer; runnable integer;
BEGIN
  UPDATE private.work_items SET due_at = now() WHERE kind = 'lineup-refill';
  original := pg_temp.start_refill();
  SELECT requested_at INTO STRICT first_request FROM public.claim_lineup_refills(p_limit => 1) WHERE member_id = member;
  PERFORM pg_temp.check_rules(original.attempts = 1 AND original.lease_until BETWEEN now() + interval '5 minutes'
    AND clock_timestamp() + interval '5 minutes', 'the roster trigger starts a five-minute lease');

  PERFORM set_config('request.headers', '{}', true);
  UPDATE private.work_items SET lease_until = now() WHERE id = original.id;
  PERFORM private.work_claim(0);
  PERFORM pg_temp.check_rules((SELECT status = 'failed' AND due_at = now() + interval '1 minute'
    FROM private.work_items WHERE id = original.id), 'expiry leaves the first one-minute retry');
  UPDATE private.work_items SET due_at = now() WHERE id = original.id;
  UPDATE private.lineup_refill_requests SET claimed_at = now() - interval '6 minutes';
  retry := pg_temp.start_refill();
  PERFORM pg_temp.check_rules(retry.id = original.id AND retry.attempts = 2 AND retry.lease_token <> original.lease_token
    AND NOT private.work_finish(original.id, original.lease_token), 'only the retry owns the parent');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.claim_lineup_refills(p_limit => 1)),
    'the six-minute retry respects the child timeout');
  PERFORM set_config('request.headers', '{}', true);
  PERFORM pg_temp.check_rules(private.work_finish(retry.id, retry.lease_token), 'the empty retry finishes successfully');
  SELECT count(*) INTO wakeups FROM private.work_items WHERE kind = 'lineup-refill'
    AND status IN ('pending', 'failed') AND due_at BETWEEN now() + interval '4 minutes' AND now() + interval '5 minutes';

  -- Advance the stored clocks together. No roster event, explicit ensure or worker completion can rescue the request.
  UPDATE private.lineup_refill_requests SET claimed_at = now() - interval '11 minutes';
  UPDATE private.work_items SET due_at = due_at - interval '5 minutes' WHERE kind = 'lineup-refill';
  PERFORM private.enqueue_scheduled_work(now());
  PERFORM private.enqueue_scheduled_work(now() + interval '1 minute');
  SELECT count(*) INTO runnable FROM private.work_items WHERE kind = 'lineup-refill'
    AND status IN ('pending', 'failed') AND due_at <= now();
  RAISE NOTICE 'minute 6 wakeups=%, minute 11 requests=%, runnable=%', wakeups,
    (SELECT count(*) FROM private.lineup_refill_requests), runnable;
  PERFORM pg_temp.check_rules(wakeups = 1 AND runnable = 1, 'an empty retry preserves one runnable refill after the timeout');
  UPDATE private.work_items SET due_at = now() + interval '1 day'
    WHERE kind <> 'lineup-refill' AND status IN ('pending', 'failed');
  PERFORM set_config('request.headers', jsonb_build_object('x-pancake-work-key', original.invocation_key)::text, true);
  PERFORM public.complete_lineup_refill(member, first_request);
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM private.lineup_refill_requests)
    AND NOT EXISTS (SELECT FROM public.claim_lineup_refills(1)), 'a lost lease can neither acknowledge nor reclaim');
  recovery := pg_temp.start_refill();
  SELECT requested_at INTO STRICT current_request FROM public.claim_lineup_refills(p_limit => 1) WHERE member_id = member;
  PERFORM pg_temp.check_rules(current_request <> first_request, 'a reclaimed request has its own completion time');
  PERFORM set_config('request.headers', '{}', true);
  PERFORM public.complete_lineup_refill(p_member_id => member, p_requested_at => first_request);
  PERFORM pg_temp.check_rules((SELECT requested_at = current_request AND claimed_at IS NOT NULL
    FROM private.lineup_refill_requests WHERE member_id = member)
    AND NOT EXISTS (SELECT FROM private.work_items WHERE kind = 'lineup-refill' AND status = 'pending'),
    'late completion cannot delete, release or requeue the retry');
  PERFORM public.complete_lineup_refill(p_member_id => member, p_requested_at => current_request);
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM private.lineup_refill_requests)
    AND private.work_finish(recovery.id, recovery.lease_token), 'the recovered worker drains the original request');

  UPDATE public.roster_players SET is_on_ir = true WHERE player_id = (SELECT player_id FROM refill_team);
  UPDATE private.work_items SET due_at = now() WHERE kind = 'lineup-refill' AND status = 'pending';
  original := pg_temp.start_refill(interval '12 minutes');
  SELECT requested_at INTO STRICT first_request FROM public.claim_lineup_refills(1);
  PERFORM set_config('request.headers', '{}', true);
  UPDATE private.lineup_refill_requests SET claimed_at = now() - interval '11 minutes';
  PERFORM pg_temp.check_rules(public.renew_work_lease(original.invocation_key), 'the parent heartbeat still renews');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.claim_lineup_refills(1)),
    'a renewed worker keeps exclusive ownership beyond ten minutes');
  PERFORM set_config('request.headers', jsonb_build_object('x-pancake-work-key', original.invocation_key)::text, true);
  PERFORM public.complete_lineup_refill(member, first_request);
  PERFORM set_config('request.headers', '{}', true);
  PERFORM private.work_finish(original.id, original.lease_token);

  UPDATE public.roster_players SET is_on_ir = false WHERE player_id = (SELECT player_id FROM refill_team);
  SELECT requested_at INTO STRICT current_request FROM public.claim_lineup_refills(1);
  DELETE FROM public.roster_players WHERE player_id = (SELECT player_id FROM refill_team);
  PERFORM public.complete_lineup_refill(member, current_request);
  SELECT requested_at INTO STRICT next_request FROM public.claim_lineup_refills(1);
  PERFORM public.complete_lineup_refill(member, current_request);
  PERFORM pg_temp.check_rules(next_request > current_request AND (SELECT requested_at = next_request AND claimed_at IS NOT NULL
    FROM private.lineup_refill_requests WHERE member_id = member) AND NOT EXISTS (SELECT FROM public.claim_lineup_refills(1)),
    'duplicate completion cannot erase or unlock the newer roster change');
  UPDATE public.lineup_optimizer_settings SET enabled = false WHERE member_id = member;
  UPDATE private.lineup_refill_requests SET claimed_at = now() - interval '11 minutes';
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.claim_lineup_refills(1)), 'disabled automation cannot publish a retry');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM private.lineup_refill_requests), 'disabled requests are discarded');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
