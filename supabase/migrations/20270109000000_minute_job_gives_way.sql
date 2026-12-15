BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.turn_blocks_a_request()
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  -- A row lock is waited for through the transaction that holds it, and a block with an exception handler holds a
  -- transaction of its own, so this matches every transaction lock of this backend that another session waits for.
  SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_locks waiting
    JOIN pg_catalog.pg_locks held ON held.locktype='transactionid' AND held.transactionid=waiting.transactionid
      AND held.granted AND held.pid=pg_catalog.pg_backend_pid()
    WHERE waiting.locktype='transactionid' AND NOT waiting.granted);
$$;
REVOKE ALL ON FUNCTION private.turn_blocks_a_request() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.complete_forecast_input_chunk()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE candidate private.forecast_refresh_requests%ROWTYPE; requested private.forecast_refresh_requests%ROWTYPE; matchup uuid; due timestamptz; processed integer:=0; input_revision bigint;
BEGIN
  SELECT matchup_id INTO matchup FROM private.matchup_forecast_expiries WHERE available_at<=now()
    ORDER BY available_at,matchup_id LIMIT 1;
  IF FOUND THEN
    PERFORM 1 FROM public.matchups WHERE id=matchup FOR KEY SHARE;
    IF FOUND THEN PERFORM private.queue_matchup_forecasts(NULL,matchup); END IF;
    DELETE FROM private.matchup_forecast_expiries WHERE matchup_id=matchup AND available_at<=now();
    RETURN jsonb_build_object('processed',0,'remaining',true);
  END IF;
  -- A roster write locks its league before that league's request row. A second update of a request row in one
  -- transaction re-checks its league key, so this locks the league first as well, and leaves a league a write holds.
  FOR candidate IN SELECT * FROM private.forecast_refresh_requests WHERE available_at<=now() ORDER BY available_at,scope LOOP
    IF candidate.league_id IS NOT NULL THEN
      PERFORM 1 FROM public.leagues WHERE id=candidate.league_id FOR KEY SHARE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
    END IF;
    SELECT * INTO requested FROM private.forecast_refresh_requests
      WHERE scope=candidate.scope AND available_at<=now() FOR UPDATE SKIP LOCKED;
    EXIT WHEN FOUND;
  END LOOP;
  IF requested.scope IS NULL THEN RETURN jsonb_build_object('processed',0,'remaining',false); END IF;
  IF requested.matchup_id IS NOT NULL THEN
    matchup:=requested.matchup_id;
  ELSE
    SELECT item.id INTO matchup FROM public.matchups item
    JOIN public.league_seasons season ON season.id=item.league_season_id AND season.is_current
    JOIN public.leagues league ON league.id=item.league_id AND league.deleted_at IS NULL
    JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=item.week_number
    JOIN public.season_weeks last_week ON last_week.season_year=season.season_year AND last_week.week_number=COALESCE(item.end_week_number,item.week_number)
    WHERE NOT item.is_voided AND (requested.league_id IS NULL OR item.league_id=requested.league_id)
      AND (requested.after_matchup_id IS NULL OR item.id>requested.after_matchup_id)
      AND last_week.week_end>=(now() AT TIME ZONE 'America/New_York')::date-1
      AND first_week.week_start<=(now() AT TIME ZONE 'America/New_York')::date+14
    ORDER BY item.id LIMIT 1;
  END IF;
  IF matchup IS NULL THEN
    DELETE FROM private.forecast_refresh_requests WHERE scope=requested.scope;
  ELSE
    SELECT current.revision INTO input_revision FROM private.forecast_refresh_requests current WHERE scope='matchup:'||matchup;
    due:=private.refresh_matchup_forecast_input(matchup);
    processed:=1;
    IF requested.matchup_id IS NOT NULL THEN
      IF due IS NULL THEN DELETE FROM private.forecast_refresh_requests WHERE scope=requested.scope;
      ELSE UPDATE private.forecast_refresh_requests SET available_at=due,after_matchup_id=NULL WHERE scope=requested.scope;
      END IF;
    ELSE
      UPDATE private.forecast_refresh_requests SET after_matchup_id=matchup WHERE scope=requested.scope;
      IF due IS NOT NULL THEN
        IF input_revision IS NOT NULL THEN
          UPDATE private.forecast_refresh_requests SET available_at=due,after_matchup_id=NULL
            WHERE scope='matchup:'||matchup AND revision=input_revision;
        ELSE
          INSERT INTO private.forecast_refresh_requests(scope,matchup_id,available_at)
            VALUES('matchup:'||matchup,matchup,due) ON CONFLICT DO NOTHING;
        END IF;
      END IF;
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=now()
    AND (SELECT due_at FROM private.matchup_forecast_schedule schedule WHERE schedule.matchup_id=private.matchup_forecast_queue.matchup_id)<=now()
    AND NOT private.matchup_forecast_refresh_pending(matchup_id)
    AND (claimed_at IS NULL OR claimed_at<now()-interval '3 minutes')) THEN
    PERFORM private.work_enqueue('matchup-forecasts',date_trunc('minute',now())::text,now());
  END IF;
  RETURN jsonb_build_object('processed',processed,'remaining',EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=now())
    OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=now()));
