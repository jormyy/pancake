CREATE OR REPLACE FUNCTION public.invoke_edge_function(
  function_name text,
  body jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _base_url text;
  _internal_token text;
  _request_id bigint;
  _invocation_key uuid := gen_random_uuid();
BEGIN
  _base_url := NULLIF(rtrim(current_setting('app.supabase_url', true), '/'), '');
  _internal_token := NULLIF(current_setting('app.edge_internal_token', true), '');

  -- Managed Supabase denies ALTER DATABASE/ROLE SET for app.* GUCs, so the
  -- base URL falls back to Vault exactly like the internal token does. The
  -- missing GUC silently killed every cron->edge invocation from 2026-06-28
  -- to 2026-08-15.
  IF _base_url IS NULL THEN
    SELECT NULLIF(rtrim(decrypted_secret, '/'), '')
      INTO _base_url
      FROM vault.decrypted_secrets
     WHERE name = 'pancake_supabase_url'
     ORDER BY updated_at DESC NULLS LAST, created_at DESC
     LIMIT 1;
  END IF;

  IF _internal_token IS NULL THEN
    SELECT NULLIF(decrypted_secret, '')
      INTO _internal_token
      FROM vault.decrypted_secrets
     WHERE name = 'pancake_edge_internal_token'
     ORDER BY updated_at DESC NULLS LAST, created_at DESC
     LIMIT 1;
  END IF;

  IF _base_url IS NULL THEN
    RAISE EXCEPTION '[cron] Supabase Edge base URL is not configured.';
  END IF;

  IF _internal_token IS NULL THEN
    RAISE EXCEPTION '[cron] Supabase Edge internal token is not configured.';
  END IF;

  SELECT net.http_post(
    _base_url || '/functions/v1/' || function_name,
    body,
    NULL,
    jsonb_build_object(
      'x-internal-function-token', _internal_token,
      'Content-Type', 'application/json',
      'x-pancake-invocation-id', _invocation_key::text,
      'x-pancake-work-id', NULLIF(current_setting('pancake.work_id',true),'')
    ),
    -- pg_net starts no new batch until every request in the current one has answered or
    -- timed out, so this stays under the one-minute dispatcher tick. A longer live-poll run
    -- times out here, and reconciliation drops that error once the worker succeeds.
    55000
  ) INTO _request_id;

  UPDATE private.work_items SET invocation_key=_invocation_key
  WHERE id=NULLIF(current_setting('pancake.work_id',true),'')::bigint AND status='running';

  INSERT INTO public.edge_invocations (
    function_name, request_id, invocation_key, work_item_id, work_lease_token
  ) VALUES (
    function_name, _request_id, _invocation_key,
    NULLIF(current_setting('pancake.work_id',true),'')::bigint,
    (SELECT lease_token FROM private.work_items WHERE id=NULLIF(current_setting('pancake.work_id',true),'')::bigint)
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.reconcile_edge_invocations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reconciled integer:=0;
  v_row record;
  v_error text;
  v_run uuid;
  v_status text;
  v_settled boolean;
BEGIN
  FOR v_row IN
    WITH batch AS MATERIALIZED (
      SELECT inv.* FROM public.edge_invocations inv
      WHERE inv.reconciled_at IS NULL AND inv.queued_at<now()-interval '1 minute'
      ORDER BY inv.queued_at LIMIT 500 FOR UPDATE OF inv SKIP LOCKED
    )
    SELECT batch.*,resp.status_code AS response_status,resp.error_msg,resp.timed_out,left(resp.content,500) AS content
    FROM batch LEFT JOIN net._http_response resp ON resp.id=batch.request_id
      AND resp.created>=(SELECT min(queued_at) FROM batch)-interval '1 minute'
    ORDER BY batch.queued_at
  LOOP
    v_error:=CASE
      -- pg_net can stop waiting before a long worker answers; the worker's own success is the outcome.
      WHEN v_row.worker_status='success' AND v_row.response_status IS NULL
        AND (v_row.timed_out IS TRUE OR v_row.error_msg LIKE 'Timeout of %') THEN NULL
      WHEN v_row.error_msg IS NOT NULL THEN v_row.error_msg
      WHEN v_row.timed_out IS TRUE THEN 'timed out'
      WHEN v_row.response_status NOT BETWEEN 200 AND 299
        THEN 'HTTP '||v_row.response_status||': '||COALESCE(v_row.content,'')
      ELSE NULL END;
    v_run:=v_row.sync_run_id;
    v_status:=v_row.worker_status;
    v_settled:=true;
    IF v_row.worker_started_at IS NOT NULL THEN
      IF v_row.worker_finished_at IS NULL THEN
        IF v_row.worker_started_at>=now()-interval '10 minutes' THEN
          v_settled:=false;
        ELSE
          UPDATE public.sync_runs SET status='failed',finished_at=now(),
            error='worker did not finish within 10 minutes' WHERE id=v_row.sync_run_id;
          v_status:='failed';
        END IF;
      END IF;
    ELSIF v_row.function_name='sync-player-injuries' AND v_row.response_status=404 THEN
      NULL;
    ELSIF v_row.response_status BETWEEN 200 AND 299 AND v_error IS NULL THEN
      NULL;
    ELSE
      IF v_row.invocation_key IS NOT NULL AND v_row.queued_at>=now()-interval '10 minutes' THEN
        v_settled:=false;
      ELSIF v_error IS NULL AND v_row.invocation_key IS NULL AND v_row.queued_at>=now()-interval '2 hours' THEN
        v_settled:=false;
      ELSE
        IF v_error IS NULL THEN
          v_error:=CASE WHEN v_row.invocation_key IS NULL THEN
            'no response recorded within 2 hours (request never sent or pg_net purged it)'
            ELSE 'no worker or response recorded within 10 minutes' END;
        END IF;
        INSERT INTO public.sync_runs(function_name,started_at,finished_at,status,error)
        VALUES('cron:'||v_row.function_name,v_row.queued_at,now(),'failed',v_error) RETURNING id INTO v_run;
      END IF;
    END IF;
    UPDATE public.edge_invocations SET status_code=v_row.response_status,error_message=v_error,
      sync_run_id=v_run,worker_status=v_status,reconciled_at=CASE WHEN v_settled THEN now() ELSE NULL END
      WHERE id=v_row.id AND (v_settled OR
        (status_code,error_message,sync_run_id,worker_status) IS DISTINCT FROM (v_row.response_status,v_error,v_run,v_status));
    IF v_settled THEN v_reconciled:=v_reconciled+1; END IF;
  END LOOP;
  RETURN v_reconciled;
END;
$$;

CREATE OR REPLACE FUNCTION private.projection_sync_due_work(p_now timestamptz DEFAULT now())
RETURNS TABLE(job_key text, period_key text, function_name text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH clock AS (
    SELECT (p_now AT TIME ZONE 'America/Los_Angeles')::date AS today,
      (p_now AT TIME ZONE 'America/Los_Angeles')::time AS local_time,
      extract(year FROM p_now AT TIME ZONE 'America/Los_Angeles')::integer
        +(extract(month FROM p_now AT TIME ZONE 'America/Los_Angeles')>=10)::integer AS season_year
  ), calendar AS (
    SELECT clock.*,min(game.game_time) AS first_tipoff FROM clock
    LEFT JOIN public.nba_games game ON game.game_date=clock.today AND game.season_year=clock.season_year
      AND private.lineup_game_available(game.status,game.game_status_text) AND public.is_regular_season_game_id(game.nba_game_id)
    GROUP BY today,local_time,clock.season_year
  ), periods AS (
    SELECT *,today::text||CASE WHEN p_now>=first_tipoff-interval '1 hour' THEN ':pregame' ELSE ':08' END AS period
    FROM calendar WHERE (local_time>=time '08:00' AND local_time<time '09:00' AND (first_tipoff IS NULL OR p_now<first_tipoff))
      OR p_now>=first_tipoff-interval '1 hour' AND p_now<first_tipoff
  )
  -- Sleeper's morning run waits for the 8:15 scheduler tick so its large upsert misses the
  -- 8:00 FantasyPros and injuries burst, where it hit its statement and lock timeouts.
  SELECT 'pt:sleeper-day',period,'sync-sleeper-projections' FROM periods
    WHERE (period LIKE '%:pregame' OR local_time>=time '08:15') AND EXISTS(SELECT 1 FROM public.season_weeks week WHERE week.season_year=periods.season_year
      AND periods.today BETWEEN week.week_start AND week.week_end)
  UNION ALL
  SELECT 'pt:fantasypros',period,'sync-projections' FROM periods;
$$;
