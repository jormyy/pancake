BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- A changed revision must stay claimable after the input worker has parked the next wakeup,
-- including between games and after the last game before the matchup itself is finalized.
CREATE OR REPLACE VIEW private.matchup_forecast_schedule AS
SELECT matchup.id AS matchup_id,CASE WHEN matchup.is_finalized THEN CASE WHEN NOT COALESCE(queued.finalized,false)
      AND last_week.week_end>=(now() AT TIME ZONE 'America/New_York')::date-7 THEN now() END
    WHEN EXISTS(SELECT 1 FROM public.nba_games game WHERE game.season_year=season.season_year
      AND game.game_date BETWEEN first_week.week_start AND last_week.week_end AND game.status='InProgress')
      THEN now()
    WHEN (cached.matchup_id IS NULL OR cached.valid_until<=now()
      OR queued.dirty AND queued.revision IS DISTINCT FROM cached.input_revision) AND first_week.week_start<=(now() AT TIME ZONE 'America/New_York')::date THEN now()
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

CREATE OR REPLACE FUNCTION private.forecast_clock_phase(elapsed_seconds numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path='' AS $$
  -- Without a scoring event, sample each 12-minute period, then each minute from the last
  -- two minutes of regulation through overtime. An unknown clock stays distinct from tipoff.
  SELECT CASE WHEN elapsed_seconds<2760 THEN floor(elapsed_seconds/720)
    ELSE 4+floor((elapsed_seconds-2760)/60) END;
$$;

REVOKE ALL ON FUNCTION private.forecast_clock_phase(numeric) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.matchup_forecast_input_fingerprint(p_matchup_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH context AS MATERIALIZED (
  SELECT m.id,m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,m.home_points,m.away_points,m.is_finalized,
    s.season_year,m.week_number,COALESCE(m.end_week_number,m.week_number) AS end_week_number,w.week_start,e.week_end,l.scoring_settings,
    (now() AT TIME ZONE 'America/New_York')::date AS today
  FROM public.matchups m JOIN public.leagues l ON l.id=m.league_id
  JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided
), roster AS MATERIALIZED (
  SELECT r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi,p.nba_team,p.eligible_positions,p.injury_status
  FROM context c JOIN public.roster_players r ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id
    AND r.member_id IN(c.home_member_id,c.away_member_id)
  JOIN public.players p ON p.id=r.player_id
), games AS MATERIALIZED (
  SELECT g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
    g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds,
    private.lineup_game_available(g.status,g.game_status_text) AS available,
    EXISTS(SELECT 1 FROM roster r WHERE r.nba_team IN(g.home_team,g.away_team)) AS rostered
  FROM context c JOIN public.nba_games g ON g.season_year=c.season_year
    AND g.game_date BETWEEN c.week_start AND c.week_end
  WHERE public.is_regular_season_game_id(g.nba_game_id)
), freshness AS MATERIALIZED (
  SELECT 'sleeper' AS source,r.id::text AS id,r.fetched_at+interval '36 hours' AS expires
  FROM context c JOIN public.sleeper_projection_rows r ON r.season_year=c.season_year
    AND r.game_date BETWEEN GREATEST(c.week_start,c.today) AND c.week_end
  WHERE r.player_id IN(SELECT player_id FROM roster)
  UNION ALL
  SELECT 'fantasypros',r.id::text,r.fetched_at+CASE WHEN r.projection_type='daily' THEN interval '36 hours' ELSE interval '8 days' END
  FROM context c JOIN public.fantasypros_projection_rows r
    ON r.projection_date BETWEEN GREATEST(c.week_start,c.today) AND c.week_end
      OR r.season_year=c.season_year AND r.projection_type<>'daily'
        AND (r.week_number IS NULL OR r.week_number BETWEEN c.week_number AND c.end_week_number)
  JOIN public.projection_sync_runs run ON run.id=r.run_id AND run.source='fantasypros'
    AND run.status='success' AND run.completed_at IS NOT NULL
  WHERE r.match_status='matched' AND r.player_id IN(SELECT player_id FROM roster)
)
SELECT jsonb_build_object(
  'inputs',md5(jsonb_build_object(
    'context',to_jsonb(c),
    'revisions',(SELECT jsonb_object_agg(kind,revision) FROM private.forecast_input_revisions WHERE kind IN('source','history')),
    'roster',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.member_id,r.player_id) FROM roster r),
    -- An empty schedule is itself a missing input, even if neither roster has a game today.
    'hasSchedule',EXISTS(SELECT 1 FROM games WHERE available AND game_date>=c.today),
    'games',(SELECT jsonb_agg(jsonb_build_array(g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
      COALESCE(g.game_time<=now(),false) OR COALESCE(g.started_at<=now(),false)) ORDER BY g.game_date,g.id)
      FROM games g WHERE g.rostered AND g.available AND g.game_date>=c.today),
    -- Only scoring columns, not minutes, on-court indicators or feed bookkeeping, affect fantasy points.
    'stats',(SELECT jsonb_agg(jsonb_build_array(s.game_id,s.player_id,s.did_not_play,s.points,s.rebounds,s.assists,
      s.steals,s.blocks,s.turnovers,s.three_pointers_made,s.field_goals_made,s.field_goals_attempted,
      s.free_throws_made,s.free_throws_attempted,s.double_double,s.triple_double) ORDER BY s.game_id,s.player_id)
      FROM public.player_game_stats s JOIN games g ON g.id=s.game_id WHERE s.player_id IN(SELECT player_id FROM roster)),
    'lineups',(SELECT jsonb_agg(jsonb_build_array(l.member_id,l.player_id,l.game_date,l.slot_type,l.is_auto_set)
      ORDER BY l.game_date,l.member_id,l.player_id) FROM public.weekly_lineups l
      WHERE l.league_season_id=c.league_season_id AND l.member_id IN(c.home_member_id,c.away_member_id)
        AND l.game_date BETWEEN GREATEST(c.week_start,c.today) AND c.week_end),
    'templates',(SELECT jsonb_agg(jsonb_build_array(t.slot_type,t.slot_count) ORDER BY t.slot_type)
      FROM public.lineup_slot_templates t WHERE t.league_id=c.league_id AND t.slot_type NOT IN('BE','IR')),
    'automaticMembers',(SELECT jsonb_agg(s.member_id ORDER BY s.member_id) FROM public.lineup_optimizer_settings s
      WHERE s.league_season_id=c.league_season_id AND s.member_id IN(c.home_member_id,c.away_member_id) AND s.enabled),
    'freshness',(SELECT jsonb_agg(jsonb_build_array(f.source,f.id,f.expires>=now()) ORDER BY f.source,f.id) FROM freshness f)
  )::text),
  'clock',md5(COALESCE((SELECT jsonb_agg(jsonb_build_array(g.id,
    private.forecast_clock_phase(GREATEST(g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds)))
    ORDER BY g.id) FROM games g WHERE g.status='InProgress' AND g.rostered AND g.available)::text,'')),
  -- Match the worker's maximum validity, but never cross a tipoff, day change or source expiry.
  'validUntil',LEAST(now()+interval '6 hours',(c.today+1)::timestamp AT TIME ZONE 'America/New_York',
    (SELECT min(g.game_time) FROM games g WHERE g.rostered AND g.available AND g.game_time>now()),
    (SELECT min(g.started_at) FROM games g WHERE g.rostered AND g.available AND g.started_at>now()),
    (SELECT min(f.expires) FROM freshness f WHERE f.expires>=now()))
) FROM context c;
$$;

