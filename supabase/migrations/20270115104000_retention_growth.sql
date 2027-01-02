-- Bounds database growth: finished forecasts expire, five growing tables gain daily cleanup, routine job
-- successes stop being logged, expired invocation months drop, and a cut retention pass continues.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE INDEX IF NOT EXISTS live_feed_audit_written_at ON private.live_feed_audit(written_at,id);

CREATE OR REPLACE FUNCTION private.retain_live_feed_audit(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.id FROM private.live_feed_audit r WHERE r.written_at<p_now-interval '30 days'
    ORDER BY r.written_at,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.live_feed_audit r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.live_feed_audit',v_count);
END;
$$;

CREATE OR REPLACE FUNCTION private.retain_player_projections(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint; v_previous text:=COALESCE(current_setting('pancake.projection_cleanup',true),'');
BEGIN
  -- Expired weeks feed no forecast, so removing them must not recompute every forecast.
  PERFORM set_config('pancake.projection_cleanup','on',true);
  WITH victims AS (
    SELECT r.id FROM public.player_projections r
    JOIN public.season_weeks w ON w.season_year=r.season_year AND w.week_number=r.week_number
    WHERE w.week_end<date_trunc('week',timezone('America/Los_Angeles',p_now))::date-7
    ORDER BY w.week_end,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM public.player_projections r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  PERFORM set_config('pancake.projection_cleanup',v_previous,true);
  RETURN jsonb_build_object('public.player_projections',v_count);
END;
$$;

CREATE OR REPLACE FUNCTION private.retain_forecast_projection_inputs(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.matchup_id,r.game_date FROM private.forecast_projection_inputs r
    WHERE r.game_date<(p_now AT TIME ZONE 'America/New_York')::date-7
    ORDER BY r.game_date,r.matchup_id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.forecast_projection_inputs r USING victims v
    WHERE r.matchup_id=v.matchup_id AND r.game_date=v.game_date;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.forecast_projection_inputs',v_count);
END;
$$;

CREATE OR REPLACE FUNCTION private.retain_forecast_season_points(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.league_id,r.season_year,r.player_id FROM private.forecast_season_points r
    WHERE NOT EXISTS(SELECT 1 FROM public.league_seasons s
        WHERE s.league_id=r.league_id AND s.season_year=r.season_year AND s.is_current)
      OR NOT EXISTS(SELECT 1 FROM public.season_weeks w WHERE w.season_year=r.season_year
        AND w.week_end>=(p_now AT TIME ZONE 'America/New_York')::date-30)
    LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.forecast_season_points r USING victims v
    WHERE r.league_id=v.league_id AND r.season_year=v.season_year AND r.player_id=v.player_id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.forecast_season_points',v_count);
END;
$$;

CREATE OR REPLACE FUNCTION private.retain_dynasty_news(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.id FROM public.dynasty_news r WHERE r.published_at<p_now-interval '90 days'
      -- The offseason publishes little, so the newest 200 stay whatever their age.
      AND r.id NOT IN (SELECT n.id FROM public.dynasty_news n ORDER BY n.published_at DESC,n.id DESC LIMIT 200)
    ORDER BY r.published_at,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM public.dynasty_news r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('public.dynasty_news',v_count);
END;
$$;

ALTER FUNCTION private.retain_live_feed_audit(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_live_feed_audit(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.retain_live_feed_audit(timestamptz) TO service_role;

ALTER FUNCTION private.retain_player_projections(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_player_projections(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.retain_player_projections(timestamptz) TO service_role;

ALTER FUNCTION private.retain_forecast_projection_inputs(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_forecast_projection_inputs(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.retain_forecast_projection_inputs(timestamptz) TO service_role;

ALTER FUNCTION private.retain_forecast_season_points(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_forecast_season_points(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.retain_forecast_season_points(timestamptz) TO service_role;

ALTER FUNCTION private.retain_dynasty_news(timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_dynasty_news(timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.retain_dynasty_news(timestamptz) TO service_role;

INSERT INTO private.retention_rules(relation_name,retention_rule,worker,run_order) VALUES
  ('public.matchup_forecasts','Expired cache: 7 days after validity and matchup end, finished matchups 7 days after matchup end; no historical forecast archive','retain_matchup_forecasts',100),
  ('private.live_feed_audit','Live-source write evidence: 30 days; game deletion cascades; 5000 rows per batch','retain_live_feed_audit',170),
  ('public.player_projections','Weeks from the previous Pacific scoring week on; 5000 rows per batch','retain_player_projections',171),
  ('private.forecast_projection_inputs','Game dates from the last 7 days on; 5000 rows per batch','retain_forecast_projection_inputs',172),
  ('private.forecast_season_points','Current league seasons until 30 days after their last week; 5000 rows per batch','retain_forecast_season_points',173),
  ('public.dynasty_news','Articles published in the last 90 days and at least the newest 200; 5000 rows per batch','retain_dynasty_news',174)
ON CONFLICT(relation_name) DO UPDATE SET retention_rule=EXCLUDED.retention_rule,worker=EXCLUDED.worker,run_order=EXCLUDED.run_order;

CREATE OR REPLACE FUNCTION private.retain_matchup_forecasts(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.matchup_id FROM public.matchup_forecasts r
    WHERE EXISTS (SELECT 1 FROM public.matchups m
        JOIN public.league_seasons s ON s.id=m.league_season_id
        JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=COALESCE(m.end_week_number,m.week_number)
        WHERE m.id=r.matchup_id AND (m.is_voided OR w.week_end<(p_now AT TIME ZONE 'America/New_York')::date-7)
          -- A finished matchup's validity never holds it: rows were once saved as valid for 100 years.
          AND (m.is_finalized OR r.valid_until<p_now-interval '7 days'))
    ORDER BY r.valid_until,r.matchup_id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM public.matchup_forecasts r USING victims v WHERE r.matchup_id=v.matchup_id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('public.matchup_forecasts',v_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_matchup_forecast(
  p_matchup_id uuid, p_revision bigint, p_claim_token uuid, p_forecast jsonb, p_valid_until timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued private.matchup_forecast_queue%ROWTYPE; forecast_league_id uuid; final_until timestamptz;
BEGIN
  SELECT league.id INTO forecast_league_id FROM public.leagues league
  JOIN public.matchups matchup ON matchup.league_id=league.id
  WHERE matchup.id=p_matchup_id FOR KEY SHARE OF league;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.matchups matchup
  WHERE matchup.id=p_matchup_id AND matchup.league_id=forecast_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO queued FROM private.matchup_forecast_queue WHERE matchup_id=p_matchup_id FOR UPDATE;
  IF NOT FOUND OR queued.claim_token IS DISTINCT FROM p_claim_token OR queued.claimed_revision IS DISTINCT FROM p_revision THEN RETURN false; END IF;
  IF queued.revision<>p_revision OR private.matchup_forecast_refresh_pending(p_matchup_id) THEN
    UPDATE private.matchup_forecast_queue SET claim_token=NULL,claimed_at=NULL,claimed_revision=NULL WHERE matchup_id=p_matchup_id;
    RETURN false;
  END IF;
  IF jsonb_typeof(p_forecast) IS DISTINCT FROM 'object' OR p_forecast->>'modelVersion' IS NULL
    OR jsonb_typeof(p_forecast->'teams') IS DISTINCT FROM 'array' OR jsonb_array_length(p_forecast->'teams')<>2 THEN
    RAISE EXCEPTION 'A complete versioned forecast is required.' USING ERRCODE='22023';
  END IF;
  -- A finished matchup's forecast stays current until retention removes it, 7 days after its last week ends.
  SELECT GREATEST((week.week_end+8)::timestamp AT TIME ZONE 'America/New_York',now()+interval '1 day') INTO final_until
  FROM public.matchups matchup JOIN public.league_seasons season ON season.id=matchup.league_season_id
  JOIN public.season_weeks week ON week.season_year=season.season_year
    AND week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
  WHERE matchup.id=p_matchup_id AND matchup.is_finalized;
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,calculated_at,valid_until)
  VALUES(p_matchup_id,forecast_league_id,p_revision,p_forecast,now(),COALESCE(final_until,
      GREATEST(LEAST(COALESCE(p_valid_until,now()+interval '1 day'),
        (queued.claimed_fingerprint->>'validUntil')::timestamptz),now()+interval '1 second')))
  ON CONFLICT(matchup_id) DO UPDATE SET input_revision=EXCLUDED.input_revision,forecast=EXCLUDED.forecast,
    calculated_at=EXCLUDED.calculated_at,valid_until=EXCLUDED.valid_until;
  UPDATE private.matchup_forecast_queue SET dirty=false,claim_token=NULL,claimed_at=NULL,claimed_revision=NULL,last_error=NULL,
    computed_fingerprint=queued.claimed_fingerprint,claimed_fingerprint=NULL,
    finalized=(SELECT is_finalized FROM public.matchups WHERE id=p_matchup_id),
    available_at=now()+interval '30 minutes'
  WHERE matchup_id=p_matchup_id;
  IF (SELECT is_finalized FROM public.matchups WHERE id=p_matchup_id) THEN
    DELETE FROM private.forecast_refresh_requests WHERE matchup_id=p_matchup_id;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION private.invalidate_forecast_inputs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_history boolean:=false; v_projection boolean:=false; v_source boolean:=false;
  v_today date:=(now() AT TIME ZONE 'America/New_York')::date;
  live_players uuid[];
BEGIN
  IF TG_TABLE_NAME='search_cache_refresh_state' THEN RETURN NULL; END IF;
  IF TG_OP='DELETE' AND TG_TABLE_NAME IN('player_projections','projection_sync_runs','fantasypros_projection_rows','sleeper_projection_rows')
    AND current_setting('pancake.projection_cleanup',true)='on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN('player_projections','fantasypros_projection_rows','sleeper_projection_rows','projection_sync_runs') THEN
    IF TG_OP='TRUNCATE' THEN v_source:=true;
    ELSIF TG_TABLE_NAME='fantasypros_projection_rows' AND TG_OP='UPDATE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
        WHERE (to_jsonb(o)-ARRAY['updated_at','created_at']) IS DISTINCT FROM (to_jsonb(n)-ARRAY['updated_at','created_at'])
          AND EXISTS(SELECT 1 FROM public.projection_sync_runs r WHERE r.id IN(o.run_id,n.run_id)
            AND r.status='success' AND r.completed_at IS NOT NULL)) INTO v_source;
    ELSIF TG_TABLE_NAME='fantasypros_projection_rows' AND TG_OP='INSERT' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_new n JOIN public.projection_sync_runs r ON r.id=n.run_id
        WHERE r.status='success' AND r.completed_at IS NOT NULL) INTO v_source;
    ELSIF TG_TABLE_NAME='fantasypros_projection_rows' AND TG_OP='DELETE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN public.projection_sync_runs r ON r.id=o.run_id
        WHERE r.status='success' AND r.completed_at IS NOT NULL) INTO v_source;
    ELSIF TG_TABLE_NAME='projection_sync_runs' AND TG_OP='UPDATE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
        WHERE (o.status='success' AND o.completed_at IS NOT NULL OR n.status='success' AND n.completed_at IS NOT NULL)
          AND (o.source,o.projection_type,o.projection_date,o.season_year,o.week_number,o.status,o.started_at,o.completed_at)
            IS DISTINCT FROM (n.source,n.projection_type,n.projection_date,n.season_year,n.week_number,n.status,n.started_at,n.completed_at)) INTO v_source;
    ELSIF TG_TABLE_NAME='projection_sync_runs' AND TG_OP='INSERT' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_new WHERE status='success' AND completed_at IS NOT NULL) INTO v_source;
    ELSIF TG_TABLE_NAME='projection_sync_runs' AND TG_OP='DELETE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_old WHERE status='success' AND completed_at IS NOT NULL) INTO v_source;
    ELSIF TG_OP='UPDATE' THEN
      SELECT EXISTS(SELECT to_jsonb(n)-ARRAY['updated_at','created_at'] FROM forecast_new n
        EXCEPT SELECT to_jsonb(o)-ARRAY['updated_at','created_at'] FROM forecast_old o) INTO v_source;
    ELSIF TG_OP='INSERT' THEN SELECT EXISTS(SELECT 1 FROM forecast_new) INTO v_source;
    ELSE SELECT EXISTS(SELECT 1 FROM forecast_old) INTO v_source;
    END IF;
    IF NOT v_source THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP='TRUNCATE' THEN
    v_history:=TG_TABLE_NAME IN('player_game_stats','nba_games');
    v_projection:=TG_TABLE_NAME<>'player_game_stats';
  ELSIF TG_TABLE_NAME='player_game_stats' THEN
    IF TG_OP='UPDATE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
        WHERE (o.game_date<v_today OR n.game_date<v_today)
          AND EXISTS(SELECT 1 FROM public.nba_games g WHERE g.id IN(o.game_id,n.game_id)
            AND g.status='Final' AND public.is_regular_season_game_id(g.nba_game_id))
          AND (to_jsonb(o)-ARRAY['updated_at','created_at','fetched_at']) IS DISTINCT FROM
            (to_jsonb(n)-ARRAY['updated_at','created_at','fetched_at'])) INTO v_history;
    ELSE
      IF TG_OP='INSERT' THEN SELECT EXISTS(SELECT 1 FROM forecast_new n JOIN public.nba_games g ON g.id=n.game_id
        WHERE n.game_date<v_today AND g.status='Final' AND public.is_regular_season_game_id(g.nba_game_id)) INTO v_history;
      ELSE SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN public.nba_games g ON g.id=o.game_id
        WHERE o.game_date<v_today AND g.status='Final' AND public.is_regular_season_game_id(g.nba_game_id)) INTO v_history;
      END IF;
    END IF;
    -- A live line can arrive before its matchup total. Wake only teams owning a changed scoring
    -- line, not every matchup in every league that received the same day's stat hint.
    IF NOT v_history THEN
      IF TG_OP='UPDATE' THEN
        SELECT array_agg(DISTINCT player) INTO live_players FROM forecast_old o JOIN forecast_new n USING(id)
          CROSS JOIN LATERAL unnest(ARRAY[o.player_id,n.player_id]) player
        WHERE GREATEST(o.game_date,n.game_date)>=v_today-1 AND
          (o.game_id,o.player_id,o.did_not_play,o.points,o.rebounds,o.assists,o.steals,o.blocks,o.turnovers,
           o.three_pointers_made,o.field_goals_made,o.field_goals_attempted,o.free_throws_made,o.free_throws_attempted,o.double_double,o.triple_double)
          IS DISTINCT FROM
          (n.game_id,n.player_id,n.did_not_play,n.points,n.rebounds,n.assists,n.steals,n.blocks,n.turnovers,
           n.three_pointers_made,n.field_goals_made,n.field_goals_attempted,n.free_throws_made,n.free_throws_attempted,n.double_double,n.triple_double);
      ELSIF TG_OP='INSERT' THEN
        SELECT array_agg(DISTINCT player_id) INTO live_players FROM forecast_new WHERE game_date>=v_today-1;
      ELSE
        SELECT array_agg(DISTINCT player_id) INTO live_players FROM forecast_old WHERE game_date>=v_today-1;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME='nba_games' AND TG_OP='UPDATE' THEN
    SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
      WHERE (o.game_date<v_today OR n.game_date<v_today)
        AND (o.status='Final' OR n.status='Final')
        AND (o.game_date,o.season_year,o.status,o.nba_game_id) IS DISTINCT FROM (n.game_date,n.season_year,n.status,n.nba_game_id))
      INTO v_history;
    SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
      WHERE (o.game_date,o.season_year,o.status,o.nba_game_id,o.home_team,o.away_team,o.game_time,o.started_at)
        IS DISTINCT FROM (n.game_date,n.season_year,n.status,n.nba_game_id,n.home_team,n.away_team,n.game_time,n.started_at)
        OR private.lineup_game_available(o.status,o.game_status_text) IS DISTINCT FROM private.lineup_game_available(n.status,n.game_status_text))
      INTO v_projection;
    IF NOT v_projection THEN
      SELECT array_agg(DISTINCT p.id) INTO live_players
      FROM forecast_old o JOIN forecast_new n USING(id)
      JOIN public.players p ON p.nba_team IN(n.home_team,n.away_team)
      WHERE n.status='InProgress' AND n.game_date>=v_today-1 AND public.is_regular_season_game_id(n.nba_game_id)
        AND private.forecast_clock_phase(GREATEST(o.live_scoreboard_elapsed_seconds,o.live_stats_elapsed_seconds))
          IS DISTINCT FROM private.forecast_clock_phase(GREATEST(n.live_scoreboard_elapsed_seconds,n.live_stats_elapsed_seconds));
    END IF;
  ELSIF TG_TABLE_NAME='players' AND TG_OP='UPDATE' THEN
    SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
      WHERE (o.nba_team,o.first_name,o.last_name,o.display_name)
        IS DISTINCT FROM (n.nba_team,n.first_name,n.last_name,n.display_name)) INTO v_projection;
  ELSIF TG_TABLE_NAME='leagues' AND TG_OP='UPDATE' THEN
    SELECT EXISTS(SELECT 1 FROM forecast_old o JOIN forecast_new n USING(id)
      WHERE o.scoring_settings IS DISTINCT FROM n.scoring_settings) INTO v_projection;
  ELSE
    IF TG_OP<>'DELETE' THEN
      SELECT EXISTS(SELECT 1 FROM forecast_new) INTO v_projection;
      IF TG_TABLE_NAME='nba_games' THEN SELECT EXISTS(SELECT 1 FROM forecast_new
        WHERE game_date<v_today AND status='Final' AND public.is_regular_season_game_id(nba_game_id)) INTO v_history; END IF;
    ELSE
      SELECT EXISTS(SELECT 1 FROM forecast_old) INTO v_projection;
      IF TG_TABLE_NAME='nba_games' THEN SELECT EXISTS(SELECT 1 FROM forecast_old
        WHERE game_date<v_today AND status='Final' AND public.is_regular_season_game_id(nba_game_id)) INTO v_history; END IF;
    END IF;
  END IF;
  UPDATE private.forecast_input_revisions SET revision=revision+1
    WHERE kind='history' AND v_history OR kind='projection' AND v_projection OR kind='source' AND v_source;
  IF v_history OR v_projection THEN
    -- The bounded input worker, not the provider write, walks the season. A change behind the
    -- cursor needs another pass even when this scope is already due.
    INSERT INTO private.forecast_refresh_requests AS request(scope,available_at) VALUES('all',now())
    ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,after_matchup_id=NULL,available_at=now()
      WHERE request.available_at>now() OR request.after_matchup_id IS NOT NULL;
  ELSIF live_players IS NOT NULL THEN
    INSERT INTO private.forecast_refresh_requests AS request(scope,league_id,matchup_id,available_at)
    SELECT DISTINCT 'matchup:'||m.id,m.league_id,m.id,now()
    FROM (
      SELECT league_season_id,member_id,NULL::integer AS week_number FROM public.roster_players WHERE player_id=ANY(live_players)
      UNION ALL
      -- A transfer or drop can separate the owner of a live line from both current rosters.
      SELECT league_season_id,member_id,week_number FROM public.weekly_lineups WHERE player_id=ANY(live_players)
        AND game_date BETWEEN v_today-1 AND v_today AND slot_type NOT IN('BE','IR')
    ) r JOIN public.league_seasons s ON s.id=r.league_season_id AND s.is_current
    JOIN public.matchups m ON m.league_season_id=s.id AND r.member_id IN(m.home_member_id,m.away_member_id)
    JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
    JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
    WHERE (r.week_number IS NULL OR r.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number))
      AND NOT m.is_finalized AND NOT m.is_voided
      AND w.week_start<=v_today AND e.week_end>=v_today-1
    ORDER BY m.id
    ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,available_at=now()
      WHERE request.available_at>now();
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_progress private.pick_refresh_league_progress%ROWTYPE; v_scope bigint; v_attempt integer; v_source text; v_selection jsonb; v_revision bigint; v_priced boolean:=false; v_band_basis text; v_saved boolean:=false; v_revision_ok boolean:=false; v_clean boolean:=true; v_cleanup boolean:=false; v_state jsonb; v_decision text;
  v_target record; v_try integer; v_orphan record; v_headers text; v_superseded boolean; v_queued bigint; v_scan_exhausted boolean:=false;
BEGIN
  -- Source barrier mutations take the publication state before any work item, matching admission/save order.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_id
    AND (item.kind IN ('pick-predictions','pick-source-completion')
      OR (item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true')))
    OR EXISTS(SELECT 1 FROM private.work_items child JOIN private.work_items owner ON owner.id=p_id
      WHERE child.lease_token=owner.lease_token AND child.id<>owner.id AND child.status='running'
        AND child.invocation_key IS NULL AND owner.invocation_key IS NOT NULL
        AND (child.kind IN ('pick-predictions','pick-source-completion')
          OR (child.kind='trade-revaluation-scan' AND child.payload->>'sourcePublication'='true'))) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  END IF;
  UPDATE private.work_items SET
    status=CASE WHEN p_error IS NULL THEN 'succeeded'
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN 'failed'
      WHEN attempts>=3 THEN 'dead' ELSE 'failed' END,
    due_at=CASE WHEN p_error IS NULL THEN due_at
      WHEN kind='pre-tipoff-policy' THEN now()+interval '5 seconds'
      ELSE now()+make_interval(secs=>least(900,60*power(2,greatest(attempts-1,0))::int)) END,
    completed_at=CASE WHEN p_error IS NULL THEN now()
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN NULL
      WHEN attempts>=3 THEN now() ELSE NULL END,
    last_error=left(p_error,4000),lease_until=NULL,lease_token=NULL
  WHERE id=p_id AND status='running' AND lease_token=p_token AND lease_until>now()
  RETURNING * INTO v_item;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_item.kind='trade-revaluation-scan' AND p_error LIKE 'trade-revaluation-scan-exhausted:%' THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),last_error=left(p_error,4000)
      WHERE id=v_item.id;
    v_item.status:='dead'; v_item.last_error:=left(p_error,4000); v_scan_exhausted:=true;
  END IF;
  IF v_item.kind='trade-revaluation-scan' AND COALESCE((v_item.payload->>'scanExhausted')::boolean,false)
    AND v_item.payload->>'scanExhaustedSeason'=v_item.payload->>'seasonId'
    AND COALESCE((v_item.payload->>'scanExhaustedAttempt')::integer,-1)=v_item.attempts
    AND v_item.payload->>'scanExhaustedLease'=p_token::text
    AND v_item.status IN ('succeeded','failed','dead') THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error=COALESCE(NULLIF(v_item.payload->>'last_error',''),'Trade revaluation scan retry capacity is exhausted')
      WHERE id=v_item.id;
    v_item.status:='dead'; v_item.last_error:=COALESCE(NULLIF(v_item.payload->>'last_error',''),'Trade revaluation scan retry capacity is exhausted');
    v_scan_exhausted:=true;
  END IF;
  IF v_scan_exhausted THEN
    INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
      VALUES('trade-revaluation-scan','failed',now(),now(),0,COALESCE(v_item.last_error,'Trade revaluation scan retry capacity is exhausted'));
    IF v_item.payload->>'sourcePublication'='true' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
      UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),
        alert_notified_at=CASE WHEN run.alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
    END IF;
  END IF;
  -- A keyed owner finishing ends its invocation: attached unkeyed children sharing its token cannot later run
  -- headerless against a lease whose owner is gone. Finish each through the ordinary failure path so it keeps
  -- the three-attempt limit and backoff, records its outcome and, when exhausted, reconciles source coverage.
  IF v_item.invocation_key IS NOT NULL AND p_token IS NOT NULL THEN
    v_headers:=current_setting('request.headers',true);
    -- The attached child no longer has a running keyed owner; authenticate its lost attempt as the lease itself,
    -- then restore request headers for the rest of the finish.
    PERFORM set_config('request.headers','',true);
    FOR v_orphan IN SELECT child.id,child.kind,child.league_id,child.payload FROM private.work_items child
      WHERE child.id<>p_id AND child.lease_token=p_token AND child.invocation_key IS NULL AND child.status='running'
      ORDER BY child.id
    LOOP
      SELECT COALESCE(v_orphan.kind='pick-predictions' AND NULLIF(v_orphan.payload->>'sourceVersion','') IS NOT NULL
        AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_orphan.payload->>'sourceVersion')
          OR (NOT (COALESCE(v_orphan.payload->>'generation','')='' AND v_orphan.league_id IS NULL)
            AND COALESCE(v_orphan.payload->>'generation','')<>private.pick_source_generation())),false) INTO v_superseded;
      UPDATE private.work_items SET payload=payload-'ownerInvocation' WHERE id=v_orphan.id;
      IF NOT v_superseded THEN
        PERFORM private.record_pick_work_outcome(v_orphan.id,0,0,0,NULL,NULL,NULL,
          'Owner finished before attached child',0,false);
      END IF;
      PERFORM private.work_finish(v_orphan.id,p_token,'Owner finished before attached child');
    END LOOP;
    PERFORM set_config('request.headers',COALESCE(v_headers,''),true);
  END IF;
  -- Supersession is classified once under the publication lock, whether the worker succeeded late or failed.
  IF v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true'
    AND ((NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
          AND state.content_sha256=v_item.payload->>'sourceVersion'
          AND COALESCE(v_item.payload->>'generation','')=private.pick_source_generation()))
      OR (NULLIF(v_item.payload->>'legacySourceVersion','') IS NOT NULL
        AND (COALESCE(v_item.payload->>'generation','') IS DISTINCT FROM private.pick_source_generation()
          OR NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_item.payload->>'legacySourceVersion')))
      OR (NULLIF(v_item.payload->>'sourceVersion','') IS NULL
        AND NULLIF(v_item.payload->>'legacySourceVersion','') IS NULL)) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication scan' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication scan';
  END IF;
  IF v_item.kind='pick-predictions' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
    AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
        AND state.content_sha256=v_item.payload->>'sourceVersion')
      OR (NOT (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL)
        AND COALESCE(v_item.payload->>'generation','')<>private.pick_source_generation())) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication generation' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication generation';
  END IF;
  IF v_item.kind IN ('pick-slot-projections','pick-predictions') AND v_item.status IN ('succeeded','dead')
    AND v_item.payload ? 'deferredContinuation'
    AND v_item.payload->>'deferredLease'=p_token::text THEN
    IF v_item.kind='pick-predictions' AND v_item.status='dead'
      AND v_item.last_error LIKE 'Superseded source publication%' THEN
      NULL;
    ELSE
      PERFORM 1 FROM private.pick_refresh_runs run
        WHERE run.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND run.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND (v_item.kind='pick-slot-projections' OR run.generation=COALESCE(v_item.payload->>'generation',''))
        FOR UPDATE;
      -- Revalidate the committed stage, cursor and publication before transferring the deferred successor.
      SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
        WHERE progress.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND progress.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND progress.generation=COALESCE(v_item.payload->>'generation','')
          AND progress.league_id=v_item.league_id FOR SHARE;
      IF NOT FOUND OR (
          (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')='history'
            AND (COALESCE(v_progress.stage,'current')<>'history'
              OR COALESCE(v_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)::text
                <> COALESCE(NULLIF(v_item.payload->'deferredContinuation'->>'historyAfter',''),
                  '00000000-0000-0000-0000-000000000000')))
          OR (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')<>'history'
            AND COALESCE(v_progress.stage,'current')='history')
          OR (v_progress.source_version IS NOT NULL
            AND v_progress.source_version IS DISTINCT FROM COALESCE(v_item.payload->'deferredContinuation'->>'sourceVersion',v_progress.source_version))
          OR COALESCE((v_item.payload->>'deferredRevision')::bigint,-1)<>COALESCE((SELECT rev.revision
            FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=v_progress.league_id),0)
          OR v_item.payload->>'deferredDigest' IS DISTINCT FROM private.pick_band_digest(v_progress.league_id)
          OR v_item.payload->>'deferredSource' IS DISTINCT FROM (SELECT state.content_sha256
            FROM private.trade_value_sync_state state WHERE state.id)
          OR (v_item.payload->'deferredCharge'->>'type'='ordinary'
            AND COALESCE((v_item.payload->'deferredCharge'->>'count')::integer,0)>1
            AND (v_progress.defer_basis IS NULL
              OR v_progress.defer_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'basis'))
          OR (v_item.payload->'deferredCharge'->>'type'='recovered'
            AND v_progress.recovery_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'previous')
          OR (v_item.payload->'deferredCharge'->>'type'='defer'
            AND (v_progress.recovery_basis IS NULL
              OR split_part(v_progress.recovery_basis,'|',1)||'|'||split_part(v_progress.recovery_basis,'|',2)||'|'||
                split_part(v_progress.recovery_basis,'|',3)
                IS DISTINCT FROM
                split_part(v_item.payload->'deferredCharge'->>'stored','|',1)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',2)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',3)
              OR COALESCE(NULLIF(split_part(v_progress.recovery_basis,'|',4),'')::integer,0)+1
                <> COALESCE(NULLIF(split_part(v_item.payload->'deferredCharge'->>'stored','|',4),'')::integer,0)))
        ) THEN
        NULL;
      ELSE
        v_queued:=private.pick_work_enqueue(v_item.kind,v_item.payload->>'deferredKey',
          COALESCE((v_item.payload->>'deferredDue')::timestamptz,now()),
          v_item.payload->'deferredContinuation',v_item.league_id,v_item.id);
      END IF;
      IF v_queued IS NOT NULL AND v_queued<>v_item.id AND v_item.payload ? 'deferredCharge' THEN
        IF v_item.payload->'deferredCharge'->>'type'='recovered' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_attempts=(v_item.payload->'deferredCharge'->>'attempt')::int,
            recovery_revision=(v_item.payload->'deferredCharge'->>'revision')::bigint,
            recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='defer' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='ordinary' THEN
          UPDATE private.pick_refresh_league_progress SET defer_stage=v_item.payload->'deferredCharge'->>'stage',
            defer_cursor=(v_item.payload->'deferredCharge'->>'cursor')::uuid,
            defer_count=(v_item.payload->'deferredCharge'->>'count')::int,
            defer_until=(v_item.payload->'deferredCharge'->>'until')::timestamptz,defer_exhausted=false,
            defer_basis=v_item.payload->'deferredCharge'->>'basis',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        END IF;
      END IF;
      IF v_queued IS NULL THEN
        UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
          WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
            AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
            AND (v_item.kind='pick-slot-projections' OR generation=COALESCE(v_item.payload->>'generation',''));
      END IF;
    END IF;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NOT NULL THEN
    -- One shared completion rule: requeue this league through the effective basis when evidence is missing or stale,
    -- then close the day only after finished admission and a bounded reconciliation page proves every league complete.
    PERFORM private.pick_schedule_recheck('daily',v_item.payload->>'day','',v_item.league_id);
    IF EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily'
        AND run.revision=v_item.payload->>'day' AND run.scan_complete)
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=v_item.payload->>'day') THEN
      IF private.pick_reconcile_page('daily',v_item.payload->>'day','',32) THEN
        UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
          WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
            AND run.scan_complete AND run.completed_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
              AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=run.revision);
      END IF;
    END IF;
  END IF;
  IF v_item.kind='pick-predictions' THEN
    v_source:=v_item.payload->>'sourceVersion';
    IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL AND v_source IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=v_source
        AND run.generation=COALESCE(v_item.payload->>'generation','')) THEN
      INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(v_item.league_id,0)
        ON CONFLICT(league_id) DO NOTHING;
      SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
        WHERE league_id=v_item.league_id FOR UPDATE;
      v_state:=private.pick_league_state('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id);
      v_decision:=CASE WHEN v_state->>'state'='done' THEN
          CASE WHEN (v_state->>'total')::int=0 THEN 'ineligible' ELSE 'priced' END
        ELSE 'unresolved' END;
      INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,eligibility,
        eligibility_revision,unsupported,verified_at)
      VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,true,v_decision,
        v_revision::text,v_revision,(v_state->>'state')='unsupported',now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true,decision=EXCLUDED.decision,
        eligibility=EXCLUDED.eligibility,eligibility_revision=EXCLUDED.eligibility_revision,
        unsupported=EXCLUDED.unsupported,verified_at=now(),updated_at=now(),
        recovery_attempts=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_attempts ELSE 0 END,
        recovery_basis=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_basis
          WHEN pick_refresh_league_progress.recovery_basis IS NOT NULL
          THEN split_part(pick_refresh_league_progress.recovery_basis,'|',1)||'|'||
            split_part(pick_refresh_league_progress.recovery_basis,'|',2)||'|0'
          ELSE NULL END;
    END IF;
    IF v_item.league_id IS NULL AND v_item.status='dead' THEN
      UPDATE private.pick_refresh_runs run SET
        coordinator_failures=run.coordinator_failures+1,
        coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
        alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN 'coordinator-exhausted' ELSE run.alert_state END,
        alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN now() ELSE run.alerted_at END,
        alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=COALESCE(v_source,'') AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.scan_complete=false AND run.rearmed_at IS NULL AND run.coordinator_failures<3;
    END IF;
    IF v_source IS NOT NULL AND v_item.status IN ('succeeded','dead') THEN
      PERFORM private.release_pick_prediction_refresh(v_source,false,v_item.id);
    END IF;
  END IF;
  IF NOT v_scan_exhausted AND v_item.status IN ('succeeded','dead') AND v_item.kind='trade-revaluation-scan'
    AND v_item.payload->>'sourcePublication'='true'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    IF v_item.status='succeeded' AND NULLIF(v_item.payload->>'nextSeason','') IS NOT NULL
      AND (NOT EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=(v_item.payload->>'nextSeason')::uuid
          AND trade.status IN ('pending','accepted'))
        OR EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
          WHERE scans.league_season_id=(v_item.payload->>'nextSeason')::uuid
            AND scans.next_change_at>now()
            AND scans.source_version=private.trade_revaluation_source_version((v_item.payload->>'nextSeason')::uuid)
            AND scans.model_version IS NOT DISTINCT FROM NULLIF(v_item.payload->>'scanModel','')))
      AND NOT EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='trade-revaluation-scan'
        AND other.id<>v_item.id AND other.payload->>'sourcePublication'='true'
        AND other.payload->>'sourceVersion'=v_item.payload->>'sourceVersion'
        AND COALESCE(other.payload->>'generation','')=COALESCE(v_item.payload->>'generation','')
        AND other.payload->>'seasonId'=v_item.payload->>'seasonId'
        AND other.status IN ('pending','running','failed')) THEN
      UPDATE private.pick_refresh_runs run SET
        downstream_cursor=(v_item.payload->>'nextSeason')::uuid,
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
        updated_at=now(),last_progress_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND (run.downstream_cursor IS NULL OR (v_item.payload->>'nextSeason')::uuid>=run.downstream_cursor);
    END IF;
    PERFORM private.continue_pick_source_completion(v_item.payload->>'sourceVersion',v_item.id);
  END IF;
  IF v_item.kind='pick-source-completion' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
        AND run.generation=COALESCE(v_item.payload->>'generation','')
        AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
  END IF;
  IF v_item.status='dead' AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NULL THEN
    UPDATE private.pick_refresh_runs run SET
      coordinator_failures=run.coordinator_failures+1,
      coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
      alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN 'coordinator-exhausted' ELSE run.alert_state END,
      alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN now() ELSE run.alerted_at END,
      alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN NULL ELSE run.alert_notified_at END,
      updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
        AND run.completed_at IS NULL AND run.coordinator_failures<3;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' THEN
    PERFORM private.flush_pick_refresh_recheck('daily',v_item.payload->>'day','');
  ELSIF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-predictions'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    PERFORM private.flush_pick_refresh_recheck('source',v_item.payload->>'sourceVersion',
      COALESCE(v_item.payload->>'generation',''));
  END IF;
  -- A refused coordinator wakeup leaves coordinator_retry_pending set; drain any open run whose space returned.
  IF v_item.status IN ('succeeded','dead') AND v_item.kind IN ('pick-slot-projections','pick-predictions') THEN
    -- Drain pending retry turns in a bounded nonblocking group without waiting on runs held elsewhere.
    PERFORM private.drain_pick_refresh_recheck(4);
  END IF;
  IF v_item.kind='trade-estimate' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'reanalysisVersion','') IS NOT NULL THEN
    -- Terminal expiry or attempt exhaustion must not strand later missing trades when the worker never reached its
    -- enqueue step; queue the bounded successor and surface total exhaustion durably.
    v_queued:=public.queue_trade_estimate_reanalysis(
      COALESCE(NULLIF(v_item.payload->>'runVersion',''),'onenumber-trade-curve-v6'),v_item.id);
    IF v_queued<0 THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('trade-estimate-reanalysis','failed',now(),now(),0,
          'trade-reanalysis-exhausted: all missing targets retain terminal recovery identities');
    END IF;
  END IF;
  -- Only failures are kept as events: routine successes would fill the two-year log.
  IF v_item.status='dead' THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.dead',
      v_item.kind||CASE WHEN v_item.last_error LIKE 'Superseded source publication%' THEN ' superseded'
        ELSE ' failed after '||v_item.attempts||' attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,
        'error',COALESCE(p_error,v_item.last_error)));
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION private.drop_expired_invocation_partitions(p_now timestamptz DEFAULT now())
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE keep_ids bigint[]; part record; eligible boolean; removed bigint:=0; counted bigint; month_offset integer; kept jsonb;
BEGIN
  FOR month_offset IN 0..2 LOOP
    PERFORM private.ensure_log_partition('public.edge_invocations',((p_now AT TIME ZONE 'UTC')::date+make_interval(months=>month_offset))::date);
  END LOOP;
  SELECT array_agg(latest.id) INTO keep_ids FROM (
    (SELECT DISTINCT ON (function_name) id FROM public.edge_invocations
      WHERE status_code BETWEEN 200 AND 299 AND error_message IS NULL AND worker_status IS DISTINCT FROM 'failed'
        AND reconciled_at IS NOT NULL AND (worker_started_at IS NULL OR worker_finished_at IS NOT NULL)
        AND worker_status IS DISTINCT FROM 'running'
      ORDER BY function_name,queued_at DESC,id DESC)
    UNION ALL
    (SELECT DISTINCT ON (function_name) id FROM public.edge_invocations
      WHERE (status_code IS NULL OR status_code NOT BETWEEN 200 AND 299 OR error_message IS NOT NULL OR worker_status='failed')
        AND reconciled_at IS NOT NULL AND (worker_started_at IS NULL OR worker_finished_at IS NOT NULL OR worker_status='failed')
        AND worker_status IS DISTINCT FROM 'running'
      ORDER BY function_name,queued_at DESC,id DESC)
  ) latest;
  FOR part IN SELECT partition_table FROM private.log_partitions
    WHERE parent_table='public.edge_invocations'::regclass AND upper_bound::timestamp AT TIME ZONE 'UTC'<=p_now-interval '30 days'
    ORDER BY lower_bound LIMIT 12 LOOP
    EXECUTE format($query$
      SELECT NOT EXISTS(SELECT FROM %s row WHERE row.id<>ALL($2) AND NOT coalesce(
        (row.status_code BETWEEN 200 AND 299 AND row.error_message IS NULL AND row.worker_status IS DISTINCT FROM 'failed'
          AND row.reconciled_at<$1-interval '7 days' AND (row.worker_started_at IS NULL OR row.worker_finished_at IS NOT NULL)
          AND row.worker_status IS DISTINCT FROM 'running')
        OR ((row.status_code IS NULL OR row.status_code NOT BETWEEN 200 AND 299 OR row.error_message IS NOT NULL OR row.worker_status='failed')
          AND row.reconciled_at<$1-interval '30 days' AND (row.worker_started_at IS NULL OR row.worker_finished_at IS NOT NULL OR row.worker_status='failed')
          AND row.worker_status IS DISTINCT FROM 'running'),false))
    $query$,part.partition_table) INTO eligible USING p_now,coalesce(keep_ids,'{}'::bigint[]);
    IF NOT eligible THEN CONTINUE; END IF;
    -- The newest outcomes are carried over, not left to hold their whole month: once the month is gone
    -- the parent routes them to the default partition.
    EXECUTE format('SELECT jsonb_agg(to_jsonb(row)) FROM %s row WHERE row.id=ANY($1)',part.partition_table)
      INTO kept USING coalesce(keep_ids,'{}'::bigint[]);
    EXECUTE format('SELECT count(*) FROM %s',part.partition_table) INTO counted;
    DELETE FROM private.retention_status WHERE relation_name=part.partition_table::text;
    DELETE FROM private.retention_rules WHERE relation_name=part.partition_table::text;
    EXECUTE format('DROP TABLE %s',part.partition_table);
    DELETE FROM private.log_partitions WHERE partition_table=part.partition_table;
    IF kept IS NOT NULL THEN
      INSERT INTO public.edge_invocations OVERRIDING SYSTEM VALUE
        SELECT * FROM jsonb_populate_recordset(NULL::public.edge_invocations,kept);
    END IF;
    removed:=removed+counted-coalesce(jsonb_array_length(kept),0);
  END LOOP;
  RETURN removed;
