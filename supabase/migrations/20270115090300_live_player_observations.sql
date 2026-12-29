SET lock_timeout = '5s';
SET statement_timeout = '2min';

-- Legacy checkpoints lack player membership; leave attribution unknown until the next accepted box.
ALTER TABLE private.live_feed_state
  ADD COLUMN stats_player_ids uuid[],
  ADD COLUMN on_court_player_ids uuid[];

CREATE OR REPLACE FUNCTION public.save_live_game_stats_atomic(
  p_game_id uuid, p_provider_game_id text, p_stats jsonb, p_elapsed_seconds numeric
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_game public.nba_games%ROWTYPE; v_year integer; v_changed integer;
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
  IF v_game.status='Final' OR v_game.live_stats_elapsed_seconds>p_elapsed_seconds THEN RETURN 0; END IF;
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
  UPDATE public.nba_games SET live_stats_elapsed_seconds=p_elapsed_seconds WHERE id=p_game_id AND live_stats_elapsed_seconds IS DISTINCT FROM p_elapsed_seconds;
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
  v_nba_players uuid[];
  v_espn_players uuid[];
  v_players uuid[];
  v_on_court uuid[];
  v_previous text := current_setting('app.live_feed_game',true);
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
  PERFORM set_config('app.live_feed_game',p_game_id::text,true);
  IF p_snapshot ? 'status' AND (v_state.scoreboard_updated_at IS NULL OR v_time>v_state.scoreboard_updated_at
      OR (v_time=v_state.scoreboard_updated_at AND (v_source='nba' OR v_state.scoreboard_source='espn')))
    AND (v_game.live_scoreboard_elapsed_seconds IS NULL OR v_elapsed>=v_game.live_scoreboard_elapsed_seconds) THEN
    IF public.save_live_scoreboard_atomic(p_game_id,p_provider_game_id,p_snapshot->>'status',
      (p_snapshot->>'home_score')::int,(p_snapshot->>'away_score')::int,p_snapshot->>'status_text',v_elapsed) THEN
      v_scoreboard_changed := ROW(v_game.status,v_game.home_score,v_game.away_score,v_game.game_status_text,v_game.live_scoreboard_elapsed_seconds)
        IS DISTINCT FROM ROW(p_snapshot->>'status',(p_snapshot->>'home_score')::int,(p_snapshot->>'away_score')::int,p_snapshot->>'status_text',v_elapsed);
      INSERT INTO private.live_feed_state(game_id,scoreboard_updated_at,scoreboard_source) VALUES(p_game_id,v_time,v_source)
      ON CONFLICT(game_id) DO UPDATE SET scoreboard_updated_at=EXCLUDED.scoreboard_updated_at,scoreboard_source=EXCLUDED.scoreboard_source
      WHERE ROW(live_feed_state.scoreboard_updated_at,live_feed_state.scoreboard_source) IS DISTINCT FROM ROW(EXCLUDED.scoreboard_updated_at,EXCLUDED.scoreboard_source);
    END IF;
  END IF;
  IF p_snapshot ? 'stats' AND (v_state.stats_updated_at IS NULL OR v_time>v_state.stats_updated_at
      OR (v_time=v_state.stats_updated_at AND (v_source='nba' OR v_state.stats_source='espn')))
    AND (v_game.live_stats_elapsed_seconds IS NULL OR v_elapsed>=v_game.live_stats_elapsed_seconds) THEN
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
    v_changed := public.save_live_game_stats_atomic(p_game_id,p_provider_game_id,p_snapshot->'stats',v_elapsed);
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

CREATE OR REPLACE FUNCTION public.view_home(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; matchup public.matchups%ROWTYPE; opponent uuid; subject uuid; selected date;
  requested_week integer := (p_params->>'weekNumber')::integer;
  is_compact boolean := (p_params->>'compact' = 'true');
  v_season_id uuid; v_season_year integer; v_week_number integer; v_is_current boolean;
  mine jsonb; theirs jsonb; records jsonb; matchup_data jsonb; league_matchups jsonb; announcements jsonb;
  league_today date; league_week integer; basis jsonb; forecast_data jsonb;
  week_days jsonb; games_data jsonb; started_teams jsonb; team_matchups jsonb; live_stats jsonb;
  all_player_ids uuid[]; bench_slots integer;
  payload jsonb; live_games jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  context := context || jsonb_build_object('version',COALESCE((SELECT version FROM public.league_versions WHERE league_id=p_league_id),0)::text);
  v_season_id := (context->>'seasonId')::uuid;
  v_season_year := (context->>'seasonYear')::integer;
  v_is_current := COALESCE((context->'season'->>'is_current')::boolean, false);
  league_today := (context->>'today')::date;
  league_week := (context->>'weekNumber')::integer;
  p_params := p_params || jsonb_build_object('weekNumber', context->'weekNumber');
  IF p_params->>'matchupId' IS NOT NULL THEN
    SELECT * INTO matchup FROM public.matchups WHERE id=(p_params->>'matchupId')::uuid
      AND league_id=p_league_id AND league_season_id=v_season_id AND NOT is_voided;
    IF NOT FOUND THEN RAISE EXCEPTION 'This matchup is not available.' USING ERRCODE='42501'; END IF;
    SELECT week_number INTO league_week FROM public.season_weeks
      WHERE season_year=v_season_year
        AND COALESCE((p_params->>'date')::date,league_today) BETWEEN week_start AND week_end
        AND week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number);
    context := context || jsonb_build_object('weekNumber',COALESCE(requested_week,league_week,matchup.week_number));
    p_params := p_params || jsonb_build_object('weekNumber',context->'weekNumber');
  ELSE
    SELECT * INTO matchup FROM public.matchups WHERE league_id = p_league_id AND league_season_id = v_season_id
    AND NOT is_voided AND p_member_id IN (home_member_id, away_member_id) AND week_number <= (context->>'weekNumber')::integer
    AND COALESCE(end_week_number, week_number) >= (context->>'weekNumber')::integer
    AND v_is_current ORDER BY week_number DESC, id LIMIT 1;
  END IF;
  v_week_number := COALESCE((context->>'weekNumber')::integer, 1);
  IF p_params->>'section'='forecast' THEN
    SELECT cached.forecast||jsonb_build_object('matchupId',cached.matchup_id,'calculatedAt',cached.calculated_at,
      'inputRevision',cached.input_revision,'validUntil',cached.valid_until,
      'stale',COALESCE(queued.dirty,false) OR cached.valid_until<=now() OR private.matchup_forecast_refresh_pending(matchup.id))
    INTO forecast_data FROM public.matchup_forecasts cached
    LEFT JOIN private.matchup_forecast_queue queued ON queued.matchup_id=cached.matchup_id
    WHERE cached.matchup_id=matchup.id;
    RETURN jsonb_build_object('section','forecast','context',jsonb_build_object('leagueId',p_league_id,
      'seasonId',context->'seasonId','version',context->'version'),'matchup',jsonb_build_object('id',matchup.id),
      'forecast',private.compact_home_forecast(forecast_data));
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(row)), '[]') INTO announcements FROM (
    SELECT * FROM (
      SELECT * FROM public.league_announcements WHERE league_id = p_league_id ORDER BY published_at DESC, id DESC LIMIT 50
    ) item
    WHERE item.author_member_id IS DISTINCT FROM p_member_id AND item.published_at >= now() - interval '14 days'
    LIMIT 5
  ) row;
  IF matchup.id IS NULL THEN RETURN jsonb_build_object('context', context, 'matchup', NULL, 'weekDays', '[]'::jsonb,
    'leagueMatchups', '[]'::jsonb, 'myLineup', NULL, 'oppLineup', NULL, 'forecast', NULL, 'announcements', announcements,
    'todaysGames', '[]'::jsonb, 'liveStats', '{}'::jsonb, 'startedTeams', '[]'::jsonb, 'teamMatchups', '{}'::jsonb,
    'selectedDate', COALESCE(p_params->>'date', context->>'today')); END IF;
  subject := CASE WHEN p_member_id IN (matchup.home_member_id,matchup.away_member_id) THEN p_member_id ELSE matchup.home_member_id END;
  opponent := CASE WHEN matchup.home_member_id = subject THEN matchup.away_member_id ELSE matchup.home_member_id END;
  selected := COALESCE((p_params->>'date')::date, league_today);
  SELECT GREATEST(LEAST(selected, week_end), CASE WHEN week_number = 1 THEN date_trunc('week', week_start::timestamp)::date ELSE week_start END)
    INTO selected FROM public.season_weeks WHERE season_year = v_season_year AND week_number = v_week_number;

  SELECT COALESCE((SELECT slot_count FROM public.lineup_slot_templates WHERE league_id = p_league_id AND slot_type = 'BE'), 0) INTO bench_slots;

  WITH target_members AS (
    SELECT subject AS member_id, true AS is_mine
    UNION ALL
    SELECT opponent AS member_id, false AS is_mine
  ), assignments AS MATERIALIZED (
    SELECT member_id, player_id, slot_type FROM public.weekly_lineups
    WHERE league_id = p_league_id AND league_season_id = v_season_id AND game_date = selected
      AND member_id IN (subject, opponent)
  ), roster AS MATERIALIZED (
    SELECT * FROM public.roster_players
    WHERE league_id = p_league_id AND league_season_id = v_season_id
      AND member_id IN (subject, opponent)
  ), needed_players AS MATERIALIZED (
    SELECT member_id, player_id FROM roster
    UNION
    SELECT member_id, player_id FROM assignments
  ), pins AS MATERIALIZED (
    SELECT member_id, player_id, pin FROM public.lineup_player_pins
    WHERE league_id = p_league_id AND league_season_id = v_season_id
      AND member_id IN (subject, opponent) AND game_date = league_today
  ), players AS MATERIALIZED (
    SELECT np.member_id, p.id, r.is_on_ir, r.is_on_taxi, r.id AS roster_id,
      CASE WHEN is_compact THEN
        jsonb_build_array(COALESCE(r.id::text, ''), p.id, COALESCE(p.display_name, ''), p.position,
          CASE WHEN cardinality(p.eligible_positions) > 0 THEN to_jsonb(p.eligible_positions)
            WHEN p.position IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.position) END,
          p.nba_team, p.years_exp, p.career_regular_season_games, p.injury_status,
          p.nba_id, p.espn_id, '[]'::jsonb, pin.pin)
      ELSE
        jsonb_build_object('rosterPlayerId', COALESCE(r.id::text, ''),
          'assetLocks', '[]'::jsonb, 'playerId', p.id, 'displayName', COALESCE(p.display_name, ''), 'position', p.position,
          'eligiblePositions', CASE WHEN cardinality(p.eligible_positions) > 0 THEN to_jsonb(p.eligible_positions)
            WHEN p.position IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.position) END,
          'nbaTeam', p.nba_team, 'yearsExp', p.years_exp, 'careerGames', p.career_regular_season_games,
          'lineupPin', pin.pin, 'injuryStatus', p.injury_status, 'nbaId', p.nba_id, 'espnId', p.espn_id)
      END AS data
    FROM needed_players np
    JOIN public.players p ON p.id = np.player_id
    LEFT JOIN roster r ON r.member_id = np.member_id AND r.player_id = p.id
    LEFT JOIN pins pin ON pin.member_id = np.member_id AND pin.player_id = p.id
  ), placed AS MATERIALIZED (
    SELECT a.member_id, a.player_id, a.slot_type,
      row_number() OVER (PARTITION BY a.member_id, a.slot_type ORDER BY a.player_id) AS slot_number
    FROM assignments a LEFT JOIN roster r ON r.member_id = a.member_id AND r.player_id = a.player_id
    WHERE a.slot_type NOT IN ('BE', 'IR') AND (selected <= league_today OR NOT COALESCE(r.is_on_ir OR r.is_on_taxi, false))
  ), templates AS MATERIALIZED (
    SELECT t.slot_type, sequence.number
    FROM public.lineup_slot_templates t
    CROSS JOIN LATERAL generate_series(1, t.slot_count) sequence(number)
    WHERE t.league_id = p_league_id AND t.slot_type NOT IN ('BE', 'IR')
  ), occupied AS MATERIALIZED (
    SELECT tm.member_id, t.slot_type, t.number, player.data, player.id
    FROM target_members tm
    CROSS JOIN templates t
    LEFT JOIN placed a ON a.member_id = tm.member_id AND a.slot_type = t.slot_type AND a.slot_number = t.number
    LEFT JOIN players player ON player.member_id = tm.member_id AND player.id = a.player_id
  ), by_member AS (
    SELECT tm.member_id,
      COALESCE((SELECT jsonb_agg(
        CASE WHEN is_compact THEN jsonb_build_array(o.slot_type, COALESCE(o.data, 'null'::jsonb))
          ELSE jsonb_build_object('slotType', o.slot_type, 'player', o.data) END
        ORDER BY o.slot_type, o.number) FROM occupied o WHERE o.member_id = tm.member_id), '[]'::jsonb) AS starters,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.roster_id IS NOT NULL AND NOT p.is_on_ir AND NOT p.is_on_taxi
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)
          AND NOT (selected < league_today AND EXISTS (SELECT 1 FROM public.roster_transactions transaction
            WHERE transaction.member_id = tm.member_id AND transaction.league_id = p_league_id AND transaction.league_season_id = v_season_id
              AND transaction.player_id = p.id AND transaction.transaction_type IN ('fa_add', 'waiver_add', 'trade_in', 'draft_won', 'carry_over')
              AND transaction.occurred_at > ((selected + 1)::timestamp AT TIME ZONE 'America/New_York') - interval '1 millisecond'))), '[]'::jsonb) AS bench,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.is_on_ir
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)), '[]'::jsonb) AS ir,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.is_on_taxi
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)), '[]'::jsonb) AS taxi
    FROM target_members tm
  )
  SELECT
    (SELECT CASE WHEN is_compact THEN jsonb_build_object('starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots)
      ELSE jsonb_build_object('lockedAssets', '[]'::jsonb, 'starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots) END
      FROM by_member bm WHERE bm.member_id = subject),
    (SELECT CASE WHEN is_compact THEN jsonb_build_object('starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots)
      ELSE jsonb_build_object('lockedAssets', '[]'::jsonb, 'starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots) END
      FROM by_member bm WHERE bm.member_id = opponent),
    COALESCE((SELECT array_agg(DISTINCT player_id) FROM needed_players), ARRAY[]::uuid[])
  INTO mine, theirs, all_player_ids;

  WITH dates AS MATERIALIZED (
    SELECT generate_series(CASE WHEN week.week_number = 1 THEN date_trunc('week', week.week_start::timestamp)::date ELSE week.week_start END,
      week.week_end, interval '1 day')::date AS day FROM public.season_weeks week
      WHERE week.season_year = v_season_year AND week.week_number = v_week_number
    UNION
    SELECT DISTINCT game.game_date FROM public.nba_games game
      WHERE game.season_year = v_season_year AND game.week_number = v_week_number
        AND NOT EXISTS (SELECT 1 FROM public.season_weeks week WHERE week.season_year = v_season_year AND week.week_number = v_week_number)
  ), week_games AS MATERIALIZED (
    SELECT g.id, g.game_date, g.home_team, g.away_team
    FROM public.nba_games g
    WHERE g.season_year = v_season_year AND g.game_date IN (SELECT day FROM dates)
  ), slate AS MATERIALIZED (
    SELECT id, nba_game_id, home_team, away_team, home_score, away_score, status, game_status_text, game_date, game_time, started_at,
      live_scoreboard_elapsed_seconds, live_stats_elapsed_seconds
    FROM public.nba_games WHERE game_date = selected
  ), slate_started AS MATERIALIZED (
    SELECT id, home_team, away_team,
      CASE
        WHEN private.lineup_game_available(status, game_status_text) THEN
          status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now()
        ELSE
          -- Keep games suspended after play began locked so recorded fantasy points stay protected.
          status = 'Final'
          OR COALESCE(home_score, 0) > 0
          OR COALESCE(away_score, 0) > 0
          OR COALESCE(live_scoreboard_elapsed_seconds, 0) > 0
          OR COALESCE(live_stats_elapsed_seconds, 0) > 0
          OR EXISTS (
            SELECT 1 FROM public.player_game_stats stat
            WHERE stat.game_id = slate.id AND NOT stat.did_not_play
          )
      END AS started
    FROM slate
  ), teams AS (
    SELECT id, home_team AS team, away_team AS opp_team, true AS home, started FROM slate_started
    UNION ALL SELECT id, away_team, home_team, false, started FROM slate_started
  )
  SELECT
    COALESCE((SELECT jsonb_agg(jsonb_build_object('date', day, 'dayLabel', substring('SMTWTFS', extract(dow FROM day)::integer + 1, 1),
      'dateNum', extract(day FROM day), 'isToday', day = league_today,
      'hasGames', EXISTS (SELECT 1 FROM week_games g WHERE g.game_date = day),
      'playingTeams', COALESCE((SELECT jsonb_agg(team ORDER BY game_id, side) FROM (
        SELECT g.id AS game_id, 0 AS side, g.home_team AS team FROM week_games g WHERE g.game_date = day
        UNION ALL SELECT g.id, 1, g.away_team FROM week_games g WHERE g.game_date = day
      ) t), '[]')) ORDER BY day) FROM dates), '[]'),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'nba_game_id', nba_game_id, 'home_team', home_team,
      'away_team', away_team, 'home_score', home_score, 'away_score', away_score, 'status', status,
      'game_status_text', game_status_text, 'game_date', game_date, 'game_time', game_time)
      || CASE WHEN status='InProgress' THEN COALESCE((
        SELECT jsonb_build_object('liveFeed',jsonb_build_object(
          'clockAt',floor(extract(epoch FROM feed.scoreboard_updated_at)*1000),
          'statsAt',floor(extract(epoch FROM feed.stats_updated_at)*1000),'source',feed.stats_source,
          'players',ARRAY(SELECT player FROM unnest(feed.stats_player_ids) player WHERE player=ANY(all_player_ids)),
          'onCourt',ARRAY(SELECT player FROM unnest(feed.on_court_player_ids) player WHERE player=ANY(all_player_ids))))
        FROM private.live_feed_state feed WHERE feed.game_id=slate.id
      ),'{}'::jsonb) ELSE '{}'::jsonb END ORDER BY game_time, id) FROM slate WHERE nba_game_id LIKE '002%'), '[]'),
    COALESCE((SELECT jsonb_agg(DISTINCT team) FILTER (WHERE started AND team IS NOT NULL) FROM teams), '[]'),
    COALESCE((SELECT jsonb_object_agg(team, jsonb_build_object('opponent', opp_team, 'isHome', home) ORDER BY id) FILTER (WHERE team IS NOT NULL AND opp_team IS NOT NULL) FROM teams), '{}')
  INTO week_days, games_data, started_teams, team_matchups;

  IF cardinality(all_player_ids) = 0 THEN
    live_stats := '{}'::jsonb;
  ELSIF is_compact THEN
    SELECT COALESCE(jsonb_object_agg(stat.player_id::text, jsonb_build_array(
      COALESCE(stat.points, 0), COALESCE(stat.rebounds, 0), COALESCE(stat.assists, 0), COALESCE(stat.steals, 0),
      COALESCE(stat.blocks, 0), stat.turnovers, COALESCE(stat.three_pointers_made, 0),
      COALESCE(stat.field_goals_made, 0), COALESCE(stat.field_goals_attempted, 0),
      COALESCE(stat.free_throws_made, 0), COALESCE(stat.free_throws_attempted, 0),
      COALESCE(stat.personal_fouls, 0), COALESCE(stat.double_double, false),
      COALESCE(stat.triple_double, false), stat.minutes_played, COALESCE(stat.did_not_play, false)) ORDER BY stat.id), '{}'::jsonb)
    INTO live_stats FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id AND game.nba_game_id LIKE '002%'
    WHERE stat.game_date = selected AND stat.player_id = ANY(all_player_ids);
  ELSE
    SELECT COALESCE(jsonb_object_agg(stat.player_id::text, jsonb_build_object('points', COALESCE(stat.points, 0),
      'rebounds', COALESCE(stat.rebounds, 0), 'assists', COALESCE(stat.assists, 0), 'steals', COALESCE(stat.steals, 0),
      'blocks', COALESCE(stat.blocks, 0), 'turnovers', stat.turnovers, 'threeMade', COALESCE(stat.three_pointers_made, 0),
      'fgMade', COALESCE(stat.field_goals_made, 0), 'fgAttempted', COALESCE(stat.field_goals_attempted, 0),
      'ftMade', COALESCE(stat.free_throws_made, 0), 'ftAttempted', COALESCE(stat.free_throws_attempted, 0),
      'fouls', COALESCE(stat.personal_fouls, 0), 'doubleDouble', COALESCE(stat.double_double, false),
      'tripleDouble', COALESCE(stat.triple_double, false), 'minutesPlayed', stat.minutes_played, 'didNotPlay', COALESCE(stat.did_not_play, false)) ORDER BY stat.id), '{}'::jsonb)
    INTO live_stats FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id AND game.nba_game_id LIKE '002%'
    WHERE stat.game_date = selected AND stat.player_id = ANY(all_player_ids);
  END IF;

  SELECT
    (SELECT jsonb_build_object('id', matchup.id, 'weekNumber', v_week_number,
      'roundStartWeek', matchup.week_number, 'roundEndWeek', COALESCE(matchup.end_week_number, matchup.week_number),
      'myPoints', CASE WHEN matchup.home_member_id = subject THEN matchup.home_points ELSE matchup.away_points END,
      'opponentPoints', CASE WHEN matchup.home_member_id = subject THEN matchup.away_points ELSE matchup.home_points END,
      'myTeamName', COALESCE(member.team_name, 'My Team'), 'opponentTeamName', COALESCE(other.team_name, 'Opponent'),
      'myUsername', COALESCE(profile.display_name, ''), 'opponentUsername', COALESCE(other_profile.display_name, ''),
      'myWins', COALESCE(my_standing.wins, 0),
      'myLosses', COALESCE(my_standing.losses, 0),
      'opponentWins', COALESCE(opp_standing.wins, 0),
      'opponentLosses', COALESCE(opp_standing.losses, 0),
      'isFinalized', matchup.is_finalized, 'iWon', CASE WHEN matchup.winner_member_id IS NOT NULL THEN matchup.winner_member_id = subject END,
      'myMemberId', subject, 'opponentMemberId', opponent, 'seasonId', matchup.league_season_id, 'seasonYear', v_season_year)
    FROM public.league_members member JOIN public.league_members other ON other.id = opponent
      LEFT JOIN public.profiles profile ON profile.id = member.user_id LEFT JOIN public.profiles other_profile ON other_profile.id = other.user_id
      LEFT JOIN public.standings_current my_standing ON my_standing.member_id = subject AND my_standing.league_season_id = v_season_id AND v_is_current
      LEFT JOIN public.standings_current opp_standing ON opp_standing.member_id = opponent AND opp_standing.league_season_id = v_season_id AND v_is_current
      WHERE member.id = subject),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'homeMemberId', m.home_member_id, 'awayMemberId', m.away_member_id,
      'homeTeamName', COALESCE(home.team_name, 'Home'), 'awayTeamName', COALESCE(away.team_name, 'Away'),
      'homePoints', m.home_points, 'awayPoints', m.away_points, 'isFinalized', m.is_finalized,
      'isMine', p_member_id IN (m.home_member_id, m.away_member_id)) ORDER BY p_member_id IN (m.home_member_id, m.away_member_id) DESC,
        GREATEST(COALESCE(m.home_points, 0), COALESCE(m.away_points, 0)) DESC, m.id), '[]')
    FROM public.matchups m JOIN public.league_members home ON home.id = m.home_member_id
      JOIN public.league_members away ON away.id = m.away_member_id
    WHERE m.league_id = p_league_id AND m.league_season_id = matchup.league_season_id AND NOT m.is_voided
      AND m.week_number <= v_week_number AND COALESCE(m.end_week_number, m.week_number) >= v_week_number),
    (SELECT cached.forecast||jsonb_build_object('matchupId',cached.matchup_id,'calculatedAt',cached.calculated_at,
      'inputRevision',cached.input_revision,'validUntil',cached.valid_until,
      'stale',COALESCE(queued.dirty,false) OR cached.valid_until<=now() OR EXISTS(
        SELECT 1 FROM private.forecast_refresh_requests requested
        WHERE requested.scope IN('all','league:'||p_league_id,'matchup:'||matchup.id) AND requested.available_at<=now()))
    FROM public.matchup_forecasts cached
    LEFT JOIN private.matchup_forecast_queue queued ON queued.matchup_id=cached.matchup_id
    WHERE cached.matchup_id=matchup.id)
  INTO matchup_data, league_matchups, forecast_data;

  basis := CASE WHEN selected=league_today OR EXISTS(SELECT 1 FROM public.nba_games game
    WHERE game.season_year=v_season_year
      AND game.week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number)
      AND (game.status='InProgress' OR game.status='Final' AND game.stats_synced_at IS NULL)) THEN private.live_score_basis(p_league_id,matchup.league_season_id,
    v_week_number,selected,matchup.id) ELSE '[]'::jsonb END;
  IF basis = '[]'::jsonb THEN
    live_games := '[]'::jsonb;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object('nba_game_id',game.nba_game_id,
      'game_date',game.game_date,'game_time',game.game_time,'status',game.status,'stats_synced_at',game.stats_synced_at)), '[]'::jsonb)
      INTO live_games FROM public.nba_games game WHERE game.season_year=v_season_year
      AND private.lineup_game_available(game.status, game.game_status_text)
      AND (game.status<>'Final' OR game.stats_synced_at IS NULL)
      AND game.nba_game_id IN (SELECT player->>'gameId' FROM jsonb_array_elements(basis) item,
        jsonb_array_elements(item->'players') player);
  END IF;
  IF is_compact THEN
    IF basis <> '[]'::jsonb THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_array(item->'id',item->'homeMemberId',item->'awayMemberId',item->'homePoints',
        item->'awayPoints',item->'finalized',item->'ready',(SELECT COALESCE(jsonb_agg(jsonb_build_array(player->'playerId',
          CASE WHEN player->>'memberId'=item->>'homeMemberId' THEN 0 ELSE 1 END,player->'nbaId',player->'espnId',player->'team',
          player->'gameId',player->'savedPoints',player->'savedAt',player->'starter',player->'final',player->'gameDate')),'[]'::jsonb)
          FROM jsonb_array_elements(item->'players') player))),'[]'::jsonb)
      INTO basis FROM jsonb_array_elements(basis) item;
    END IF;
    context := (context-'member'-'season') || jsonb_build_object('league',jsonb_build_object('id',p_league_id,
      'timezone',context->'league'->'timezone','scoring_settings',context->'league'->'scoring_settings'));
    IF forecast_data IS NULL OR forecast_data = 'null'::jsonb THEN
      forecast_data := 'null'::jsonb;
    ELSE
      forecast_data := jsonb_build_object('stale',forecast_data->'stale',
        'tieProbability',forecast_data->'tieProbability','missingInputs',COALESCE((
          SELECT jsonb_agg(value) FROM jsonb_array_elements_text(forecast_data->'missingInputs') value
          WHERE value LIKE 'Projection substituted:%'),'[]'::jsonb),
        'teams',COALESCE((SELECT jsonb_agg(jsonb_build_object('memberId',team->'memberId','projectedFinal',team->'projectedFinal',
          'currentPoints',team->'currentPoints','winProbability',team->'winProbability'))
          FROM jsonb_array_elements(forecast_data->'teams') team),'[]'::jsonb),
        'games',COALESCE((SELECT jsonb_agg(jsonb_build_object('gameId',game->'gameId','playerId',game->'playerId','memberId',game->'memberId'))
          FROM jsonb_array_elements(forecast_data->'games') game WHERE forecast_data->'missingInputs'
            @>jsonb_build_array('Projection substituted: '||(game->>'playerId')||':'||(game->>'gameId'))),'[]'::jsonb));
    END IF;
  END IF;
  payload := jsonb_build_object('context', context, 'matchup', matchup_data, 'weekDays', week_days, 'selectedDate', selected,
    'leagueMatchups', league_matchups, 'myLineup', mine, 'oppLineup', theirs,
    'forecast', forecast_data, 'announcements', announcements, 'todaysGames', games_data,
    'liveStats', live_stats, 'startedTeams', started_teams, 'teamMatchups', team_matchups,
    'liveBasis', basis, 'liveGames', live_games);
  IF is_compact THEN
    payload := payload || jsonb_build_object('wireVersion', 1);
  END IF;
  IF p_params->>'section'='scores' THEN
    RETURN (payload-ARRAY['myLineup','oppLineup','forecast','announcements'])||jsonb_build_object('section','scores',
      'context',jsonb_build_object('leagueId',p_league_id,'seasonId',context->'seasonId','version',context->'version'),
      'forecastStale',payload->'forecast'->'stale');
  END IF;
  RETURN payload;
END;
$$;
