-- "You are up next" is wrong from the moment the pick before it is made, while the same pick's clock alert becomes right.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE turn_fixture(draft_id uuid, league_id uuid, commissioner uuid, rookies uuid[]);
DO $$
DECLARE f record; draft uuid; holder uuid; rookies uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4, 2068, 'offseason');
  INSERT INTO public.notification_preferences(user_id, event_settings)
    SELECT unnest(f.user_ids), '{"draft_on_clock":true,"draft_coming_soon":true,"draft_timer_expiring":true}';
  INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, years_exp, nba_draft_number, nba_id, draft_status, draft_year, draft_round, draft_overall_pick)
    SELECT id, 'Next', 'Rookie '||n, 'PG', ARRAY['PG'], 0, n, 'up-next-'||id, 'drafted', 2067, 1, n FROM unnest(rookies) WITH ORDINALITY AS t(id, n);
  INSERT INTO public.draft_picks(league_id, season_year, round, original_owner_id, current_owner_id) SELECT f.league_id, 2067, 1, m, m FROM unnest(f.member_ids) m;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  draft := (public.start_rookie_draft_atomic(f.league_id, 1, false, 90)->>'id')::uuid;
  -- One manager holds picks two and three, so an up-next alert can be right for someone already on the clock.
  SELECT member_id INTO holder FROM public.snake_draft_picks WHERE draft_id=draft AND overall_pick=2;
  UPDATE public.draft_picks SET current_owner_id=holder WHERE league_id=f.league_id
    AND original_owner_id=(SELECT member_id FROM public.snake_draft_picks WHERE draft_id=draft AND overall_pick=3);
  UPDATE public.snake_draft_picks SET member_id=holder WHERE draft_id=draft AND overall_pick=3;
  INSERT INTO turn_fixture VALUES(draft, f.league_id, f.user_ids[1], rookies);
END;
$$;
CREATE FUNCTION pg_temp.pick_next() RETURNS void LANGUAGE sql AS $$
  SELECT public.make_snake_pick_atomic(turn.draft_id, pick.member_id, turn.rookies[pick.overall_pick]) FROM turn_fixture turn
    CROSS JOIN LATERAL (SELECT * FROM public.snake_draft_picks WHERE draft_id=turn.draft_id AND picked_at IS NULL ORDER BY overall_pick LIMIT 1) pick;
$$;
-- What a delivery run would send now, as event and pick number, leaving every message queued as it was.
CREATE FUNCTION pg_temp.sendable() RETURNS text LANGUAGE plpgsql AS $$
DECLARE sent text;
BEGIN
  BEGIN
    SELECT string_agg(format('%s %s', replace(claimed.data->>'notificationEvent','draft_',''), pick.overall_pick), ', ' ORDER BY pick.overall_pick, claimed.data->>'notificationEvent')
      INTO sent FROM public.claim_notification_outbox_atomic(200,60) claimed
      JOIN public.snake_draft_picks pick ON pick.id::text=claimed.data->>'pickId' AND pick.draft_id=(SELECT draft_id FROM turn_fixture);
    RAISE EXCEPTION USING ERRCODE='P0099', MESSAGE=COALESCE(sent,'nothing');
  EXCEPTION WHEN SQLSTATE 'P0099' THEN RETURN SQLERRM;
  END;
END;
$$;
DO $$
DECLARE f turn_fixture; seen text; alert record;
BEGIN
  SELECT * INTO f FROM turn_fixture;
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen='on_clock 1, coming_soon 2', 'before the first pick the next manager is up next; got '||seen);
  PERFORM pg_temp.pick_next();
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen='on_clock 2, coming_soon 3', 'after the first pick the manager is on the clock, not up next; got '||seen);
  PERFORM private.notif_enqueue('draft_timer_expiring', pick.id::text, f.league_id, pick.member_id, jsonb_build_object('draftId', f.draft_id, 'pickId', pick.id))
    FROM public.snake_draft_picks pick WHERE pick.draft_id=f.draft_id AND pick.overall_pick=2;
  UPDATE public.snake_draft_picks SET timer_expires_at=clock_timestamp()+interval '40 seconds' WHERE draft_id=f.draft_id AND overall_pick=2;
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen='on_clock 2, timer_expiring 2, coming_soon 3', 'the timer warning for the current pick is still sent; got '||seen);

  PERFORM public.pause_draft_atomic(f.draft_id);
  PERFORM pg_temp.check_rules(pg_temp.sendable()='nothing', 'a paused draft sends no turn alert');
  PERFORM public.resume_draft_atomic(f.draft_id);
  UPDATE public.notification_outbox SET available_at=now() WHERE data->>'draftId'=f.draft_id::text AND event_type IN ('draft_on_clock','draft_coming_soon');
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen LIKE 'on_clock 2,%coming_soon 3', 'resuming keeps the current clock alert and the one after it; got '||seen);

  PERFORM pg_temp.pick_next();
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen='on_clock 3, coming_soon 4', 'consecutive picks by one manager move on the same way; got '||seen);
  SELECT id, claim_token INTO alert FROM public.claim_notification_outbox_atomic(200,60) WHERE data->>'notificationEvent'='draft_coming_soon';
  PERFORM pg_temp.pick_next();
  PERFORM pg_temp.check_rules(NOT public.notif_admit_delivery_atomic(alert.id, alert.claim_token), 'an up-next alert claimed before the pick is stopped at sending');
  PERFORM pg_temp.check_rules((SELECT suppression_reason='stale' FROM public.notification_outbox WHERE id=alert.id), 'the alert stopped at sending is not tried again');
  seen := pg_temp.sendable();
  PERFORM pg_temp.check_rules(seen='on_clock 4', 'the last pick has only its clock alert; got '||seen);
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