END;
$$;

CREATE OR REPLACE FUNCTION private.run_retention(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE
  v_rule record; v_entry record; v_counts jsonb; v_result jsonb:='{}'::jsonb;
  v_started timestamptz:=clock_timestamp(); v_error text; v_cut boolean:=false;
BEGIN
  IF p_now IS NULL THEN RAISE EXCEPTION 'A retention time is required.' USING ERRCODE='22023'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.run_retention',0)) THEN
    RETURN jsonb_build_object('busy',true);
  END IF;
  FOR v_rule IN SELECT rules.* FROM private.retention_rules rules
    LEFT JOIN private.retention_status status USING(relation_name)
    WHERE rules.worker IS NOT NULL
    ORDER BY status.last_checked_at NULLS FIRST,rules.run_order,rules.relation_name
  LOOP
    v_cut:=clock_timestamp()-v_started>=interval '2 seconds';
    EXIT WHEN v_cut;
    BEGIN
      EXECUTE format('SELECT private.%I($1)',v_rule.worker) INTO v_counts USING p_now;
      FOR v_entry IN SELECT key,value::bigint AS removed FROM jsonb_each_text(v_counts) LOOP
        INSERT INTO private.retention_status AS state(relation_name,last_checked_at,last_pruned_at,rows_pruned,last_rows_pruned,last_error)
        VALUES(v_entry.key,p_now,CASE WHEN v_entry.removed>0 THEN p_now END,v_entry.removed,v_entry.removed,NULL)
        ON CONFLICT(relation_name) DO UPDATE SET last_checked_at=p_now,
          last_pruned_at=COALESCE(EXCLUDED.last_pruned_at,state.last_pruned_at),
          rows_pruned=state.rows_pruned+EXCLUDED.rows_pruned,last_rows_pruned=EXCLUDED.last_rows_pruned,last_error=NULL;
      END LOOP;
      v_result:=v_result||v_counts;
    EXCEPTION WHEN OTHERS OR query_canceled THEN
      v_error:=left(SQLSTATE||': '||SQLERRM,1000);
      INSERT INTO private.retention_status AS state(relation_name,last_checked_at,last_error)
      VALUES(v_rule.relation_name,p_now,v_error)
      ON CONFLICT(relation_name) DO UPDATE SET last_checked_at=p_now,last_error=EXCLUDED.last_error;
      v_result:=v_result||jsonb_build_object(v_rule.relation_name,jsonb_build_object('error',v_error));
      v_cut:=SQLSTATE='57014';
      EXIT WHEN v_cut;
    END;
  END LOOP;
  -- A cut pass continues in one queued follow-up while a worker is still unchecked since the last daily pass;
  -- once every worker is checked, follow-ups stop.
  IF v_cut AND EXISTS(SELECT 1 FROM private.retention_rules rules
      LEFT JOIN private.retention_status status USING(relation_name)
      WHERE rules.worker IS NOT NULL
        AND COALESCE(status.last_checked_at,'-infinity')<p_now-interval '12 hours')
    AND NOT EXISTS(SELECT 1 FROM private.work_items r WHERE r.kind='retention-prune'
      AND r.status IN ('pending','failed') AND r.payload->>'followup'='true') THEN
    PERFORM private.work_enqueue('retention-prune','retention-followup:'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),
      clock_timestamp()+interval '10 minutes',jsonb_build_object('followup',true,'queuedAt',clock_timestamp()));
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION private.emit_league_resource_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_rows text; v_details text; v_change record;
BEGIN
  IF TG_OP='DELETE' AND TG_TABLE_NAME IN ('player_projections','projection_sync_runs','fantasypros_projection_rows','sleeper_projection_rows')
    AND current_setting('pancake.projection_cleanup',true)='on' THEN RETURN NULL; END IF;
  IF TG_OP='INSERT' THEN v_rows := 'SELECT * FROM resource_new_rows';
  ELSIF TG_OP='DELETE' THEN v_rows := 'SELECT * FROM resource_old_rows';
  ELSE
    v_rows := $rows$SELECT n.* FROM resource_new_rows n JOIN resource_old_rows o USING(id)
      WHERE (to_jsonb(n)-ARRAY['updated_at','fetched_at','last_modified']) IS DISTINCT FROM (to_jsonb(o)-ARRAY['updated_at','fetched_at','last_modified'])
      UNION ALL SELECT o.* FROM resource_old_rows o JOIN resource_new_rows n USING(id)
      WHERE (to_jsonb(n)-ARRAY['updated_at','fetched_at','last_modified']) IS DISTINCT FROM (to_jsonb(o)-ARRAY['updated_at','fetched_at','last_modified'])$rows$;
  END IF;
  CASE TG_TABLE_NAME
    WHEN 'leagues' THEN
      IF TG_OP='UPDATE' THEN
        v_rows := $rows$SELECT n.* FROM resource_new_rows n JOIN resource_old_rows o USING(id)
          WHERE n.scoring_settings IS DISTINCT FROM o.scoring_settings$rows$;
      END IF;
      v_details := $details$SELECT league.id AS league_id,
        CASE WHEN season.id IS NOT NULL THEN jsonb_build_object('resource','scoring','season_id',season.id) END AS detail
        FROM changed league LEFT JOIN public.league_seasons season ON season.league_id=league.id$details$;
    WHEN 'search_cache_refresh_state' THEN
      v_details := $details$SELECT league.id AS league_id,
        CASE WHEN season.id IS NOT NULL THEN jsonb_build_object('resource','averages','season_id',season.id) END AS detail
        FROM public.leagues league LEFT JOIN public.league_seasons season ON season.league_id=league.id
        WHERE EXISTS (SELECT 1 FROM changed WHERE source_revision IS NOT NULL AND refreshed_at IS NOT NULL)$details$;
    WHEN 'player_projections' THEN
      v_details := $details$SELECT season.league_id,
        jsonb_build_object('resource','projections','season_id',season.id) AS detail
        FROM changed projection JOIN public.league_seasons season ON season.season_year=projection.season_year$details$;
    WHEN 'sleeper_projection_rows' THEN
      v_details := $details$SELECT season.league_id,
        jsonb_build_object('resource','projections','season_id',season.id) AS detail
        FROM changed projection JOIN public.league_seasons season ON season.season_year=projection.season_year
        WHERE projection.game_date>=date_trunc('week',timezone('America/Los_Angeles',now()))::date$details$;
    WHEN 'projection_sync_runs' THEN
      v_details := $details$SELECT season.league_id,
        jsonb_build_object('resource','projections','season_id',season.id) AS detail
        FROM changed run JOIN public.league_seasons season ON run.season_year IS NULL OR season.season_year=run.season_year
        WHERE run.source='fantasypros' AND run.status IN ('success','failed','skipped') AND run.completed_at IS NOT NULL$details$;
    WHEN 'fantasypros_projection_rows' THEN
      v_details := $details$SELECT season.league_id,
        jsonb_build_object('resource','projections','season_id',season.id) AS detail
        FROM changed projection JOIN public.projection_sync_runs run ON run.id=projection.run_id
        JOIN public.league_seasons season ON COALESCE(projection.season_year,run.season_year) IS NULL
          OR season.season_year=COALESCE(projection.season_year,run.season_year)
        WHERE run.status='success' AND run.completed_at IS NOT NULL$details$;
    ELSE RAISE EXCEPTION 'Unsupported league resource source';
  END CASE;
  FOR v_change IN EXECUTE format($query$
    WITH changed AS (%s),details AS (%s),distinct_details AS (
      SELECT DISTINCT details.league_id,details.detail FROM details
      JOIN public.leagues league ON league.id=details.league_id AND league.deleted_at IS NULL
    ) SELECT league_id,CASE WHEN count(*)<=16 AND bool_and(detail IS NOT NULL)
        THEN jsonb_agg(detail ORDER BY detail::text) END AS details
      FROM distinct_details GROUP BY league_id ORDER BY league_id
  $query$,v_rows,v_details) LOOP
    INSERT INTO public.league_change_hints AS stored(league_id,topic,revision,scopes,details)
      VALUES(v_change.league_id,'resources',1,NULL,v_change.details)
    ON CONFLICT(league_id,topic) DO UPDATE SET revision=stored.revision+1,
      scopes=NULL,details=EXCLUDED.details,updated_at=clock_timestamp();
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.league_version_capture()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE changed_sql text; leagues_sql text; affected record;
  ignored text[] := ARRAY['updated_at','set_at'];
  home_changes jsonb; home_changed boolean; forecast_ids jsonb;