END;
$$;

CREATE OR REPLACE FUNCTION private.work_execute(p_id bigint,p_token uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_function text; v_payload jsonb; v_tipoff timestamptz; v_scope text; v_chunk jsonb; v_claim jsonb; v_started timestamptz;
  v_previous text:=coalesce(current_setting('pancake.work_id',true),'');
BEGIN
  SELECT * INTO v_item FROM private.work_items WHERE id=p_id AND lease_token=p_token AND status='running' AND lease_until>now();
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=v_item.kind AND retired_at IS NOT NULL) THEN
    UPDATE private.work_items SET status='dead',completed_at=clock_timestamp(),lease_token=NULL,lease_until=NULL,
      invocation_key=NULL,last_error='Work kind is retired' WHERE id=p_id AND lease_token=p_token;
    RETURN;
  END IF;
  SELECT function_name INTO v_function FROM private.work_kinds WHERE kind=v_item.kind;
  v_payload:=v_item.payload;
  IF v_item.kind='trade-revaluation' THEN
    v_payload:=(v_payload-'inputs')||'{"latestInputs":true}'::jsonb;
  END IF;
  IF v_item.kind IN ('forecast-inputs','refresh-views') THEN v_function:=NULL; END IF;
  IF v_item.kind='forecast-inputs' THEN
    v_started:=clock_timestamp();
    LOOP
      v_chunk:=private.complete_forecast_input_chunk();
      EXIT WHEN NOT (v_chunk->>'remaining')::boolean OR clock_timestamp()-v_started>=interval '1 second'
        OR private.turn_blocks_a_request();
    END LOOP;
    PERFORM private.work_finish(p_id,p_token);
    IF (v_chunk->>'remaining')::boolean THEN
      PERFORM private.work_enqueue('forecast-inputs',gen_random_uuid()::text,now(),'{"schedulerChunk":"forecasts"}');
    END IF;
    RETURN;
  END IF;
  IF v_item.kind='league-inventory-hint-drain' AND (v_payload->>'delay')::int=0 THEN v_function:=NULL; END IF;
  IF v_item.kind IN ('pre-tipoff','pre-tipoff-policy') THEN
    v_tipoff:=(v_payload->>'tipoffAt')::timestamptz;
    v_scope:=COALESCE(v_payload->>'leagueId','');
    IF v_tipoff<=now()-interval '1 minute' THEN RAISE EXCEPTION 'Tipoff window has closed'; END IF;
    INSERT INTO public.lineup_tipoff_dispatches(tipoff_at,scope,game_date) VALUES(v_tipoff,v_scope,(v_tipoff AT TIME ZONE 'America/New_York')::date) ON CONFLICT DO NOTHING;
    UPDATE public.lineup_tipoff_dispatches SET status='queued',token=p_token,attempts=attempts+1,
      lease_until=v_item.lease_until,error=NULL,input_revision=input_revision+(input_fingerprint IS DISTINCT FROM v_payload->>'fingerprint')::int,
      input_fingerprint=v_payload->>'fingerprint' WHERE tipoff_at=v_tipoff AND scope=v_scope;
    v_payload:=(v_payload-'fingerprint')||jsonb_build_object('token',p_token);
  END IF;
  IF v_function IS NOT NULL THEN
    PERFORM set_config('pancake.work_id',p_id::text,true);
    PERFORM public.invoke_edge_function(v_function,v_payload);
    PERFORM set_config('pancake.work_id',v_previous,true);
    RETURN;
  END IF;
  CASE v_item.kind
    WHEN 'refresh-views' THEN
      FOR v_claim IN SELECT value FROM jsonb_array_elements(public.view_refresh_work(p_params:='{"operation":"claim"}')) LOOP
        PERFORM public.view_refresh_work(p_league_id:=(v_claim->>'leagueId')::uuid,
          p_params:=v_claim||jsonb_build_object('operation','complete'));
      END LOOP;
    WHEN 'refresh-live-matchups' THEN PERFORM private.refresh_live_matchup_totals();
    WHEN 'trade-publication' THEN PERFORM private.publish_trade_changes((v_payload->>'publicationId')::uuid);
    WHEN 'setup-season-rollover' THEN PERFORM private.roll_setup_league_seasons(now());
    WHEN 'daily-stat-corrections' THEN PERFORM public.queue_daily_stat_corrections();
    WHEN 'missing-final-stats' THEN PERFORM private.reconcile_missing_final_stats(now(),(v_payload->>'beforeDate')::date);
    WHEN 'edge-invocation-reconcile' THEN PERFORM private.reconcile_edge_invocations();
    WHEN 'player-stats-hints' THEN PERFORM private.flush_player_stats_hints();
    WHEN 'league-inventory-hint-drain' THEN PERFORM private.flush_league_inventory_hints(1000);
    WHEN 'cleanup-trade-estimates' THEN PERFORM public.cleanup_trade_estimate_quotes();
    WHEN 'mock-room-expiry' THEN PERFORM public.expire_mock_draft_rooms();
    WHEN 'public-read-retention' THEN PERFORM public.public_prune_read_log();
    WHEN 'retention-prune' THEN PERFORM private.run_retention();
    ELSE RAISE EXCEPTION 'Unknown SQL work kind: %',v_item.kind;
  END CASE;
  PERFORM private.work_finish(p_id,p_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_work()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_count integer:=0;
  v_started timestamptz:=clock_timestamp(); v_level text; v_kinds text[]; v_waiver record; v_floor record; v_day date;
BEGIN
  IF (SELECT paused FROM private.worker_controls WHERE id) THEN RETURN 0; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('public.dispatch_work',0)) THEN RETURN 0; END IF;
  BEGIN
    PERFORM private.flush_player_stats_hints();
    PERFORM private.flush_league_inventory_hints(1000);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Hint publication will retry: %',SQLERRM;
  END;
  PERFORM private.release_stalled_live_poll();
  v_count:=private.dispatch_live_matchup_refresh();
  v_level:=private.apply_scheduler_health(private.scheduler_health());
  IF clock_timestamp()-v_started>=interval '2 seconds' THEN RETURN v_count; END IF;
  IF v_level='normal' THEN
    PERFORM private.enqueue_scheduled_work(now());
  ELSE
    IF v_level='paused' THEN
      UPDATE private.worker_controls SET scheduler_last_dispatch_at=clock_timestamp()
      WHERE id AND (scheduler_last_dispatch_at IS NULL OR scheduler_last_dispatch_at<=clock_timestamp()-interval '5 minutes');
      IF NOT FOUND THEN RETURN v_count; END IF;
    ELSE
      PERFORM private.enqueue_stats_sync_dispatch(now());
      PERFORM private.enqueue_edge_invocation_reconcile(now());
    END IF;
    v_kinds:=ARRAY(SELECT kind FROM private.work_kinds WHERE essential_level='paused' OR v_level='shed' AND essential_level='shed');
    PERFORM private.enqueue_process_trades(now());
    IF v_level='paused' OR private.claim_cron_dispatch('live-poll',interval '2 minutes',now()) THEN PERFORM private.enqueue_live_poll(now()); END IF;
    IF v_level='paused' OR private.claim_cron_dispatch('degraded-waivers',interval '15 minutes',now()) THEN
      FOR v_waiver IN SELECT DISTINCT coalesce(timezone,'America/Los_Angeles') AS timezone
        FROM public.leagues WHERE status IN ('active','playoffs','offseason') LOOP
        v_day:=(now() AT TIME ZONE v_waiver.timezone)::date;
        PERFORM private.work_enqueue('process-waivers',v_waiver.timezone||':'||v_day::text,
          v_day::timestamp AT TIME ZONE v_waiver.timezone,jsonb_build_object('timezone',v_waiver.timezone,'date',v_day));
      END LOOP;
    END IF;
    FOR v_floor IN
      SELECT policy.league_id, season.id AS season_id, weeks.week_end
        FROM private.league_roster_policies policy
        JOIN public.leagues league ON league.id = policy.league_id
          AND league.status IN ('active', 'playoffs')
        JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
        JOIN public.season_weeks weeks ON weeks.season_year = season.season_year
          AND weeks.week_end <= (now() AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles'))::date
       WHERE policy.weekly_roster_floor IS NOT NULL
         AND policy.floor_activated_at IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM public.matchups matchup
            WHERE matchup.league_id = league.id
              AND matchup.league_season_id = season.id
              AND matchup.week_number = weeks.week_number
         )
         AND (weeks.week_end + time '00:00') AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles') <= now()
         AND NOT EXISTS (
           SELECT 1 FROM private.roster_floor_weeks week_row
            WHERE week_row.league_id = policy.league_id
              AND week_row.league_season_id = season.id
              AND week_row.week_number = weeks.week_number
              AND week_row.status IN ('completed', 'expired')
         )
         AND (
           weeks.week_end = (
             SELECT max(latest.week_end)
               FROM public.season_weeks latest
              WHERE latest.season_year = season.season_year
                AND latest.week_end <= (now() AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles'))::date
                AND EXISTS (
                  SELECT 1 FROM public.matchups matchup
                   WHERE matchup.league_id = league.id
                     AND matchup.league_season_id = season.id
                     AND matchup.week_number = latest.week_number
                )
           )
           OR EXISTS (
             SELECT 1 FROM private.roster_floor_weeks pending
              WHERE pending.league_id = policy.league_id
                AND pending.league_season_id = season.id
                AND pending.week_number = weeks.week_number
                AND pending.status = 'pending'
           )
         )
    LOOP
      PERFORM private.work_enqueue(
        'roster-floor',
        v_floor.league_id::text || ':' || v_floor.week_end::text || ':' || (extract(epoch FROM now()) / 900)::bigint::text,
        now(),
        jsonb_build_object('leagueId', v_floor.league_id, 'leagueSeasonId', v_floor.season_id,
          'weekEnd', v_floor.week_end, 'bucket', (extract(epoch FROM now()) / 900)::bigint),
        v_floor.league_id
      );
    END LOOP;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.work_items
    WHERE status IN ('pending','failed') AND due_at<=now()
      OR status='running' AND lease_until<=now()) THEN RETURN v_count; END IF;
  LOOP
    -- Once a person's write waits on this turn's locks, the turn starts no more items.
    -- Its first item always runs, so every turn makes progress.
    EXIT WHEN v_count>=32 OR clock_timestamp()-v_started>=interval '2 seconds'
      OR v_item.id IS NOT NULL AND private.turn_blocks_a_request();
    IF v_level='normal' THEN
      SELECT * INTO v_item FROM private.work_claim(1);
    ELSE
      PERFORM private.work_claim(0);
      WITH due AS (
        SELECT id FROM private.work_items WHERE status IN ('pending','failed') AND due_at<=now()
          AND kind=ANY(v_kinds)
          AND (SELECT count(*) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
        ORDER BY CASE WHEN kind='live-poll' THEN 0 ELSE 1 END,due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE private.work_items item SET status='running',attempts=attempts+1,
        lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',invocation_key=NULL
      FROM due WHERE item.id=due.id RETURNING item.* INTO v_item;
    END IF;
    EXIT WHEN NOT FOUND;
    BEGIN
      PERFORM private.work_execute(v_item.id,v_item.lease_token);
    EXCEPTION WHEN OTHERS THEN
      PERFORM private.work_finish(v_item.id,v_item.lease_token,SQLERRM);
    END;
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$$;

-- A finished matchup is due for its last forecast only while its week ended at most 7 days ago. Retention deletes the
-- queue rows of older weeks, so without this bound they stayed due all season and every change walked the league at once.
CREATE OR REPLACE VIEW private.matchup_forecast_schedule AS
SELECT matchup.id AS matchup_id,CASE WHEN matchup.is_finalized THEN CASE WHEN NOT COALESCE(queued.finalized,false)
      AND last_week.week_end>=(now() AT TIME ZONE 'America/New_York')::date-7 THEN now() END
    WHEN EXISTS(SELECT 1 FROM public.nba_games game WHERE game.season_year=season.season_year
      AND game.game_date BETWEEN first_week.week_start AND last_week.week_end AND game.status='InProgress')
      THEN GREATEST(now(),cached.calculated_at+interval '30 minutes')
    WHEN cached.matchup_id IS NULL AND first_week.week_start<=(now() AT TIME ZONE 'America/New_York')::date THEN now()
    ELSE (SELECT min(game.game_time) FROM public.nba_games game WHERE game.season_year=season.season_year
      AND game.game_date BETWEEN first_week.week_start AND last_week.week_end
      AND game.status NOT IN ('Final','Cancelled','Postponed') AND game.game_time>now()) END AS due_at
  FROM public.matchups matchup
  JOIN public.league_seasons season ON season.id=matchup.league_season_id AND season.is_current
  JOIN public.leagues league ON league.id=matchup.league_id AND league.deleted_at IS NULL
  JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=matchup.week_number
  JOIN public.season_weeks last_week ON last_week.season_year=season.season_year
    AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
  LEFT JOIN public.matchup_forecasts cached ON cached.matchup_id=matchup.id
  LEFT JOIN private.matchup_forecast_queue queued ON queued.matchup_id=matchup.id
  WHERE NOT matchup.is_voided;
REVOKE ALL ON private.matchup_forecast_schedule FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
