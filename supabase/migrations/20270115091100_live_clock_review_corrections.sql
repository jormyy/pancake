SET lock_timeout = '5s';
SET statement_timeout = '2min';

CREATE OR REPLACE FUNCTION public.save_live_scoreboard_atomic(
  p_game_id uuid, p_provider_game_id text, p_status text, p_home_score int, p_away_score int,
  p_status_text text, p_elapsed_seconds numeric
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_game public.nba_games%ROWTYPE; v_year integer; v_changed integer; v_elapsed numeric;
BEGIN
  IF p_status NOT IN ('Scheduled','InProgress','Final') OR p_status IS NULL
    OR p_home_score IS NULL OR p_away_score IS NULL OR p_home_score<0 OR p_away_score<0
    OR (p_status<>'Final' AND (p_elapsed_seconds IS NULL OR p_elapsed_seconds<0 OR p_elapsed_seconds='NaN'::numeric)) THEN
    RAISE EXCEPTION 'Valid scoreboard progress and scores are required.' USING ERRCODE='22023';
  END IF;
  SELECT season_year INTO v_year FROM public.nba_games WHERE id=p_game_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NBA game not found.' USING ERRCODE='P0002'; END IF;
  PERFORM private.lock_nba_source(v_year);
  SELECT * INTO v_game FROM public.nba_games WHERE id=p_game_id FOR UPDATE;
  IF v_game.season_year IS DISTINCT FROM v_year OR v_game.nba_game_id IS DISTINCT FROM p_provider_game_id THEN
    RAISE EXCEPTION 'Game inputs changed. Retry.' USING ERRCODE='PT409';
  END IF;
  IF current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text
    AND EXISTS(SELECT 1 FROM private.live_feed_state WHERE game_id=p_game_id AND scoreboard_source='espn')
    AND v_game.live_scoreboard_elapsed_seconds>=p_elapsed_seconds AND p_status<>'Final' THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM private.game_stat_revisions WHERE game_id=p_game_id)
    AND current_setting('app.verified_stats_game',true) IS DISTINCT FROM p_game_id::text THEN
    RAISE EXCEPTION 'A versioned snapshot is required for verified game data.' USING ERRCODE='PT409';
  END IF;
  IF p_status='Final' AND current_setting('app.verified_stats_game',true)=p_game_id::text THEN
    PERFORM private.reconcile_espn_live_stats(p_game_id);
  END IF;
  IF p_status<>'Final' AND (v_game.status='Final' OR ((current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text OR current_setting('app.live_feed_scoreboard_correction',true) IS DISTINCT FROM p_game_id::text) AND v_game.live_scoreboard_elapsed_seconds>p_elapsed_seconds)
    OR (v_game.status='InProgress' AND p_status='Scheduled')) THEN RETURN false; END IF;
  -- Keep live progress monotonic so repeated review clock resets cannot ratchet backward past the bound.
  v_elapsed := CASE WHEN p_status='Final' THEN p_elapsed_seconds
    ELSE GREATEST(coalesce(v_game.live_scoreboard_elapsed_seconds,p_elapsed_seconds),p_elapsed_seconds) END;
  UPDATE public.nba_games SET status=p_status,home_score=p_home_score,away_score=p_away_score,
    game_status_text=CASE WHEN NOT private.lineup_game_available(v_game.status,v_game.game_status_text)
      AND p_status='Scheduled' AND private.lineup_game_available(p_status,p_status_text)
      THEN v_game.game_status_text ELSE p_status_text END,live_scoreboard_elapsed_seconds=v_elapsed,updated_at=clock_timestamp()
    WHERE id=p_game_id AND ROW(status,home_score,away_score,game_status_text,live_scoreboard_elapsed_seconds)
      IS DISTINCT FROM ROW(p_status,p_home_score,p_away_score,
        CASE WHEN NOT private.lineup_game_available(v_game.status,v_game.game_status_text)
          AND p_status='Scheduled' AND private.lineup_game_available(p_status,p_status_text)
          THEN v_game.game_status_text ELSE p_status_text END,v_elapsed);
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed>0 AND p_status<>'Final' AND current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text THEN
    INSERT INTO private.live_feed_audit(game_id,source,source_updated_at,elapsed_seconds,stat_rows_changed,scoreboard_changed)
      VALUES(p_game_id,'nba',NULL,p_elapsed_seconds,0,true);
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_live_game_stats_atomic(
  p_game_id uuid, p_provider_game_id text, p_stats jsonb, p_elapsed_seconds numeric
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_game public.nba_games%ROWTYPE; v_year integer; v_changed integer; v_elapsed numeric;
BEGIN
  IF p_elapsed_seconds IS NULL OR p_elapsed_seconds<0 OR p_elapsed_seconds='NaN'::numeric THEN
    RAISE EXCEPTION 'Live game progress is required.' USING ERRCODE='22023';
  END IF;
  SELECT season_year INTO v_year FROM public.nba_games WHERE id=p_game_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NBA game not found.' USING ERRCODE='P0002'; END IF;
  PERFORM private.lock_nba_source(v_year);
  SELECT * INTO v_game FROM public.nba_games WHERE id=p_game_id FOR UPDATE;
  IF v_game.season_year IS DISTINCT FROM v_year OR v_game.nba_game_id IS DISTINCT FROM p_provider_game_id THEN
    RAISE EXCEPTION 'Game inputs changed. Retry.' USING ERRCODE='PT409';
  END IF;
  IF current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text
    AND EXISTS(SELECT 1 FROM private.live_feed_state WHERE game_id=p_game_id AND stats_source='espn')
    AND v_game.live_stats_elapsed_seconds>=p_elapsed_seconds THEN RETURN 0; END IF;
  IF v_game.status='Final' OR ((current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text OR current_setting('app.live_feed_stats_correction',true) IS DISTINCT FROM p_game_id::text) AND v_game.live_stats_elapsed_seconds>p_elapsed_seconds) THEN RETURN 0; END IF;
  v_changed := public.save_game_stats_atomic(p_game_id,p_provider_game_id,p_stats,false);
  IF current_setting('app.live_feed_game',true) IS DISTINCT FROM p_game_id::text THEN
    -- An unversioned write cannot inherit the previous provider's player attribution.
    UPDATE private.live_feed_state SET stats_player_ids=NULL, on_court_player_ids=NULL, nba_player_ids=ARRAY(
      SELECT DISTINCT player FROM unnest(nba_player_ids||private.live_nba_witnesses(p_stats)) player ORDER BY player),
      espn_only_player_ids=ARRAY(SELECT player FROM unnest(espn_only_player_ids) player
        WHERE NOT player=ANY(private.live_nba_witnesses(p_stats)))
      WHERE game_id=p_game_id AND players_initialized
        AND (stats_player_ids IS NOT NULL OR NOT private.live_nba_witnesses(p_stats)<@nba_player_ids OR private.live_nba_witnesses(p_stats)&&espn_only_player_ids);
    IF v_changed>0 THEN
      INSERT INTO private.live_feed_audit(game_id,source,source_updated_at,elapsed_seconds,stat_rows_changed,scoreboard_changed)
        VALUES(p_game_id,'nba',NULL,p_elapsed_seconds,v_changed,false);
    END IF;
  END IF;
  -- Keep live progress monotonic so repeated review clock resets cannot ratchet backward past the bound.
  v_elapsed := GREATEST(coalesce(v_game.live_stats_elapsed_seconds,p_elapsed_seconds),p_elapsed_seconds);
  UPDATE public.nba_games SET live_stats_elapsed_seconds=v_elapsed WHERE id=p_game_id AND live_stats_elapsed_seconds IS DISTINCT FROM v_elapsed;
  RETURN v_changed;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_live_feed_snapshot_atomic(p_game_id uuid, p_provider_game_id text, p_snapshot jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_game public.nba_games%ROWTYPE;
  v_state private.live_feed_state%ROWTYPE;
  v_year integer;
  v_source text := p_snapshot->>'source';
  v_time timestamptz := (p_snapshot->>'source_updated_at')::timestamptz;
  v_elapsed numeric := (p_snapshot->>'elapsed_seconds')::numeric;
  v_changed integer := 0;
  v_scoreboard_changed boolean := false;
  v_scoreboard_rollback boolean := false;
  v_stats_rollback boolean := false;
  v_next_scoreboard_elapsed numeric;
  v_nba_players uuid[];
  v_espn_players uuid[];
  v_players uuid[];
  v_on_court uuid[];
  v_previous text := current_setting('app.live_feed_game',true);
  v_previous_scoreboard_correction text := current_setting('app.live_feed_scoreboard_correction',true);
  v_previous_stats_correction text := current_setting('app.live_feed_stats_correction',true);
BEGIN
  IF v_source IS NULL OR v_source NOT IN ('nba','espn') OR v_time IS NULL OR NOT isfinite(v_time)
    OR v_time>clock_timestamp()+interval '5 seconds' OR v_elapsed IS NULL OR v_elapsed<0 OR v_elapsed IN ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)
    OR (p_snapshot ? 'status' AND (p_snapshot->>'status' IS NULL OR p_snapshot->>'status' NOT IN ('Scheduled','InProgress')))
    OR (v_source='espn' AND (p_snapshot->>'status' IS DISTINCT FROM 'InProgress' OR NOT p_snapshot ? 'stats')) THEN
    RAISE EXCEPTION 'Valid live source, timestamp and progress are required.' USING ERRCODE='22023';
  END IF;
  SELECT season_year INTO v_year FROM public.nba_games WHERE id=p_game_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NBA game not found.' USING ERRCODE='P0002'; END IF;
  PERFORM private.lock_nba_source(v_year);
  SELECT * INTO v_game FROM public.nba_games WHERE id=p_game_id FOR UPDATE;
  IF v_game.season_year IS DISTINCT FROM v_year OR v_game.nba_game_id IS DISTINCT FROM p_provider_game_id THEN
    RAISE EXCEPTION 'Game inputs changed. Retry.' USING ERRCODE='PT409';
  END IF;
  IF v_game.status='Final' THEN RETURN 0; END IF;
  SELECT * INTO v_state FROM private.live_feed_state WHERE game_id=p_game_id;
  -- Permit official review clock resets up to 15s within one period only for strictly newer same-source live revisions.
  v_scoreboard_rollback := coalesce(v_game.status='InProgress' AND p_snapshot ? 'status' AND p_snapshot->>'status'='InProgress'
    AND v_state.scoreboard_updated_at IS NOT NULL AND v_time>v_state.scoreboard_updated_at
    AND v_state.scoreboard_source=v_source AND v_game.live_scoreboard_elapsed_seconds IS NOT NULL
    AND v_elapsed<v_game.live_scoreboard_elapsed_seconds AND v_game.live_scoreboard_elapsed_seconds-v_elapsed<=15
    AND (CASE WHEN v_elapsed<2880 THEN div(floor(v_elapsed),720)+1 ELSE 5+div(floor(v_elapsed-2880),300) END)
      = (CASE WHEN v_game.live_scoreboard_elapsed_seconds<=0 THEN 1
        WHEN v_game.live_scoreboard_elapsed_seconds<=2880 THEN div(ceil(v_game.live_scoreboard_elapsed_seconds)-1,720)+1
        ELSE 5+div(ceil(v_game.live_scoreboard_elapsed_seconds-2880)-1,300) END),false);
  v_stats_rollback := coalesce(v_game.status='InProgress' AND p_snapshot ? 'stats'
    AND v_state.stats_updated_at IS NOT NULL AND v_time>v_state.stats_updated_at
    AND v_state.stats_source=v_source AND v_state.stats_player_ids IS NOT NULL
    AND v_game.live_stats_elapsed_seconds IS NOT NULL
    AND v_elapsed<v_game.live_stats_elapsed_seconds AND v_game.live_stats_elapsed_seconds-v_elapsed<=15
    AND (CASE WHEN v_elapsed<2880 THEN div(floor(v_elapsed),720)+1 ELSE 5+div(floor(v_elapsed-2880),300) END)
      = (CASE WHEN v_game.live_stats_elapsed_seconds<=0 THEN 1
        WHEN v_game.live_stats_elapsed_seconds<=2880 THEN div(ceil(v_game.live_stats_elapsed_seconds)-1,720)+1
        ELSE 5+div(ceil(v_game.live_stats_elapsed_seconds-2880)-1,300) END),false);
  PERFORM set_config('app.live_feed_game',p_game_id::text,true);
  IF p_snapshot ? 'status' AND (v_state.scoreboard_updated_at IS NULL OR v_time>v_state.scoreboard_updated_at
      OR (v_time=v_state.scoreboard_updated_at AND (v_source='nba' OR v_state.scoreboard_source='espn')))
    AND (v_game.live_scoreboard_elapsed_seconds IS NULL OR v_elapsed>=v_game.live_scoreboard_elapsed_seconds OR v_scoreboard_rollback) THEN
    IF v_scoreboard_rollback THEN
      PERFORM set_config('app.live_feed_scoreboard_correction',p_game_id::text,true);
    END IF;
    IF public.save_live_scoreboard_atomic(p_game_id,p_provider_game_id,p_snapshot->>'status',
      (p_snapshot->>'home_score')::int,(p_snapshot->>'away_score')::int,p_snapshot->>'status_text',v_elapsed) THEN
      v_next_scoreboard_elapsed := GREATEST(coalesce(v_game.live_scoreboard_elapsed_seconds,v_elapsed),v_elapsed);
      v_scoreboard_changed := ROW(v_game.status,v_game.home_score,v_game.away_score,v_game.game_status_text,v_game.live_scoreboard_elapsed_seconds)
        IS DISTINCT FROM ROW(p_snapshot->>'status',(p_snapshot->>'home_score')::int,(p_snapshot->>'away_score')::int,p_snapshot->>'status_text',v_next_scoreboard_elapsed);
      INSERT INTO private.live_feed_state(game_id,scoreboard_updated_at,scoreboard_source) VALUES(p_game_id,v_time,v_source)
      ON CONFLICT(game_id) DO UPDATE SET scoreboard_updated_at=EXCLUDED.scoreboard_updated_at,scoreboard_source=EXCLUDED.scoreboard_source
      WHERE ROW(live_feed_state.scoreboard_updated_at,live_feed_state.scoreboard_source) IS DISTINCT FROM ROW(EXCLUDED.scoreboard_updated_at,EXCLUDED.scoreboard_source);
    END IF;
    IF v_scoreboard_rollback THEN
      PERFORM set_config('app.live_feed_scoreboard_correction',coalesce(v_previous_scoreboard_correction,''),true);
    END IF;
  END IF;
  IF p_snapshot ? 'stats' AND (v_state.stats_updated_at IS NULL OR v_time>v_state.stats_updated_at
      OR (v_time=v_state.stats_updated_at AND (v_source='nba' OR v_state.stats_source='espn')))
    AND (v_game.live_stats_elapsed_seconds IS NULL OR v_elapsed>=v_game.live_stats_elapsed_seconds OR v_stats_rollback) THEN
    v_nba_players := v_state.nba_player_ids;
    IF NOT coalesce(v_state.players_initialized,false) THEN
      SELECT private.live_nba_witnesses(coalesce(jsonb_agg(to_jsonb(stats)),'[]'::jsonb)) INTO v_nba_players
        FROM public.player_game_stats stats WHERE stats.game_id=p_game_id;
    END IF;
    v_nba_players := ARRAY(SELECT DISTINCT player FROM unnest(coalesce(v_nba_players,'{}'::uuid[])||ARRAY(
      SELECT value::uuid FROM jsonb_array_elements_text(coalesce(p_snapshot->'nba_witness_player_ids','[]'::jsonb)) value)) player ORDER BY player);
    v_espn_players := ARRAY(SELECT player FROM unnest(coalesce(v_state.espn_only_player_ids,'{}'::uuid[])) player WHERE NOT player=ANY(v_nba_players));
    SELECT coalesce(array_agg((item->>'player_id')::uuid ORDER BY item->>'player_id'),'{}'::uuid[])
      INTO v_players FROM jsonb_array_elements(p_snapshot->'stats') item;
    v_on_court := ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(p_snapshot->'on_court_player_ids')
      WHERE value::uuid=ANY(v_players) ORDER BY 1);
    IF cardinality(v_on_court)>10 THEN v_on_court := '{}'; END IF;
    IF v_source='nba' THEN
      v_nba_players := ARRAY(SELECT DISTINCT player FROM unnest(coalesce(v_nba_players,'{}'::uuid[])||private.live_nba_witnesses(p_snapshot->'stats')) player ORDER BY player);
      v_espn_players := ARRAY(SELECT player FROM unnest(v_espn_players) player WHERE NOT player=ANY(v_nba_players));
    ELSE
      v_espn_players := ARRAY(SELECT DISTINCT player FROM unnest(v_espn_players||v_players) player WHERE NOT player=ANY(v_nba_players) ORDER BY player);
    END IF;
    IF v_stats_rollback THEN
      PERFORM set_config('app.live_feed_stats_correction',p_game_id::text,true);
    END IF;
    v_changed := public.save_live_game_stats_atomic(p_game_id,p_provider_game_id,p_snapshot->'stats',v_elapsed);
    IF v_stats_rollback THEN
      PERFORM set_config('app.live_feed_stats_correction',coalesce(v_previous_stats_correction,''),true);
    END IF;
    INSERT INTO private.live_feed_state(game_id,stats_updated_at,stats_source,players_initialized,nba_player_ids,espn_only_player_ids,stats_player_ids,on_court_player_ids)
      VALUES(p_game_id,v_time,v_source,true,v_nba_players,v_espn_players,v_players,v_on_court)
    ON CONFLICT(game_id) DO UPDATE SET stats_updated_at=EXCLUDED.stats_updated_at,stats_source=EXCLUDED.stats_source,
      players_initialized=true,nba_player_ids=EXCLUDED.nba_player_ids,espn_only_player_ids=EXCLUDED.espn_only_player_ids,
      stats_player_ids=EXCLUDED.stats_player_ids,on_court_player_ids=EXCLUDED.on_court_player_ids
    WHERE ROW(live_feed_state.stats_updated_at,live_feed_state.stats_source,live_feed_state.players_initialized,live_feed_state.nba_player_ids,live_feed_state.espn_only_player_ids,
        live_feed_state.stats_player_ids,live_feed_state.on_court_player_ids)
      IS DISTINCT FROM ROW(EXCLUDED.stats_updated_at,EXCLUDED.stats_source,true,EXCLUDED.nba_player_ids,EXCLUDED.espn_only_player_ids,
        EXCLUDED.stats_player_ids,EXCLUDED.on_court_player_ids);
  END IF;
  IF v_changed>0 OR v_scoreboard_changed THEN
    INSERT INTO private.live_feed_audit(game_id,source,source_updated_at,elapsed_seconds,stat_rows_changed,scoreboard_changed)
      VALUES(p_game_id,v_source,v_time,v_elapsed,v_changed,v_scoreboard_changed);
  END IF;
  PERFORM set_config('app.live_feed_game',coalesce(v_previous,''),true);
  RETURN v_changed;
END;
$$;