BEGIN
  IF TG_OP='DELETE' AND TG_TABLE_NAME IN ('player_projections','projection_sync_runs','fantasypros_projection_rows','sleeper_projection_rows')
    AND current_setting('pancake.projection_cleanup',true)='on' THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME IN ('standings_current','matchup_totals','player_season_averages','trade_value_cache') THEN
    ignored := ignored||ARRAY['version','refreshed_at'];
  END IF;
  IF TG_TABLE_NAME='matchup_forecasts' THEN ignored:=ignored||ARRAY['calculated_at','valid_until','input_revision']; END IF;
  IF TG_TABLE_NAME='profiles' THEN ignored := ignored||ARRAY['push_token','push_token_revocation_hash']; END IF;
  IF TG_TABLE_NAME='nba_games' THEN
    ignored := ignored||ARRAY['live_stats_elapsed_seconds','live_scoreboard_elapsed_seconds','stats_synced_at'];
  END IF;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM version_new_rows) THEN RETURN NULL; END IF;
  ELSIF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM version_old_rows) THEN RETURN NULL; END IF;
  ELSIF NOT EXISTS(
      (SELECT to_jsonb(n)-ignored FROM version_new_rows n EXCEPT SELECT to_jsonb(o)-ignored FROM version_old_rows o)
      UNION ALL
      (SELECT to_jsonb(o)-ignored FROM version_old_rows o EXCEPT SELECT to_jsonb(n)-ignored FROM version_new_rows n)) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='matchup_forecasts' THEN
    IF TG_OP='INSERT' THEN SELECT COALESCE(jsonb_agg(matchup_id),'[]') INTO forecast_ids FROM version_new_rows;
    ELSIF TG_OP='DELETE' THEN SELECT COALESCE(jsonb_agg(matchup_id),'[]') INTO forecast_ids FROM version_old_rows;
    ELSE SELECT COALESCE(jsonb_agg(matchup_id),'[]') INTO forecast_ids FROM (
      SELECT matchup_id FROM version_new_rows UNION SELECT matchup_id FROM version_old_rows) changed;
    END IF;
    SELECT COALESCE(jsonb_agg(DISTINCT value),'[]') INTO forecast_ids
      FROM jsonb_array_elements(COALESCE(NULLIF(current_setting('pancake.forecast_changes',true),'')::jsonb,'[]')||forecast_ids);
    PERFORM set_config('pancake.forecast_changes',forecast_ids::text,true);
  END IF;
  IF TG_TABLE_NAME='standings_current' THEN
    IF TG_OP='INSERT' THEN
      SELECT EXISTS(SELECT 1 FROM version_new_rows WHERE COALESCE(wins,0)<>0 OR COALESCE(losses,0)<>0) INTO home_changed;
    ELSIF TG_OP='DELETE' THEN
      SELECT EXISTS(SELECT 1 FROM version_old_rows WHERE COALESCE(wins,0)<>0 OR COALESCE(losses,0)<>0) INTO home_changed;
    ELSE
      SELECT EXISTS(
        (SELECT jsonb_build_array(n.member_id,n.league_season_id,n.wins,n.losses) FROM version_new_rows n
          EXCEPT SELECT jsonb_build_array(o.member_id,o.league_season_id,o.wins,o.losses) FROM version_old_rows o)
        UNION ALL
        (SELECT jsonb_build_array(o.member_id,o.league_season_id,o.wins,o.losses) FROM version_old_rows o
          EXCEPT SELECT jsonb_build_array(n.member_id,n.league_season_id,n.wins,n.losses) FROM version_new_rows n)
      ) INTO home_changed;
    END IF;
    home_changes:=COALESCE(NULLIF(current_setting('pancake.home_changes',true),'')::jsonb,'{}'::jsonb);
    PERFORM set_config('pancake.home_changes',jsonb_set(home_changes,ARRAY[TG_TABLE_NAME],
      to_jsonb(COALESCE((home_changes->>TG_TABLE_NAME)::boolean,false) OR home_changed))::text,true);
  END IF;
  IF TG_OP='INSERT' THEN changed_sql := 'SELECT to_jsonb(n) AS data FROM version_new_rows n';
  ELSIF TG_OP='DELETE' THEN changed_sql := 'SELECT to_jsonb(o) AS data FROM version_old_rows o';
  ELSE
    changed_sql := format($rows$
      (SELECT to_jsonb(n)-%L::text[] AS data FROM version_new_rows n
       EXCEPT SELECT to_jsonb(o)-%L::text[] FROM version_old_rows o)
      UNION ALL
      (SELECT to_jsonb(o)-%L::text[] FROM version_old_rows o
       EXCEPT SELECT to_jsonb(n)-%L::text[] FROM version_new_rows n)
    $rows$,ignored,ignored,ignored,ignored);
  END IF;
  CASE TG_ARGV[1]
    WHEN 'league' THEN leagues_sql := 'SELECT (data->>''league_id'')::uuid AS league_id FROM changed';
    WHEN 'user' THEN leagues_sql := 'SELECT member.league_id FROM changed JOIN public.league_members member ON member.user_id=COALESCE((data->>''user_id'')::uuid,(data->>''id'')::uuid)';
    WHEN 'self' THEN leagues_sql := 'SELECT (data->>''id'')::uuid AS league_id FROM changed';
    WHEN 'draft' THEN leagues_sql := 'SELECT draft.league_id FROM changed JOIN public.drafts draft ON draft.id=(data->>''draft_id'')::uuid';
    WHEN 'trade' THEN leagues_sql := 'SELECT trade.league_id FROM changed JOIN public.trades trade ON trade.id=(data->>''trade_id'')::uuid';
    WHEN 'season' THEN leagues_sql := 'SELECT season.league_id FROM (SELECT DISTINCT (data->>''season_year'')::integer AS season_year FROM changed) changed_season JOIN public.league_seasons season ON season.season_year=changed_season.season_year';
    WHEN 'global' THEN leagues_sql := 'SELECT league.id AS league_id FROM public.leagues league WHERE league.deleted_at IS NULL AND EXISTS(SELECT 1 FROM changed)';
    ELSE RAISE EXCEPTION 'Unsupported league version source: %',TG_TABLE_NAME;
  END CASE;
  FOR affected IN EXECUTE format('WITH changed AS (%s) SELECT DISTINCT league_id FROM (%s) affected WHERE league_id IS NOT NULL ORDER BY league_id',changed_sql,leagues_sql) LOOP
    PERFORM private.league_version_enqueue(affected.league_id,TG_ARGV[0],TG_TABLE_NAME);
  END LOOP;
  RETURN NULL;
END;
$$;

COMMIT;