CREATE OR REPLACE FUNCTION private.refresh_matchup_forecast_input(p_matchup_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE due timestamptz; active_week boolean;
BEGIN
  SELECT NOT matchup.is_finalized AND first_week.week_start<=(now() AT TIME ZONE 'America/New_York')::date
    INTO active_week FROM public.matchups matchup
    JOIN public.league_seasons season ON season.id=matchup.league_season_id AND season.is_current
    JOIN public.leagues league ON league.id=matchup.league_id AND league.deleted_at IS NULL
    JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=matchup.week_number
    JOIN public.season_weeks last_week ON last_week.season_year=season.season_year AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
    WHERE matchup.id=p_matchup_id AND NOT matchup.is_voided AND (
      last_week.week_end >= (now() AT TIME ZONE 'America/New_York')::date-1
        AND first_week.week_start <= (now() AT TIME ZONE 'America/New_York')::date+14
      OR matchup.is_finalized AND last_week.week_end BETWEEN
        (now() AT TIME ZONE 'America/New_York')::date-7 AND (now() AT TIME ZONE 'America/New_York')::date);
  IF NOT FOUND THEN
    DELETE FROM private.matchup_forecast_queue WHERE matchup_id=p_matchup_id;
    RETURN NULL;
  END IF;
  -- A requested check in a started week must also run between games. Future weeks and late
  -- corrections still follow the schedule; a check alone never makes an Edge claim eligible.
  IF NOT active_week THEN
    due:=(SELECT due_at FROM private.matchup_forecast_schedule WHERE matchup_id=p_matchup_id);
    IF due IS NULL OR due>now() THEN RETURN due; END IF;
  END IF;
  INSERT INTO private.matchup_forecast_queue AS queued(matchup_id, revision, changed_at, dirty, input_fingerprint)
  VALUES(p_matchup_id,1,transaction_timestamp(),true,private.matchup_forecast_input_fingerprint(p_matchup_id))
  -- The validity deadline can move without spending a revision or undoing retry backoff.
  ON CONFLICT(matchup_id) DO UPDATE SET
    revision=queued.revision+CASE WHEN queued.input_fingerprint-'validUntil' IS DISTINCT FROM EXCLUDED.input_fingerprint-'validUntil' THEN 1 ELSE 0 END,
    changed_at=CASE WHEN queued.input_fingerprint-'validUntil' IS DISTINCT FROM EXCLUDED.input_fingerprint-'validUntil'
      THEN transaction_timestamp() ELSE queued.changed_at END,
    dirty=queued.computed_fingerprint-'validUntil' IS DISTINCT FROM EXCLUDED.input_fingerprint-'validUntil',
    available_at=CASE WHEN queued.input_fingerprint-'validUntil' IS DISTINCT FROM EXCLUDED.input_fingerprint-'validUntil'
      THEN now() ELSE queued.available_at END,
    input_fingerprint=EXCLUDED.input_fingerprint
  WHERE queued.input_fingerprint-'validUntil' IS DISTINCT FROM EXCLUDED.input_fingerprint-'validUntil'
    OR (queued.input_fingerprint->>'validUntil')::timestamptz<=now();
  UPDATE public.matchup_forecasts cached SET valid_until=GREATEST((queued.input_fingerprint->>'validUntil')::timestamptz,now()+interval '1 second')
  FROM private.matchup_forecast_queue queued WHERE cached.matchup_id=queued.matchup_id
    AND NOT queued.dirty AND cached.valid_until<=now()
    AND cached.matchup_id=p_matchup_id;
  SELECT (input_fingerprint->>'validUntil')::timestamptz INTO due FROM private.matchup_forecast_queue WHERE matchup_id=p_matchup_id;
  RETURN due;
END;
$$;

CREATE OR REPLACE FUNCTION private.invalidate_forecast_inputs()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_history boolean:=false; v_projection boolean:=false; v_source boolean:=false;
  v_today date:=(now() AT TIME ZONE 'America/New_York')::date;
  live_players uuid[];
BEGIN
  IF TG_TABLE_NAME='search_cache_refresh_state' THEN RETURN NULL; END IF;
  IF TG_OP='DELETE' AND TG_TABLE_NAME IN('projection_sync_runs','fantasypros_projection_rows','sleeper_projection_rows')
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
    FROM public.roster_players r JOIN public.league_seasons s ON s.id=r.league_season_id AND s.is_current
    JOIN public.matchups m ON m.league_season_id=s.id AND r.member_id IN(m.home_member_id,m.away_member_id)
    JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
    JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
    WHERE r.player_id=ANY(live_players) AND NOT m.is_finalized AND NOT m.is_voided
      AND w.week_start<=v_today AND e.week_end>=v_today-1
    ORDER BY m.id
    ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,available_at=now()
      WHERE request.available_at>now();
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.queue_changed_matchup_forecasts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target_league uuid; target_matchup uuid; target_player uuid; affected jsonb;
  today date:=(now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  IF TG_TABLE_NAME='matchups' THEN
    IF TG_OP='UPDATE' AND (NEW.week_number,NEW.end_week_number,NEW.home_member_id,NEW.away_member_id,
      NEW.is_finalized,NEW.is_voided,NEW.home_points,NEW.away_points) IS NOT DISTINCT FROM
      (OLD.week_number,OLD.end_week_number,OLD.home_member_id,OLD.away_member_id,
      OLD.is_finalized,OLD.is_voided,OLD.home_points,OLD.away_points) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.is_finalized AND
      (NEW.is_finalized,NEW.home_points,NEW.away_points) IS DISTINCT FROM (OLD.is_finalized,OLD.home_points,OLD.away_points) THEN
      UPDATE private.matchup_forecast_queue SET finalized=false WHERE matchup_id=NEW.id AND finalized;
    END IF;
    IF TG_OP='INSERT' OR NEW.is_finalized OR NEW.week_number IS DISTINCT FROM OLD.week_number
      OR NEW.end_week_number IS DISTINCT FROM OLD.end_week_number OR NEW.is_voided IS DISTINCT FROM OLD.is_voided THEN
      PERFORM private.queue_matchup_forecasts(NEW.league_id,NEW.id);
      RETURN NEW;
    END IF;
    target_league:=NEW.league_id;
    target_matchup:=NEW.id;
  ELSIF TG_TABLE_NAME='lineup_optimizer_settings' THEN
    -- A refill updates its checkpoint while the forecast worker may be publishing. Only a
    -- change in automatic membership can invalidate that claim, not the refill timestamp.
    IF TG_OP='UPDATE' AND (OLD.league_season_id,OLD.member_id,OLD.enabled)
      IS NOT DISTINCT FROM (NEW.league_season_id,NEW.member_id,NEW.enabled) THEN RETURN NEW; END IF;
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id WHEN TG_OP='INSERT' OR OLD.league_id=NEW.league_id THEN NEW.league_id END;
    affected:=jsonb_build_array(
      CASE WHEN OLD.enabled THEN jsonb_build_object('season_id',OLD.league_season_id,'member_id',OLD.member_id) END,
      CASE WHEN NEW.enabled THEN jsonb_build_object('season_id',NEW.league_season_id,'member_id',NEW.member_id) END);
  ELSIF TG_TABLE_NAME='lineup_slot_templates' THEN
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id ELSE NEW.league_id END;
  ELSIF TG_TABLE_NAME='players' THEN
    target_player:=NEW.id;
  ELSIF NEW.topic IN ('lineup','roster') THEN
    target_league:=NEW.league_id;
    affected:=NEW.scopes;
  ELSIF NEW.topic='inventory' AND (NEW.details IS NULL OR NEW.details @> '[{"resource":"season"}]'::jsonb)
    OR NEW.topic='version' AND NEW.details->0->'scope'->'topics' ? 'trade'
      AND NEW.details->0->'scope'->'tables' ?| ARRAY['weekly_lineups','roster_players'] THEN
    -- Only deferred trade publication omits the scoped lineup and roster hints above.
    target_league:=NEW.league_id;
  ELSE
    -- Score changes already carry the exact matchup above; a second league walk would duplicate them.
    RETURN NEW;
  END IF;

  INSERT INTO private.forecast_refresh_requests AS request(scope,league_id,matchup_id,available_at)
  SELECT 'matchup:'||m.id,m.league_id,m.id,now()
  FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
  JOIN public.leagues l ON l.id=m.league_id AND l.deleted_at IS NULL
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE NOT m.is_voided AND NOT m.is_finalized AND w.week_start<=today AND e.week_end>=today-1
    AND (target_league IS NULL OR m.league_id=target_league)
    AND (target_matchup IS NULL OR m.id=target_matchup)
    AND (target_player IS NULL OR EXISTS(SELECT 1 FROM public.roster_players r WHERE r.player_id=target_player
      AND r.league_season_id=s.id AND r.member_id IN(m.home_member_id,m.away_member_id)))
    AND (affected IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(affected) hint
      WHERE hint->>'season_id'=s.id::text AND hint->>'member_id' IN(m.home_member_id::text,m.away_member_id::text)
        AND (hint->>'date' IS NULL OR (hint->>'date')::date BETWEEN GREATEST(w.week_start,today) AND e.week_end)))
  ORDER BY m.id
  ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,available_at=now()
    WHERE request.available_at>now();
  RETURN NEW;
END;
$$;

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
          -- An event leaves the revision of an already due request alone, so parking one here could hide newer
          -- inputs. Its own pass locks it first. A long turn's now() would miss a request that came due since.
          UPDATE private.forecast_refresh_requests SET available_at=due,after_matchup_id=NULL
            WHERE scope='matchup:'||matchup AND revision=input_revision AND available_at>clock_timestamp();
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

CREATE OR REPLACE FUNCTION private.enqueue_matchup_forecasts(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE started timestamptz; chunk jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=p_now)
    OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=p_now) THEN
    -- A busy dispatcher can keep all three input slots occupied for several minutes. If the
    -- last turn missed this SQL-only work, start no more chunks after 5% of the two-second
    -- dispatch budget. Keep the queued continuation and all Edge claims on the ordinary path.
    IF EXISTS(SELECT 1 FROM private.work_items item JOIN private.work_kinds kind USING(kind)
      WHERE item.kind='forecast-inputs' AND item.status='pending' AND kind.retired_at IS NULL
        AND item.due_at<date_trunc('minute',p_now)) THEN
      BEGIN
        started:=clock_timestamp();
        FOR step IN 1..25 LOOP
          EXIT WHEN clock_timestamp()-started>=interval '100 milliseconds' OR private.turn_blocks_a_request();
          chunk:=private.complete_forecast_input_chunk();
          EXIT WHEN NOT (chunk->>'remaining')::boolean;
        END LOOP;
      EXCEPTION WHEN OTHERS THEN
        -- The leased worker owns failure accounting and backoff. Do not abort live dispatch.
        RAISE WARNING 'Forecast catch-up deferred to the queued input worker: %',SQLERRM;
      END;
    ELSE
      PERFORM private.work_enqueue('forecast-inputs',date_trunc('minute',p_now)::text,p_now,'{"schedulerChunk":"forecasts"}');
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=p_now
    AND (SELECT due_at FROM private.matchup_forecast_schedule schedule WHERE schedule.matchup_id=private.matchup_forecast_queue.matchup_id)<=p_now
    AND NOT private.matchup_forecast_refresh_pending(matchup_id)
    AND (claimed_at IS NULL OR claimed_at<p_now-interval '3 minutes')) THEN
    PERFORM private.work_enqueue('matchup-forecasts',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;

COMMIT;
