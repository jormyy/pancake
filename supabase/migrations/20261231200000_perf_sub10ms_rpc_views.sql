CREATE INDEX IF NOT EXISTS idx_player_season_averages_league_season_fpts ON public.player_season_averages (league_id, season_year, avg_fantasy_points DESC NULLS LAST, player_id) WHERE averages IS NOT NULL;

CREATE OR REPLACE FUNCTION private.live_score_basis(p_league_id uuid, p_season_id uuid, p_week integer, p_date date, p_detail_matchup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH season_ctx AS MATERIALIZED (
    SELECT season_year FROM public.league_seasons WHERE id = p_season_id
  ), matches AS MATERIALIZED (
    SELECT m.* FROM public.matchups m WHERE m.league_id=p_league_id AND m.league_season_id=p_season_id
      AND NOT m.is_voided AND m.week_number<=p_week AND COALESCE(m.end_week_number,m.week_number)>=p_week
  ), members AS MATERIALIZED (
    SELECT id, home_member_id AS member_id FROM matches UNION ALL SELECT id, away_member_id FROM matches
  ), week_bounds AS MATERIALIZED (
    SELECT week.week_number, week.week_start, week.week_end, season.season_year
    FROM season_ctx season
    JOIN public.season_weeks week ON week.season_year=season.season_year
    WHERE week.week_number BETWEEN (SELECT min(week_number) FROM matches) AND (SELECT max(COALESCE(end_week_number, week_number)) FROM matches)
  ), lineup_rows AS MATERIALIZED (
    SELECT m.id, member.member_id, lineup.player_id, lineup.game_date, lineup.week_number
    FROM matches m JOIN members member ON member.id=m.id
    JOIN public.weekly_lineups lineup ON lineup.league_id=p_league_id AND lineup.league_season_id=p_season_id
      AND lineup.member_id=member.member_id AND lineup.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number)
      AND lineup.slot_type NOT IN ('BE','IR')
  ), totals_stats AS MATERIALIZED (
    SELECT lr.id, lr.member_id, stat.id AS stat_id
    FROM lineup_rows lr
    JOIN week_bounds wb ON wb.week_number=lr.week_number AND lr.game_date BETWEEN wb.week_start AND wb.week_end
    JOIN public.player_game_stats stat ON stat.player_id=lr.player_id AND stat.game_date=lr.game_date
      AND NOT stat.did_not_play
  ), active_dates AS MATERIALIZED (
    SELECT DISTINCT game.game_date
    FROM public.nba_games game CROSS JOIN season_ctx season
    WHERE game.season_year=season.season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM lineup_rows)
      AND (game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
  ), players AS MATERIALIZED (
    SELECT lr.id, lr.member_id, lr.player_id, lr.game_date, true AS starter
    FROM lineup_rows lr
    WHERE lr.game_date=p_date OR lr.game_date IN (SELECT game_date FROM active_dates)
    UNION ALL
    SELECT member.id, member.member_id, roster.player_id, p_date, false
    FROM members member
    JOIN public.roster_players roster ON roster.member_id=member.member_id AND roster.league_id=p_league_id
      AND roster.league_season_id=p_season_id
    WHERE member.id=p_detail_matchup_id AND NOT EXISTS(
      SELECT 1 FROM lineup_rows lr
      WHERE lr.member_id=member.member_id AND lr.game_date=p_date AND lr.player_id=roster.player_id)
  ), day_games AS MATERIALIZED (
    SELECT game.id, game.nba_game_id, game.game_date, game.home_team, game.away_team, game.status, game.game_status_text, game.stats_synced_at
    FROM public.nba_games game CROSS JOIN season_ctx season
    WHERE game.season_year=season.season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM players)
      AND public.is_regular_season_game_id(game.nba_game_id)
  ), memberships AS MATERIALIZED (
    SELECT membership.player_id, membership.game_id, membership.nba_team, game.game_date AS live_date
    FROM private.player_game_memberships membership
    JOIN day_games game ON game.id=membership.game_id
    WHERE membership.player_id IN (SELECT DISTINCT player_id FROM players)
  ), line_rows AS MATERIALIZED (
    SELECT selected.id, selected.member_id, selected.game_date, selected.starter,
      player.id AS player_id, player.nba_id, player.espn_id,
      COALESCE(membership.nba_team, player.nba_team) AS team,
      game.id AS game_id, game.nba_game_id, game.status, game.stats_synced_at,
      stat.id AS stat_id, feed.stats_updated_at
    FROM players selected
    JOIN public.players player ON player.id=selected.player_id
    LEFT JOIN memberships membership ON membership.player_id=player.id AND membership.live_date=selected.game_date
    LEFT JOIN day_games game ON game.game_date=selected.game_date
      AND (game.id=membership.game_id OR (membership.game_id IS NULL AND player.nba_team IN (game.home_team, game.away_team)))
    LEFT JOIN public.player_game_stats stat ON stat.player_id=player.id AND stat.game_id=game.id
    LEFT JOIN private.live_feed_state feed ON feed.game_id=game.id
    WHERE (selected.game_date=p_date OR game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
      AND (game.status IS NULL OR private.lineup_game_available(game.status, game.game_status_text))
  ), all_points AS MATERIALIZED (
    SELECT fp.stat_id, fp.points
    FROM private.fantasy_points_rows(
      p_league_id,
      ARRAY(
        SELECT DISTINCT stat_id FROM (
          SELECT stat_id FROM totals_stats
          UNION ALL
          SELECT stat_id FROM line_rows WHERE stat_id IS NOT NULL
        ) u
      )
    ) fp
  ), totals AS MATERIALIZED (
    SELECT member.id, member.member_id, COALESCE(sum(ap.points), 0) AS points
    FROM members member
    LEFT JOIN totals_stats ts ON ts.id=member.id AND ts.member_id=member.member_id
    LEFT JOIN all_points ap ON ap.stat_id=ts.stat_id
    GROUP BY member.id, member.member_id
  ), lines AS MATERIALIZED (
    SELECT lr.id, jsonb_agg(jsonb_build_object(
      'playerId', lr.player_id, 'memberId', lr.member_id,
      'nbaId', lr.nba_id, 'espnId', lr.espn_id, 'team', lr.team,
      'gameId', lr.nba_game_id, 'gameDate', lr.game_date,
      'savedPoints', COALESCE(ap.points, 0),
      'savedAt', COALESCE(extract(epoch FROM lr.stats_updated_at)*1000, 0),
      'starter', lr.starter,
      'final', lr.status='Final' AND lr.stats_synced_at IS NOT NULL
    ) ORDER BY lr.member_id, lr.player_id, lr.game_id) AS data
    FROM line_rows lr
    LEFT JOIN all_points ap ON ap.stat_id=lr.stat_id
    GROUP BY lr.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.id,'homeMemberId',m.home_member_id,'awayMemberId',m.away_member_id,
    'homePoints',COALESCE(m.home_points,0),'awayPoints',COALESCE(m.away_points,0),'finalized',COALESCE(m.is_finalized,false),
    'ready',COALESCE(m.home_points,0)=home.points AND COALESCE(m.away_points,0)=away.points,
    'players',COALESCE(lines.data,'[]'::jsonb)) ORDER BY m.id),'[]'::jsonb)
  INTO v_result
  FROM matches m JOIN totals home ON home.id=m.id AND home.member_id=m.home_member_id
    JOIN totals away ON away.id=m.id AND away.member_id=m.away_member_id LEFT JOIN lines ON lines.id=m.id;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_context(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE member public.league_members%ROWTYPE; league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE;
  today date; week integer; context_version bigint; dirty boolean;
BEGIN
  IF jsonb_typeof(p_params) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'View parameters must be an object.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO member FROM public.league_members WHERE id = p_member_id AND league_id = p_league_id AND user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'This screen is not available.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO league FROM public.leagues WHERE id = p_league_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'This screen is not available.' USING ERRCODE = '42501'; END IF;
  today := (now() AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles'))::date;
  SELECT * INTO season FROM public.league_seasons WHERE league_id = p_league_id
    AND (p_params->>'seasonId' IS NULL OR id = (p_params->>'seasonId')::uuid)
    ORDER BY is_current DESC, season_year DESC LIMIT 1;
  IF p_params->>'seasonId' IS NOT NULL AND season.id IS NULL THEN RAISE EXCEPTION 'This season is not available.' USING ERRCODE = '42501'; END IF;
  IF p_params->>'weekNumber' IS NULL THEN
    SELECT week_number INTO week FROM public.season_weeks WHERE season_year = season.season_year
      ORDER BY CASE WHEN today BETWEEN week_start AND week_end THEN 0 WHEN week_start > today THEN 1 ELSE 2 END,
        CASE WHEN week_start >= today THEN week_start END, week_end DESC LIMIT 1;
  END IF;
  SELECT q.version, q.dirty INTO context_version, dirty FROM private.screen_refresh_queue q WHERE q.league_season_id = season.id;
  dirty:=COALESCE(dirty,true) OR EXISTS(SELECT 1 FROM private.league_version_pending WHERE league_id=p_league_id);
  RETURN jsonb_build_object('leagueId', p_league_id, 'memberId', p_member_id, 'league', to_jsonb(league),
    'member', to_jsonb(member), 'season', CASE WHEN season.id IS NULL THEN NULL ELSE to_jsonb(season) END,
    'seasonId', season.id, 'seasonYear', COALESCE((p_params->>'seasonYear')::integer, season.season_year, public.current_season_year_et()),
    'weekNumber', COALESCE((p_params->>'weekNumber')::integer, week), 'today', today,
    'pendingIncomingCount', CASE WHEN COALESCE((p_params->>'skipShared')::boolean, false) OR COALESCE((p_params->>'statsOnly')::boolean, false) OR COALESCE((p_params->>'skipTradeCount')::boolean, false) THEN 0
      ELSE public.get_pending_trade_count(p_member_id, p_league_id) END,
    'version', context_version, 'stale', COALESCE(dirty, true))
    || CASE WHEN p_params ? 'tradeId' THEN jsonb_build_object('tradeAnalysisStale',
      CASE WHEN private.can_read_trade((p_params->>'tradeId')::uuid) THEN
        COALESCE((SELECT published.valid_until<=now() OR published.version IS DISTINCT FROM context_version
          FROM private.trade_value_publications published JOIN public.trades trade ON trade.id=published.trade_id
          WHERE trade.id=(p_params->>'tradeId')::uuid AND trade.league_id=p_league_id
            AND trade.league_season_id=season.id),true) OR COALESCE(dirty,true)
      ELSE true END) ELSE '{}'::jsonb END;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_game_day(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; selected date; games jsonb; started_teams jsonb; opponents jsonb; stats jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  selected := COALESCE((p_params->>'date')::date, (context->>'today')::date);
  IF COALESCE((p_params->>'statsOnly')::boolean, false) THEN
    games := '[]'::jsonb;
    started_teams := '[]'::jsonb;
    opponents := '{}'::jsonb;
  ELSE
    WITH slate AS MATERIALIZED (SELECT * FROM public.nba_games WHERE game_date = selected), teams AS (
      SELECT id, home_team AS team, away_team AS opponent, true AS home, status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now() AS started FROM slate
      UNION ALL SELECT id, away_team, home_team, false, status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now() AS started FROM slate
    )
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'nba_game_id', nba_game_id, 'home_team', home_team,
        'away_team', away_team, 'home_score', home_score, 'away_score', away_score, 'status', status,
        'game_status_text', game_status_text, 'game_date', game_date, 'game_time',game_time) ORDER BY game_time, id) FROM slate WHERE nba_game_id LIKE '002%'), '[]'),
      COALESCE(jsonb_agg(DISTINCT team) FILTER (WHERE started AND team IS NOT NULL), '[]'),
      COALESCE(jsonb_object_agg(team, jsonb_build_object('opponent', opponent, 'isHome', home) ORDER BY id) FILTER (WHERE team IS NOT NULL AND opponent IS NOT NULL), '{}')
    INTO games, started_teams, opponents FROM teams;
  END IF;
  SELECT COALESCE(jsonb_object_agg(stat.player_id::text, jsonb_build_object('points', COALESCE(stat.points, 0),
    'rebounds', COALESCE(stat.rebounds, 0), 'assists', COALESCE(stat.assists, 0), 'steals', COALESCE(stat.steals, 0),
    'blocks', COALESCE(stat.blocks, 0), 'turnovers', stat.turnovers, 'threeMade', COALESCE(stat.three_pointers_made, 0),
    'fgMade', COALESCE(stat.field_goals_made, 0), 'fgAttempted', COALESCE(stat.field_goals_attempted, 0),
    'ftMade', COALESCE(stat.free_throws_made, 0), 'ftAttempted', COALESCE(stat.free_throws_attempted, 0),
    'fouls', COALESCE(stat.personal_fouls, 0), 'doubleDouble', COALESCE(stat.double_double, false),
    'tripleDouble', COALESCE(stat.triple_double, false), 'minutesPlayed', stat.minutes_played, 'didNotPlay', COALESCE(stat.did_not_play, false)) ORDER BY stat.id), '{}')
  INTO stats FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id AND game.nba_game_id LIKE '002%'
  WHERE stat.game_date = selected AND stat.player_id IN (SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(p_params->'playerIds', '[]')));
  RETURN jsonb_build_object('games', games, 'startedTeams', started_teams, 'teamMatchups', opponents, 'liveStats', stats);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_lineup(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; target uuid := COALESCE((p_params->>'targetMemberId')::uuid, p_member_id);
  selected date; today date; starters jsonb; bench jsonb; ir jsonb; taxi jsonb; days jsonb; game_day jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  context := context || jsonb_build_object('weekNumber', COALESCE((context->>'weekNumber')::integer, 1));
  IF NOT EXISTS (SELECT 1 FROM public.league_members WHERE id = target AND league_id = p_league_id) THEN
    RAISE EXCEPTION 'This lineup is not available.' USING ERRCODE = '42501'; END IF;
  today := (context->>'today')::date;
  selected := COALESCE((p_params->>'date')::date, today);
  WITH assignments AS MATERIALIZED (
    SELECT player_id, slot_type FROM public.weekly_lineups WHERE member_id = target AND league_id = p_league_id
      AND league_season_id = (context->>'seasonId')::uuid AND game_date = selected
  ), roster AS MATERIALIZED (
    SELECT * FROM public.roster_players WHERE member_id = target AND league_id = p_league_id AND league_season_id = (context->>'seasonId')::uuid
  ), needed_players AS MATERIALIZED (
    SELECT player_id FROM roster
    UNION
    SELECT player_id FROM assignments
  ), players AS MATERIALIZED (
    SELECT p.id, r.is_on_ir, r.is_on_taxi, r.id AS roster_id, jsonb_build_object('rosterPlayerId', COALESCE(r.id::text, ''),
      'assetLocks', '[]'::jsonb, 'playerId', p.id, 'displayName', COALESCE(p.display_name, ''), 'position', p.position,
      'eligiblePositions', CASE WHEN cardinality(p.eligible_positions) > 0 THEN to_jsonb(p.eligible_positions)
        WHEN p.position IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.position) END,
      'nbaTeam', p.nba_team, 'yearsExp', p.years_exp, 'careerGames', p.career_regular_season_games,
      'lineupPin', (SELECT pin FROM public.lineup_player_pins WHERE league_id = p_league_id
        AND league_season_id = (context->>'seasonId')::uuid AND member_id = target
        AND player_id = p.id AND game_date = selected),
      'injuryStatus', p.injury_status, 'nbaId', p.nba_id, 'espnId', p.espn_id) AS data
    FROM needed_players np
    JOIN public.players p ON p.id = np.player_id
    LEFT JOIN roster r ON r.player_id = p.id
  ), placed AS MATERIALIZED (
    SELECT a.*, row_number() OVER (PARTITION BY a.slot_type ORDER BY a.player_id) AS slot_number
    FROM assignments a LEFT JOIN roster r ON r.player_id = a.player_id
    WHERE a.slot_type NOT IN ('BE', 'IR') AND (selected <= today OR NOT COALESCE(r.is_on_ir OR r.is_on_taxi, false))
  ), occupied AS MATERIALIZED (
    SELECT t.slot_type, sequence.number, player.data, player.id FROM public.lineup_slot_templates t
      CROSS JOIN LATERAL generate_series(1, t.slot_count) sequence(number)
      LEFT JOIN placed a ON a.slot_type = t.slot_type AND a.slot_number = sequence.number
      LEFT JOIN players player ON player.id = a.player_id
    WHERE t.league_id = p_league_id AND t.slot_type NOT IN ('BE', 'IR')
  )
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('slotType', slot_type, 'player', data) ORDER BY slot_type, number) FROM occupied), '[]'),
    COALESCE(jsonb_agg(p.data ORDER BY p.id) FILTER (WHERE p.roster_id IS NOT NULL AND NOT p.is_on_ir AND NOT p.is_on_taxi
      AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.id = p.id)
      AND NOT (selected < today AND EXISTS (SELECT 1 FROM public.roster_transactions transaction
        WHERE transaction.member_id = target AND transaction.league_id = p_league_id AND transaction.league_season_id = (context->>'seasonId')::uuid
          AND transaction.player_id = p.id AND transaction.transaction_type IN ('fa_add', 'waiver_add', 'trade_in', 'draft_won', 'carry_over')
          AND transaction.occurred_at > ((selected + 1)::timestamp AT TIME ZONE 'America/New_York') - interval '1 millisecond'))), '[]'),
    COALESCE(jsonb_agg(p.data ORDER BY p.id) FILTER (WHERE p.is_on_ir AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.id = p.id)), '[]'),
    COALESCE(jsonb_agg(p.data ORDER BY p.id) FILTER (WHERE p.is_on_taxi AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.id = p.id)), '[]')
  INTO starters, bench, ir, taxi FROM players p;
  IF COALESCE((p_params->>'skipShared')::boolean, false) THEN
    days := '[]'::jsonb;
  ELSE
    WITH dates AS MATERIALIZED (
      SELECT generate_series(CASE WHEN week.week_number = 1 THEN date_trunc('week', week.week_start::timestamp)::date ELSE week.week_start END,
        week.week_end, interval '1 day')::date AS day FROM public.season_weeks week
        WHERE week.season_year = (context->>'seasonYear')::integer AND week.week_number = (context->>'weekNumber')::integer
      UNION
      SELECT DISTINCT game.game_date FROM public.nba_games game
        WHERE game.season_year = (context->>'seasonYear')::integer AND game.week_number = (context->>'weekNumber')::integer
          AND NOT EXISTS (SELECT 1 FROM public.season_weeks week WHERE week.season_year = (context->>'seasonYear')::integer
            AND week.week_number = (context->>'weekNumber')::integer)
    ), week_games AS MATERIALIZED (
      SELECT g.id, g.game_date, g.home_team, g.away_team
      FROM public.nba_games g
      WHERE g.season_year = (context->>'seasonYear')::integer AND g.game_date IN (SELECT day FROM dates)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('date', day, 'dayLabel', substring('SMTWTFS', extract(dow FROM day)::integer + 1, 1),
      'dateNum', extract(day FROM day), 'isToday', day = today,
      'hasGames', EXISTS (SELECT 1 FROM week_games g WHERE g.game_date = day),
      'playingTeams', COALESCE((SELECT jsonb_agg(team ORDER BY game_id, side) FROM (
        SELECT g.id AS game_id, 0 AS side, g.home_team AS team FROM week_games g WHERE g.game_date = day
        UNION ALL SELECT g.id, 1, g.away_team FROM week_games g WHERE g.game_date = day
      ) teams), '[]')) ORDER BY day), '[]') INTO days FROM dates;
  END IF;
  IF COALESCE((p_params->>'skipGameDay')::boolean, false) THEN
    game_day := jsonb_build_object('games', '[]'::jsonb, 'startedTeams', '[]'::jsonb, 'teamMatchups', '{}'::jsonb, 'liveStats', '{}'::jsonb);
  ELSE
    game_day := public.view_game_day(p_league_id, p_member_id, p_params || jsonb_build_object('date', selected,
      'statsOnly', COALESCE((p_params->>'skipShared')::boolean, false),
      'playerIds',
      COALESCE((SELECT jsonb_agg(DISTINCT id) FROM (
        SELECT item->'player'->>'playerId' AS id FROM jsonb_array_elements(starters) item
        UNION SELECT item->>'playerId' FROM jsonb_array_elements(bench || ir || taxi) item
        UNION SELECT value FROM jsonb_array_elements_text(COALESCE(p_params->'extraPlayerIds', '[]'::jsonb))) ids WHERE id IS NOT NULL), '[]')));
  END IF;
  RETURN jsonb_build_object('lockedAssets', '[]'::jsonb, 'context', context, 'date', selected, 'starters', starters, 'bench', bench, 'ir', ir, 'taxi', taxi,
    'benchSlots', COALESCE((SELECT slot_count FROM public.lineup_slot_templates WHERE league_id = p_league_id AND slot_type = 'BE'), 0),
    'weekDays', days, 'games', game_day->'games', 'startedTeams', game_day->'startedTeams', 'teamMatchups', game_day->'teamMatchups', 'liveStats', game_day->'liveStats',
    'optimizer', CASE WHEN COALESCE((p_params->>'skipShared')::boolean, false) OR COALESCE((p_params->>'skipOptimizer')::boolean, false) THEN NULL ELSE (SELECT to_jsonb(settings) FROM public.lineup_optimizer_settings settings
      WHERE settings.member_id = p_member_id AND settings.league_season_id = (context->>'seasonId')::uuid) END);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_home(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; matchup public.matchups%ROWTYPE; opponent uuid; subject uuid; selected date;
  requested_week integer := (p_params->>'weekNumber')::integer;
  mine jsonb; theirs jsonb; records jsonb; matchup_data jsonb; league_matchups jsonb; announcements jsonb; league_today date; league_week integer; basis jsonb;
  payload jsonb; lineup_key text; compact_groups jsonb; live_games jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  context := context || jsonb_build_object('version',COALESCE((SELECT version FROM public.league_versions WHERE league_id=p_league_id),0)::text);
  league_today := (now() AT TIME ZONE COALESCE(context->'league'->>'timezone', 'America/Los_Angeles'))::date;
  SELECT week_number INTO league_week FROM public.season_weeks WHERE season_year = (context->>'seasonYear')::integer
    ORDER BY CASE WHEN league_today BETWEEN week_start AND week_end THEN 0 WHEN week_start > league_today THEN 1 ELSE 2 END,
      CASE WHEN week_start >= league_today THEN week_start END, week_end DESC LIMIT 1;
  context := context || jsonb_build_object('today', league_today, 'weekNumber', COALESCE((p_params->>'weekNumber')::integer, league_week));
  p_params := p_params || jsonb_build_object('weekNumber', context->'weekNumber');
  IF p_params->>'matchupId' IS NOT NULL THEN
    SELECT * INTO matchup FROM public.matchups WHERE id=(p_params->>'matchupId')::uuid
      AND league_id=p_league_id AND league_season_id=(context->>'seasonId')::uuid AND NOT is_voided;
    IF NOT FOUND THEN RAISE EXCEPTION 'This matchup is not available.' USING ERRCODE='42501'; END IF;
    SELECT week_number INTO league_week FROM public.season_weeks
      WHERE season_year=(context->>'seasonYear')::integer
        AND COALESCE((p_params->>'date')::date,league_today) BETWEEN week_start AND week_end
        AND week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number);
    context := context || jsonb_build_object('weekNumber',COALESCE(requested_week,league_week,matchup.week_number));
    p_params := p_params || jsonb_build_object('weekNumber',context->'weekNumber');
  ELSE
    SELECT * INTO matchup FROM public.matchups WHERE league_id = p_league_id AND league_season_id = (context->>'seasonId')::uuid
    AND NOT is_voided AND p_member_id IN (home_member_id, away_member_id) AND week_number <= (context->>'weekNumber')::integer
    AND COALESCE(end_week_number, week_number) >= (context->>'weekNumber')::integer
    AND (context->'season'->>'is_current')::boolean ORDER BY week_number DESC, id LIMIT 1;
  END IF;
  IF p_params->>'section'='forecast' THEN
    RETURN jsonb_build_object('section','forecast','context',jsonb_build_object('leagueId',p_league_id,
      'seasonId',context->'seasonId','version',context->'version'),'matchup',jsonb_build_object('id',matchup.id),
      'forecast',private.compact_home_forecast(public.get_matchup_forecast(matchup.id)));
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(row)), '[]') INTO announcements FROM (SELECT * FROM public.notif_list_announcements(p_league_id) item
    WHERE item.author_member_id IS DISTINCT FROM p_member_id AND item.published_at >= now() - interval '14 days' LIMIT 5) row;
  IF matchup.id IS NULL THEN RETURN jsonb_build_object('context', context, 'matchup', NULL, 'weekDays', '[]'::jsonb,
    'leagueMatchups', '[]'::jsonb, 'myLineup', NULL, 'oppLineup', NULL, 'forecast', NULL, 'announcements', announcements,
    'todaysGames', '[]'::jsonb, 'liveStats', '{}'::jsonb, 'startedTeams', '[]'::jsonb, 'teamMatchups', '{}'::jsonb,
    'selectedDate', COALESCE(p_params->>'date', context->>'today')); END IF;
  subject := CASE WHEN p_member_id IN (matchup.home_member_id,matchup.away_member_id) THEN p_member_id ELSE matchup.home_member_id END;
  opponent := CASE WHEN matchup.home_member_id = subject THEN matchup.away_member_id ELSE matchup.home_member_id END;
  selected := COALESCE((p_params->>'date')::date, (context->>'today')::date);
  SELECT GREATEST(LEAST(selected, week_end), CASE WHEN week_number = 1 THEN date_trunc('week', week_start::timestamp)::date ELSE week_start END)
    INTO selected FROM public.season_weeks WHERE season_year = (context->>'seasonYear')::integer AND week_number = (context->>'weekNumber')::integer;
  theirs := public.view_lineup(p_league_id, p_member_id, p_params || jsonb_build_object('date', selected, 'targetMemberId', opponent, 'skipShared', true, 'skipGameDay', true));
  mine := public.view_lineup(p_league_id, p_member_id, p_params || jsonb_build_object('date', selected, 'targetMemberId', subject, 'skipTradeCount', true, 'skipOptimizer', true,
    'extraPlayerIds', COALESCE((SELECT jsonb_agg(DISTINCT id) FROM (
      SELECT item->'player'->>'playerId' AS id FROM jsonb_array_elements(theirs->'starters') item
      UNION SELECT item->>'playerId' FROM jsonb_array_elements((theirs->'bench') || (theirs->'ir') || (theirs->'taxi')) item) ids WHERE id IS NOT NULL), '[]'::jsonb)));
  SELECT jsonb_build_object('id', matchup.id, 'weekNumber', (context->>'weekNumber')::integer,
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
    'myMemberId', subject, 'opponentMemberId', opponent, 'seasonId', matchup.league_season_id, 'seasonYear', (context->>'seasonYear')::integer)
  INTO matchup_data FROM public.league_members member JOIN public.league_members other ON other.id = opponent
    LEFT JOIN public.profiles profile ON profile.id = member.user_id LEFT JOIN public.profiles other_profile ON other_profile.id = other.user_id
    LEFT JOIN public.standings_current my_standing ON my_standing.member_id = subject AND my_standing.league_season_id = (context->>'seasonId')::uuid AND (context->'season'->>'is_current')::boolean
    LEFT JOIN public.standings_current opp_standing ON opp_standing.member_id = opponent AND opp_standing.league_season_id = (context->>'seasonId')::uuid AND (context->'season'->>'is_current')::boolean
    WHERE member.id = subject;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'homeMemberId', m.home_member_id, 'awayMemberId', m.away_member_id,
    'homeTeamName', COALESCE(home.team_name, 'Home'), 'awayTeamName', COALESCE(away.team_name, 'Away'),
    'homePoints', m.home_points, 'awayPoints', m.away_points, 'isFinalized', m.is_finalized,
    'isMine', p_member_id IN (m.home_member_id, m.away_member_id)) ORDER BY p_member_id IN (m.home_member_id, m.away_member_id) DESC,
      GREATEST(COALESCE(m.home_points, 0), COALESCE(m.away_points, 0)) DESC, m.id), '[]')
  INTO league_matchups FROM public.matchups m JOIN public.league_members home ON home.id = m.home_member_id
    JOIN public.league_members away ON away.id = m.away_member_id
  WHERE m.league_id = p_league_id AND m.league_season_id = matchup.league_season_id AND NOT m.is_voided
    AND m.week_number <= (context->>'weekNumber')::integer AND COALESCE(m.end_week_number, m.week_number) >= (context->>'weekNumber')::integer;
  basis := CASE WHEN selected=league_today OR EXISTS(SELECT 1 FROM public.nba_games game
    WHERE game.season_year=(context->>'seasonYear')::integer
      AND game.week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number)
      AND (game.status='InProgress' OR game.status='Final' AND game.stats_synced_at IS NULL)) THEN private.live_score_basis(p_league_id,matchup.league_season_id,
    (context->>'weekNumber')::integer,selected,matchup.id) ELSE '[]'::jsonb END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('nba_game_id',game.nba_game_id,
    'game_date',game.game_date,'game_time',game.game_time,'status',game.status,'stats_synced_at',game.stats_synced_at)), '[]'::jsonb)
    INTO live_games FROM public.nba_games game WHERE game.season_year=(context->>'seasonYear')::integer
    AND private.lineup_game_available(game.status,game.game_status_text)
    AND (game.status<>'Final' OR game.stats_synced_at IS NULL)
    AND game.nba_game_id IN (SELECT player->>'gameId' FROM jsonb_array_elements(basis) item,
      jsonb_array_elements(item->'players') player);
  IF p_params->>'compact'='true' THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_array(item->'id',item->'homeMemberId',item->'awayMemberId',item->'homePoints',
      item->'awayPoints',item->'finalized',item->'ready',(SELECT COALESCE(jsonb_agg(jsonb_build_array(player->'playerId',
        CASE WHEN player->>'memberId'=item->>'homeMemberId' THEN 0 ELSE 1 END,player->'nbaId',player->'espnId',player->'team',
        player->'gameId',player->'savedPoints',player->'savedAt',player->'starter',player->'final',player->'gameDate')),'[]'::jsonb)
        FROM jsonb_array_elements(item->'players') player))),'[]'::jsonb)
    INTO basis FROM jsonb_array_elements(basis) item;
    context := (context-'member'-'season') || jsonb_build_object('league',jsonb_build_object('id',p_league_id,
      'timezone',context->'league'->'timezone','scoring_settings',context->'league'->'scoring_settings'));
  END IF;
  payload := jsonb_build_object('context', context, 'matchup', matchup_data, 'weekDays', mine->'weekDays', 'selectedDate', selected,
    'leagueMatchups', league_matchups, 'myLineup', mine - ARRAY['context','date','weekDays','games','optimizer','startedTeams','teamMatchups','liveStats'],
    'oppLineup', theirs - ARRAY['context','date','weekDays','games','optimizer','startedTeams','teamMatchups','liveStats'],
    'forecast', public.get_matchup_forecast(matchup.id), 'announcements', announcements, 'todaysGames', mine->'games',
    'liveStats', (mine->'liveStats') || (theirs->'liveStats'), 'startedTeams', mine->'startedTeams', 'teamMatchups', mine->'teamMatchups',
    'liveBasis',basis,'liveGames',live_games);
  IF selected IS DISTINCT FROM league_today THEN
    FOREACH lineup_key IN ARRAY ARRAY['myLineup','oppLineup'] LOOP
      WITH groups AS (SELECT key,value FROM jsonb_each(payload->lineup_key) WHERE key IN ('starters','bench','ir','taxi')),
      rows AS (SELECT key,item,ordinality,CASE WHEN key='starters' THEN item->'player' ELSE item END AS player
        FROM groups CROSS JOIN LATERAL jsonb_array_elements(value) WITH ORDINALITY AS entry(item,ordinality)),
      tagged AS (SELECT key,item,ordinality,CASE WHEN player IS NULL OR player='null'::jsonb THEN player
        ELSE player || jsonb_build_object('lineupPin', (SELECT pin FROM public.lineup_player_pins
          WHERE league_id=p_league_id AND league_season_id=(context->>'seasonId')::uuid
            AND member_id=CASE WHEN lineup_key='myLineup' THEN subject ELSE opponent END
            AND player_id=(player->>'playerId')::uuid AND game_date=league_today)) END AS player FROM rows),
      combined AS (SELECT key,jsonb_agg(CASE WHEN key='starters' THEN jsonb_set(item,'{player}',COALESCE(player,'null'::jsonb))
        ELSE player END ORDER BY ordinality) AS value FROM tagged GROUP BY key)
      SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) INTO compact_groups FROM combined;
      payload:=jsonb_set(payload,ARRAY[lineup_key],(payload->lineup_key)||compact_groups);
    END LOOP;
  END IF;
  IF p_params->>'compact'='true' THEN
    FOREACH lineup_key IN ARRAY ARRAY['myLineup','oppLineup'] LOOP
      WITH groups AS (SELECT key,value FROM jsonb_each(payload->lineup_key) WHERE key IN ('starters','bench','ir','taxi')),
      rows AS (SELECT key,item,ordinality,CASE WHEN key='starters' THEN item->'player' ELSE item END AS player
        FROM groups CROSS JOIN LATERAL jsonb_array_elements(value) WITH ORDINALITY AS entry(item,ordinality)),
      packed AS (SELECT key,item,ordinality,CASE WHEN player IS NULL OR player='null'::jsonb THEN 'null'::jsonb
        ELSE jsonb_build_array(player->'rosterPlayerId',player->'playerId',player->'displayName',player->'position',
          player->'eligiblePositions',player->'nbaTeam',player->'yearsExp',player->'careerGames',player->'injuryStatus',
          player->'nbaId',player->'espnId',player->'assetLocks',player->'lineupPin') END AS player FROM rows),
      combined AS (SELECT key,jsonb_agg(CASE WHEN key='starters' THEN jsonb_build_array(item->'slotType',player)
        ELSE player END ORDER BY ordinality) AS value FROM packed GROUP BY key)
      SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb) INTO compact_groups FROM combined;
      payload:=jsonb_set(payload,ARRAY[lineup_key],((payload->lineup_key)-'lockedAssets')||compact_groups);
    END LOOP;
    SELECT COALESCE(jsonb_object_agg(key,jsonb_build_array(value->'points',value->'rebounds',value->'assists',value->'steals',
      value->'blocks',value->'turnovers',value->'threeMade',value->'fgMade',value->'fgAttempted',value->'ftMade',
      value->'ftAttempted',value->'fouls',value->'doubleDouble',value->'tripleDouble',value->'minutesPlayed',value->'didNotPlay')),'{}'::jsonb)
      INTO compact_groups FROM jsonb_each(payload->'liveStats');
    payload:=payload||jsonb_build_object('wireVersion',1,'liveStats',compact_groups);
    payload:=jsonb_set(payload,'{forecast}',private.compact_home_forecast(payload->'forecast'));
  END IF;
  IF p_params->>'section'='scores' THEN
    RETURN (payload-ARRAY['myLineup','oppLineup','forecast','announcements'])||jsonb_build_object('section','scores',
      'context',jsonb_build_object('leagueId',p_league_id,'seasonId',context->'seasonId','version',context->'version'),
      'forecastStale',payload->'forecast'->'stale');
  END IF;
  RETURN payload;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_players(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; players jsonb; ownership jsonb; waivers jsonb; pending jsonb; transaction_state jsonb;
  week_days jsonb;
  owned_ids uuid[]; my_owned_ids uuid[]; waiver_ids_arr uuid[];
  include_ids uuid[]; exclude_ids uuid[]; page_size integer := LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 20), 1), 50);
  v_season_year integer; v_week_number integer; v_today date; v_season_id uuid; v_is_current boolean;
BEGIN
  IF p_params->>'availability' = 'mine' THEN p_params := p_params - 'statsDays'; END IF;
  context := public.view_context(p_league_id, p_member_id, p_params);
  v_season_id := (context->>'seasonId')::uuid;
  v_season_year := (context->>'seasonYear')::integer;
  v_week_number := COALESCE((context->>'weekNumber')::integer, 1);
  v_today := (now() AT TIME ZONE COALESCE(context->'league'->>'timezone', 'America/Los_Angeles'))::date;
  v_is_current := COALESCE((context->'season'->>'is_current')::boolean, false);
  SELECT COALESCE(jsonb_object_agg(r.player_id::text, jsonb_build_object('teamName', COALESCE(m.team_name, 'Team'),
      'memberId', r.member_id, 'isOnIR', r.is_on_ir, 'isOnTaxi', r.is_on_taxi)), '{}'),
    COALESCE(array_agg(r.player_id), '{}'),
    COALESCE(array_agg(r.player_id) FILTER (WHERE r.member_id = p_member_id), '{}')
    INTO ownership, owned_ids, my_owned_ids
    FROM public.roster_players r JOIN public.league_members m ON m.id = r.member_id
    WHERE r.league_id = p_league_id AND r.league_season_id = v_season_id;
  SELECT COALESCE(jsonb_object_agg(player_id::text, clears_at), '{}'),
    COALESCE(array_agg(player_id), '{}')
    INTO waivers, waiver_ids_arr FROM (
    SELECT player_id, max(clears_at) AS clears_at FROM public.waiver_wire_log WHERE league_id = p_league_id
      AND league_season_id = v_season_id AND cleared_at IS NULL AND clears_at > now()
      AND v_is_current GROUP BY player_id) logs;
  SELECT COALESCE(jsonb_agg(DISTINCT player_id), '[]') INTO pending FROM public.waiver_claims
    WHERE member_id = p_member_id AND league_id = p_league_id AND league_season_id = v_season_id
      AND status = 'pending' AND v_is_current;
  IF p_params ? 'includePlayerIds' THEN SELECT array_agg(value::uuid) INTO include_ids FROM jsonb_array_elements_text(p_params->'includePlayerIds'); END IF;
  IF p_params->>'availability' = 'rostered' THEN include_ids := owned_ids;
  ELSIF p_params->>'availability' = 'mine' THEN include_ids := my_owned_ids;
  ELSIF p_params->>'availability' = 'waivers' THEN include_ids := waiver_ids_arr;
  END IF;
  SELECT COALESCE(array_agg(value::uuid), '{}') INTO exclude_ids FROM jsonb_array_elements_text(COALESCE(p_params->'excludePlayerIds', '[]'));
  IF p_params->>'availability' IN ('available', 'free_agents') THEN
    exclude_ids := exclude_ids || owned_ids;
    IF p_params->>'availability' = 'free_agents' THEN exclude_ids := exclude_ids || waiver_ids_arr; END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(player) || jsonb_build_object('dynasty_rank', dp.dynasty_rank)), '[]') INTO players
    FROM public.view_player_search(
      p_query := COALESCE(p_params->>'query', ''), p_position := COALESCE(p_params->>'position', 'ALL'),
      p_teams := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_params->'teams', '[]'))), p_league_id := p_league_id,
      p_playing_teams := CASE WHEN p_params->>'playing' = 'today' THEN ARRAY(SELECT home_team FROM public.nba_games WHERE game_date = (context->>'today')::date UNION SELECT away_team FROM public.nba_games WHERE game_date = (context->>'today')::date) WHEN p_params ? 'playingTeams' THEN ARRAY(SELECT jsonb_array_elements_text(p_params->'playingTeams')) END,
      p_excluded_teams := CASE WHEN p_params->>'playing' = 'not_today' THEN ARRAY(SELECT home_team FROM public.nba_games WHERE game_date = (context->>'today')::date UNION SELECT away_team FROM public.nba_games WHERE game_date = (context->>'today')::date) ELSE ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_params->'excludedTeams', '[]'))) END,
      p_include_player_ids := include_ids, p_exclude_player_ids := exclude_ids,
      p_rookies_only := COALESCE((p_params->>'rookiesOnly')::boolean, false), p_health := COALESCE(p_params->>'health', 'all'),
      p_sort_by := COALESCE(p_params->>'sortBy', 'fpts'), p_sort_dir := COALESCE(p_params->>'sortDir', 'desc'),
      p_season_year := (p_params->>'seasonYear')::integer, p_limit := page_size,
      p_stats_days := (p_params->>'statsDays')::integer,
      p_offset := GREATEST(COALESCE((p_params->>'offset')::integer, 0), 0)) player
    LEFT JOIN public.players dp ON dp.id = player.id;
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
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('date', day, 'dayLabel', substring('SMTWTFS', extract(dow FROM day)::integer + 1, 1),
    'dateNum', extract(day FROM day), 'isToday', day = v_today,
    'hasGames', EXISTS (SELECT 1 FROM week_games g WHERE g.game_date = day),
    'playingTeams', COALESCE((SELECT jsonb_agg(team ORDER BY game_id, side) FROM (
      SELECT g.id AS game_id, 0 AS side, g.home_team AS team FROM week_games g WHERE g.game_date = day
      UNION ALL SELECT g.id, 1, g.away_team FROM week_games g WHERE g.game_date = day
    ) teams), '[]')) ORDER BY day), '[]') INTO week_days FROM dates;
  SELECT jsonb_build_object('leagueSeasonId', state.league_season_id, 'weekNumber', state.week_number,
    'weeklyAddLimit', state.weekly_add_limit, 'weeklyAddCount', state.weekly_add_count, 'waiverMode', state.waiver_mode,
    'faabStartingBudget', state.faab_starting_budget, 'faabBalance', state.faab_balance, 'addLimitResetsAt', state.add_limit_resets_at,
    'addLimitMessage', state.add_limit_message, 'addLimitResetsLabel', state.add_limit_resets_label) INTO transaction_state
    FROM public.get_member_transaction_state(p_member_id, p_league_id) state;
  RETURN jsonb_build_object('context', context, 'players', players, 'ownedMap',
    CASE WHEN p_params->>'availability'='free_agents' AND NOT (p_params ? 'includePlayerIds') THEN '{}'::jsonb ELSE ownership END,
    'waiverClearsAt', waivers,
    'waiverIds', to_jsonb(waiver_ids_arr), 'pendingClaimIds', pending,
    'transactionState', transaction_state, 'claims', public.view_claims(p_league_id, p_member_id, p_params || jsonb_build_object('skipShared', true))->'claims',
    'hasMore', jsonb_array_length(players) = page_size, 'weekDays', week_days,
    'visibleTotals', CASE WHEN p_params->>'statsDays' IS NOT NULL THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(totals)) FROM public.get_visible_player_totals(p_league_id,
      ARRAY(SELECT (player->>'id')::uuid FROM jsonb_array_elements(players) player),
      COALESCE((p_params->>'seasonYear')::integer, (players->0->>'stats_season_year')::integer, (context->>'seasonYear')::integer)) totals), '[]') END)
    || CASE WHEN p_params->>'statsDays' IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('statsWindow', public.stats_window((p_params->>'statsDays')::integer)) END;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_player_search(
  p_query text DEFAULT '',
  p_position text DEFAULT 'ALL',
  p_teams text[] DEFAULT '{}',
  p_league_id uuid DEFAULT NULL,
  p_playing_teams text[] DEFAULT NULL,
  p_excluded_teams text[] DEFAULT '{}',
  p_include_player_ids uuid[] DEFAULT NULL,
  p_exclude_player_ids uuid[] DEFAULT '{}',
  p_rookies_only boolean DEFAULT false,
  p_health text DEFAULT 'all',
  p_sort_by text DEFAULT 'fpts',
  p_sort_dir text DEFAULT 'desc',
  p_season_year int DEFAULT NULL,
  p_limit int DEFAULT 20,
  p_offset int DEFAULT 0,
  p_stats_days int DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  display_name text,
  nba_team text,
  "position" text,
  eligible_positions text[],
  status text,
  injury_status text,
  headshot_url text,
  nba_id text,
  years_exp int,
  avg_fantasy_points numeric,
  avg_points numeric,
  avg_rebounds numeric,
  avg_assists numeric,
  avg_steals numeric,
  avg_blocks numeric,
  avg_turnovers numeric,
  avg_three_pointers_made numeric,
  avg_minutes_played numeric,
  games_played int,
  projection_fantasy_points numeric,
  projection_source text,
  projection_source_label text,
  projection_view text,
  projection_fetched_at timestamptz,
  projection_date date,
  projection_opponent text,
  projection_minutes numeric,
  projection_points numeric,
  projection_rebounds numeric,
  projection_assists numeric,
  projection_steals numeric,
  projection_blocks numeric,
  projection_three_pointers_made numeric,
  projection_turnovers numeric,
  projection_status text,
  stats_season_year int,
  career_regular_season_games int,
  birthdate date,
  age int,
  injury_reason text,
  injury_expected_return text
)
LANGUAGE plpgsql
STABLE
SET search_path = public, extensions
SET plan_cache_mode = force_generic_plan
AS $$
#variable_conflict use_column
DECLARE
  v_stats_season int;
  v_current_season int := public.current_season_year_et();
BEGIN
PERFORM public.stats_window(p_stats_days);
v_stats_season := COALESCE(CASE WHEN p_stats_days IS NOT NULL THEN v_current_season ELSE p_season_year END, CASE WHEN EXISTS (
  SELECT 1
  FROM public.nba_games g
  WHERE g.season_year = v_current_season
    AND public.is_regular_season_game_id(g.nba_game_id)
    AND (g.status = 'Final' OR EXISTS (
      SELECT 1 FROM public.player_game_stats s
      WHERE s.game_id = g.id
        AND NOT s.did_not_play
        AND (s.minutes_played > 0 OR s.points > 0 OR s.rebounds > 0
          OR s.assists > 0 OR s.steals > 0 OR s.blocks > 0
          OR s.turnovers > 0 OR s.field_goals_attempted > 0
          OR s.free_throws_attempted > 0)
    ))
) THEN v_current_season ELSE v_current_season - 1 END);
IF p_stats_days IS NULL AND v_stats_season = v_current_season AND p_sort_by = 'fpts' AND p_sort_dir <> 'asc' THEN
  RETURN QUERY
  WITH args AS (
    SELECT
      NULLIF(trim(COALESCE(p_query, '')), '') AS query_text,
      CASE COALESCE(p_position, 'ALL')
        WHEN 'ALL' THEN ARRAY[]::text[]
        WHEN 'G' THEN ARRAY['PG', 'SG']::text[]
        WHEN 'F' THEN ARRAY['SF', 'PF']::text[]
        ELSE ARRAY[p_position]::text[]
      END AS pos_filter,
      CASE
        WHEN p_playing_teams IS NOT NULL AND cardinality(COALESCE(p_teams, '{}')) > 0 THEN
            ARRAY(
              SELECT explicit_team
              FROM unnest(COALESCE(p_teams, '{}')) AS explicit_team
              WHERE explicit_team = ANY(COALESCE(p_playing_teams, '{}'))
              ORDER BY explicit_team
            )
        WHEN p_playing_teams IS NOT NULL THEN COALESCE(p_playing_teams, '{}')
        ELSE COALESCE(p_teams, '{}')
      END AS effective_teams,
      (p_playing_teams IS NOT NULL OR cardinality(COALESCE(p_teams, '{}')) > 0) AS team_filter_active,
      COALESCE(p_excluded_teams, '{}') AS excluded_teams,
      COALESCE(p_exclude_player_ids, '{}') AS exclude_player_ids,
      LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100) AS page_limit,
      GREATEST(COALESCE(p_offset, 0), 0) AS page_offset
  ),
  paged_rows AS MATERIALIZED (
    SELECT
      p.id,
      COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) AS display_name,
      p.nba_team,
      p.position::text AS "position",
      p.eligible_positions AS raw_eligible_positions,
      p.status,
      p.injury_status,
      p.headshot_url,
      p.nba_id,
      p.years_exp,
      p.dynasty_rank,
      p.career_regular_season_games,
      p.birthdate,
      p.injury_reason,
      p.injury_expected_return,
      cached.avg_fantasy_points,
      cached.averages,
      (cached.averages->>'games_played')::int AS games_played
    FROM args
    JOIN public.players AS p ON true
    LEFT JOIN public.player_season_averages AS cached
      ON cached.league_id = p_league_id AND cached.season_year = v_stats_season AND cached.player_id = p.id AND cached.averages IS NOT NULL
    WHERE
      (args.query_text IS NULL OR p.display_name ILIKE ('%' || args.query_text || '%'))
      AND (cardinality(args.pos_filter) = 0 OR EXISTS (
        SELECT 1 FROM unnest(p.eligible_positions) AS player_position WHERE player_position::text = ANY(args.pos_filter)
      ))
      AND (NOT args.team_filter_active OR (cardinality(args.effective_teams) > 0 AND p.nba_team = ANY(args.effective_teams)))
      AND (cardinality(args.excluded_teams) = 0 OR p.nba_team IS NULL OR p.nba_team <> ALL(args.excluded_teams))
      AND (p_include_player_ids IS NULL OR p.id = ANY(p_include_player_ids))
      AND (cardinality(args.exclude_player_ids) = 0 OR p.id <> ALL(args.exclude_player_ids))
      AND (NOT p_rookies_only OR p.years_exp = 0)
      AND CASE COALESCE(p_health, 'all')
        WHEN 'healthy' THEN p.injury_status IS NULL
        WHEN 'gtd' THEN p.injury_status = ANY(ARRAY['GTD', 'DTD', 'Questionable', 'Game Time Decision'])
        WHEN 'out' THEN p.injury_status = ANY(ARRAY['Out', 'OUT', 'O'])
        WHEN 'ir' THEN p.injury_status = ANY(ARRAY['IR', 'IR-LTI'])
        ELSE true
      END
    ORDER BY
      cached.avg_fantasy_points DESC NULLS LAST,
      COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) ASC,
      p.id ASC
    LIMIT (SELECT page_limit FROM args)
    OFFSET (SELECT page_offset FROM args)
  ),
  paged_base AS MATERIALIZED (
    SELECT paged_rows.*, row_number() OVER () AS page_rank FROM paged_rows
  ),
  projection AS (
    SELECT *
    FROM public.get_league_projection_rows(
      p_league_id,
      v_stats_season,
      (timezone('America/New_York', now()))::date,
      'today',
      COALESCE((SELECT array_agg(paged_base.id ORDER BY paged_base.id) FROM paged_base), ARRAY[]::uuid[]),
      (SELECT page_limit FROM args),
      0
    )
    WHERE p_league_id IS NOT NULL
  )
  SELECT
    pb.id, pb.display_name, pb.nba_team, pb."position", ARRAY(SELECT pos::text FROM unnest(pb.raw_eligible_positions) AS pos), pb.status, pb.injury_status,
    pb.headshot_url, pb.nba_id, pb.years_exp, pb.avg_fantasy_points,
    (pb.averages->>'avg_points')::numeric, (pb.averages->>'avg_rebounds')::numeric,
    (pb.averages->>'avg_assists')::numeric, (pb.averages->>'avg_steals')::numeric,
    (pb.averages->>'avg_blocks')::numeric, (pb.averages->>'avg_turnovers')::numeric,
    (pb.averages->>'avg_three_pointers_made')::numeric, (pb.averages->>'avg_minutes_played')::numeric,
    pb.games_played,
    proj.projection_fantasy_points, proj.projection_source, proj.projection_source_label, proj.projection_view,
    proj.projection_fetched_at, proj.projection_date, proj.next_game_opponent AS projection_opponent,
    proj.projection_minutes, proj.projection_points, proj.projection_rebounds, proj.projection_assists,
    proj.projection_steals, proj.projection_blocks, proj.projection_three_pointers_made, proj.projection_turnovers,
    proj.projection_status, v_stats_season, pb.career_regular_season_games, pb.birthdate,
    extract(year FROM age((now() AT TIME ZONE 'America/Los_Angeles')::date, pb.birthdate))::int,
    pb.injury_reason, pb.injury_expected_return
  FROM paged_base pb
  LEFT JOIN projection AS proj ON proj.player_id = pb.id
  ORDER BY pb.page_rank;
  RETURN;
END IF;
IF p_stats_days IS NULL AND v_stats_season = v_current_season THEN
  RETURN QUERY
  WITH args AS (
    SELECT
      NULLIF(trim(COALESCE(p_query, '')), '') AS query_text,
      CASE COALESCE(p_position, 'ALL')
        WHEN 'ALL' THEN ARRAY[]::text[]
        WHEN 'G' THEN ARRAY['PG', 'SG']::text[]
        WHEN 'F' THEN ARRAY['SF', 'PF']::text[]
        ELSE ARRAY[p_position]::text[]
      END AS pos_filter,
      CASE
        WHEN p_playing_teams IS NOT NULL AND cardinality(COALESCE(p_teams, '{}')) > 0 THEN
            ARRAY(
              SELECT explicit_team
              FROM unnest(COALESCE(p_teams, '{}')) AS explicit_team
              WHERE explicit_team = ANY(COALESCE(p_playing_teams, '{}'))
              ORDER BY explicit_team
            )
        WHEN p_playing_teams IS NOT NULL THEN COALESCE(p_playing_teams, '{}')
        ELSE COALESCE(p_teams, '{}')
      END AS effective_teams,
      (p_playing_teams IS NOT NULL OR cardinality(COALESCE(p_teams, '{}')) > 0) AS team_filter_active,
      COALESCE(p_excluded_teams, '{}') AS excluded_teams,
      COALESCE(p_exclude_player_ids, '{}') AS exclude_player_ids,
      LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100) AS page_limit,
      GREATEST(COALESCE(p_offset, 0), 0) AS page_offset
  ),
  paged_rows AS MATERIALIZED (
    SELECT
      p.id,
      COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) AS display_name,
      p.nba_team,
      p.position::text AS "position",
      p.eligible_positions AS raw_eligible_positions,
      p.status,
      p.injury_status,
      p.headshot_url,
      p.nba_id,
      p.years_exp,
      p.dynasty_rank,
      p.career_regular_season_games,
      p.birthdate,
      p.injury_reason,
      p.injury_expected_return,
      cached.avg_fantasy_points,
      cached.averages,
      (cached.averages->>'games_played')::int AS games_played
    FROM args
    JOIN public.players AS p ON true
    LEFT JOIN public.player_season_averages AS cached
      ON cached.league_id = p_league_id AND cached.season_year = v_stats_season AND cached.player_id = p.id AND cached.averages IS NOT NULL
    WHERE
      (args.query_text IS NULL OR p.display_name ILIKE ('%' || args.query_text || '%'))
      AND (cardinality(args.pos_filter) = 0 OR EXISTS (
        SELECT 1 FROM unnest(p.eligible_positions) AS player_position WHERE player_position::text = ANY(args.pos_filter)
      ))
      AND (NOT args.team_filter_active OR (cardinality(args.effective_teams) > 0 AND p.nba_team = ANY(args.effective_teams)))
      AND (cardinality(args.excluded_teams) = 0 OR p.nba_team IS NULL OR p.nba_team <> ALL(args.excluded_teams))
      AND (p_include_player_ids IS NULL OR p.id = ANY(p_include_player_ids))
      AND (cardinality(args.exclude_player_ids) = 0 OR p.id <> ALL(args.exclude_player_ids))
      AND (NOT p_rookies_only OR p.years_exp = 0)
      AND CASE COALESCE(p_health, 'all')
        WHEN 'healthy' THEN p.injury_status IS NULL
        WHEN 'gtd' THEN p.injury_status = ANY(ARRAY['GTD', 'DTD', 'Questionable', 'Game Time Decision'])
        WHEN 'out' THEN p.injury_status = ANY(ARRAY['Out', 'OUT', 'O'])
        WHEN 'ir' THEN p.injury_status = ANY(ARRAY['IR', 'IR-LTI'])
        ELSE true
      END
    ORDER BY
      CASE WHEN p_sort_by = 'dynasty' THEN p.dynasty_rank END ASC NULLS LAST,
      CASE WHEN p_sort_by = 'dynasty' AND p.dynasty_rank IS NULL THEN cached.avg_fantasy_points END DESC NULLS LAST,
      CASE WHEN p_sort_by = 'fpts' AND p_sort_dir = 'asc' THEN cached.avg_fantasy_points END ASC NULLS LAST,
      CASE WHEN p_sort_by = 'fpts' AND p_sort_dir <> 'asc' THEN cached.avg_fantasy_points END DESC NULLS LAST,
      CASE WHEN p_sort_by = 'min' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_minutes_played')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'min' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_minutes_played')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'pts' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_points')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'pts' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_points')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'reb' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_rebounds')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'reb' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_rebounds')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'ast' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_assists')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'ast' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_assists')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'stl' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_steals')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'stl' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_steals')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'blk' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_blocks')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'blk' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_blocks')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'tpm' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_three_pointers_made')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'tpm' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_three_pointers_made')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'to' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'avg_turnovers')::numeric, 0) END ASC,
      CASE WHEN p_sort_by = 'to' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'avg_turnovers')::numeric, 0) END DESC,
      CASE WHEN p_sort_by = 'gp' AND p_sort_dir = 'asc' THEN COALESCE((cached.averages->>'games_played')::int, 0) END ASC,
      CASE WHEN p_sort_by = 'gp' AND p_sort_dir <> 'asc' THEN COALESCE((cached.averages->>'games_played')::int, 0) END DESC,
      CASE WHEN p_sort_by = 'age' AND p_sort_dir = 'asc' THEN p.birthdate END DESC NULLS LAST,
      CASE WHEN p_sort_by = 'age' AND p_sort_dir <> 'asc' THEN p.birthdate END ASC NULLS LAST,
      COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) ASC,
      p.id ASC
    LIMIT (SELECT page_limit FROM args)
    OFFSET (SELECT page_offset FROM args)
  ),
  paged_base AS MATERIALIZED (
    SELECT paged_rows.*, row_number() OVER () AS page_rank FROM paged_rows
  ),
  projection AS (
    SELECT *
    FROM public.get_league_projection_rows(
      p_league_id,
      v_stats_season,
      (timezone('America/New_York', now()))::date,
      'today',
      COALESCE((SELECT array_agg(paged_base.id ORDER BY paged_base.id) FROM paged_base), ARRAY[]::uuid[]),
      (SELECT page_limit FROM args),
      0
    )
    WHERE p_league_id IS NOT NULL
  )
  SELECT
    pb.id, pb.display_name, pb.nba_team, pb."position", ARRAY(SELECT pos::text FROM unnest(pb.raw_eligible_positions) AS pos), pb.status, pb.injury_status,
    pb.headshot_url, pb.nba_id, pb.years_exp, pb.avg_fantasy_points,
    (pb.averages->>'avg_points')::numeric, (pb.averages->>'avg_rebounds')::numeric,
    (pb.averages->>'avg_assists')::numeric, (pb.averages->>'avg_steals')::numeric,
    (pb.averages->>'avg_blocks')::numeric, (pb.averages->>'avg_turnovers')::numeric,
    (pb.averages->>'avg_three_pointers_made')::numeric, (pb.averages->>'avg_minutes_played')::numeric,
    pb.games_played,
    proj.projection_fantasy_points, proj.projection_source, proj.projection_source_label, proj.projection_view,
    proj.projection_fetched_at, proj.projection_date, proj.next_game_opponent AS projection_opponent,
    proj.projection_minutes, proj.projection_points, proj.projection_rebounds, proj.projection_assists,
    proj.projection_steals, proj.projection_blocks, proj.projection_three_pointers_made, proj.projection_turnovers,
    proj.projection_status, v_stats_season, pb.career_regular_season_games, pb.birthdate,
    extract(year FROM age((now() AT TIME ZONE 'America/Los_Angeles')::date, pb.birthdate))::int,
    pb.injury_reason, pb.injury_expected_return
  FROM paged_base pb
  LEFT JOIN projection AS proj ON proj.player_id = pb.id
  ORDER BY pb.page_rank;
  RETURN;
END IF;
RETURN QUERY
WITH args AS (
  SELECT
    NULLIF(trim(COALESCE(p_query, '')), '') AS query_text,
    CASE COALESCE(p_position, 'ALL')
      WHEN 'ALL' THEN ARRAY[]::text[]
      WHEN 'G' THEN ARRAY['PG', 'SG']::text[]
      WHEN 'F' THEN ARRAY['SF', 'PF']::text[]
      ELSE ARRAY[p_position]::text[]
    END AS pos_filter,
    CASE
      WHEN p_playing_teams IS NOT NULL AND cardinality(COALESCE(p_teams, '{}')) > 0 THEN
          ARRAY(
            SELECT explicit_team
            FROM unnest(COALESCE(p_teams, '{}')) AS explicit_team
            WHERE explicit_team = ANY(COALESCE(p_playing_teams, '{}'))
            ORDER BY explicit_team
          )
      WHEN p_playing_teams IS NOT NULL THEN COALESCE(p_playing_teams, '{}')
      ELSE COALESCE(p_teams, '{}')
    END AS effective_teams,
    (p_playing_teams IS NOT NULL OR cardinality(COALESCE(p_teams, '{}')) > 0) AS team_filter_active,
    COALESCE(p_excluded_teams, '{}') AS excluded_teams,
    COALESCE(p_exclude_player_ids, '{}') AS exclude_player_ids,
    LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100) AS page_limit,
    GREATEST(COALESCE(p_offset, 0), 0) AS page_offset
),
current_averages AS MATERIALIZED (
  SELECT player_id, season_year, avg_fantasy_points, jsonb_build_object(
    'avg_points', avg_points, 'avg_rebounds', avg_rebounds, 'avg_assists', avg_assists,
    'avg_steals', avg_steals, 'avg_blocks', avg_blocks, 'avg_turnovers', avg_turnovers,
    'avg_three_pointers_made', avg_three_pointers_made, 'avg_minutes_played', avg_minutes_played,
    'games_played', games_played) AS averages
  FROM public.player_window_averages(p_league_id, p_stats_days, p_include_player_ids)
  WHERE p_stats_days IS NOT NULL
  UNION ALL
  SELECT cached.player_id, cached.season_year, cached.avg_fantasy_points, cached.averages
  FROM public.player_season_averages cached
  WHERE p_stats_days IS NULL AND cached.league_id = p_league_id AND cached.season_year = v_stats_season
    AND v_stats_season = v_current_season AND cached.averages IS NOT NULL
    AND (p_include_player_ids IS NULL OR cached.player_id = ANY(p_include_player_ids))
),
season_averages AS (
  SELECT player_id, season_year, averages FROM current_averages
  UNION ALL
  SELECT player_id, season_year, jsonb_build_object(
    'avg_points', avg_points, 'avg_rebounds', avg_rebounds, 'avg_assists', avg_assists,
    'avg_steals', avg_steals, 'avg_blocks', avg_blocks, 'avg_turnovers', avg_turnovers,
    'avg_three_pointers_made', avg_three_pointers_made, 'avg_minutes_played', avg_minutes_played,
    'games_played', games_played) AS averages
  FROM public.mv_player_season_averages
  WHERE p_stats_days IS NULL AND season_year = v_stats_season AND v_stats_season <> v_current_season
),
season_averages_filtered AS MATERIALIZED (
  SELECT * FROM season_averages WHERE p_stats_days IS NOT NULL OR season_year = v_stats_season
),
league_scores AS MATERIALIZED (
  SELECT fp.player_id, fp.avg_fantasy_points
  FROM public.v_player_avg_fantasy_points AS fp
  WHERE p_stats_days IS NULL AND fp.league_id = p_league_id
    AND fp.season_year = v_stats_season
    AND v_stats_season <> v_current_season
    AND (p_include_player_ids IS NULL OR fp.player_id = ANY(p_include_player_ids))
),
score_source AS (
  SELECT player_id, avg_fantasy_points FROM current_averages
  UNION ALL
  SELECT fp.player_id, fp.avg_fantasy_points
  FROM public.v_player_avg_fantasy_points AS fp
  WHERE p_stats_days IS NULL AND fp.league_id = p_league_id
    AND fp.season_year = v_stats_season
    AND v_stats_season <> v_current_season
    AND NOT COALESCE(p_health IN ('healthy', 'gtd', 'out', 'ir'), false)
  UNION ALL
  SELECT fp.player_id, fp.avg_fantasy_points
  FROM league_scores AS fp
  WHERE p_health IN ('healthy', 'gtd', 'out', 'ir')
),
filtered_base AS (
  SELECT
    p.id,
    COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) AS display_name,
    p.nba_team,
    p.position::text AS "position",
    ARRAY(SELECT pos::text FROM unnest(p.eligible_positions) AS pos) AS eligible_positions,
    p.status,
    p.injury_status,
    p.headshot_url,
    p.nba_id,
    p.years_exp,
    p.dynasty_rank,
    p.career_regular_season_games,
    p.birthdate,
    p.injury_reason,
    p.injury_expected_return,
    fp.avg_fantasy_points,
    avg.averages,
    CASE WHEN p_stats_days IS NOT NULL THEN COALESCE((avg.averages->>'games_played')::int, 0) ELSE (avg.averages->>'games_played')::int END AS games_played
  FROM args
  JOIN public.players AS p ON true
  LEFT JOIN season_averages_filtered AS avg
    ON avg.player_id = p.id
  LEFT JOIN score_source AS fp
    ON fp.player_id = p.id
  WHERE
    (args.query_text IS NULL OR p.display_name ILIKE ('%' || args.query_text || '%'))
    AND (cardinality(args.pos_filter) = 0 OR EXISTS (
      SELECT 1
      FROM unnest(p.eligible_positions) AS player_position
      WHERE player_position::text = ANY(args.pos_filter)
    ))
    AND (NOT args.team_filter_active OR (cardinality(args.effective_teams) > 0 AND p.nba_team = ANY(args.effective_teams)))
    AND (cardinality(args.excluded_teams) = 0 OR p.nba_team IS NULL OR p.nba_team <> ALL(args.excluded_teams))
    AND (p_include_player_ids IS NULL OR p.id = ANY(p_include_player_ids))
    AND (cardinality(args.exclude_player_ids) = 0 OR p.id <> ALL(args.exclude_player_ids))
    AND (NOT p_rookies_only OR p.years_exp = 0)
    AND CASE COALESCE(p_health, 'all')
      WHEN 'healthy' THEN p.injury_status IS NULL
      WHEN 'gtd' THEN p.injury_status = ANY(ARRAY['GTD', 'DTD', 'Questionable', 'Game Time Decision'])
      WHEN 'out' THEN p.injury_status = ANY(ARRAY['Out', 'OUT', 'O'])
      WHEN 'ir' THEN p.injury_status = ANY(ARRAY['IR', 'IR-LTI'])
      ELSE true
    END
),
paged_base AS (
  SELECT *
  FROM (
    SELECT
      filtered_base.*,
      row_number() OVER (
        ORDER BY
          CASE WHEN p_sort_by = 'dynasty' THEN filtered_base.dynasty_rank END ASC NULLS LAST,
          CASE WHEN p_sort_by = 'dynasty' AND filtered_base.dynasty_rank IS NULL THEN filtered_base.avg_fantasy_points END DESC NULLS LAST,
          CASE WHEN p_sort_by = 'fpts' AND p_sort_dir = 'asc' THEN filtered_base.avg_fantasy_points END ASC NULLS LAST,
          CASE WHEN p_sort_by = 'fpts' AND p_sort_dir <> 'asc' THEN filtered_base.avg_fantasy_points END DESC NULLS LAST,
          CASE WHEN p_sort_by = 'min' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_minutes_played')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'min' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_minutes_played')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'pts' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_points')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'pts' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_points')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'reb' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_rebounds')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'reb' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_rebounds')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'ast' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_assists')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'ast' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_assists')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'stl' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_steals')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'stl' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_steals')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'blk' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_blocks')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'blk' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_blocks')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'tpm' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_three_pointers_made')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'tpm' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_three_pointers_made')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'to' AND p_sort_dir = 'asc' THEN COALESCE((filtered_base.averages->>'avg_turnovers')::numeric, 0) END ASC,
          CASE WHEN p_sort_by = 'to' AND p_sort_dir <> 'asc' THEN COALESCE((filtered_base.averages->>'avg_turnovers')::numeric, 0) END DESC,
          CASE WHEN p_sort_by = 'gp' AND p_sort_dir = 'asc' THEN COALESCE(filtered_base.games_played, 0) END ASC,
          CASE WHEN p_sort_by = 'gp' AND p_sort_dir <> 'asc' THEN COALESCE(filtered_base.games_played, 0) END DESC,
          CASE WHEN p_sort_by = 'age' AND p_sort_dir = 'asc' THEN filtered_base.birthdate END DESC NULLS LAST,
          CASE WHEN p_sort_by = 'age' AND p_sort_dir <> 'asc' THEN filtered_base.birthdate END ASC NULLS LAST,
          filtered_base.display_name ASC,
          filtered_base.id ASC
      ) AS page_rank
    FROM filtered_base
  ) ranked_base
  ORDER BY page_rank
  LIMIT (SELECT page_limit FROM args)
  OFFSET (SELECT page_offset FROM args)
),
projection AS (
  SELECT *
  FROM public.get_league_projection_rows(
    p_league_id,
    v_stats_season,
    (timezone('America/New_York', now()))::date,
    'today',
    COALESCE((SELECT array_agg(paged_base.id ORDER BY paged_base.id) FROM paged_base), ARRAY[]::uuid[]),
    (SELECT page_limit FROM args),
    0
  )
  WHERE p_league_id IS NOT NULL
)
SELECT
  pb.id,
  pb.display_name,
  pb.nba_team,
  pb."position",
  pb.eligible_positions,
  pb.status,
  pb.injury_status,
  pb.headshot_url,
  pb.nba_id,
  pb.years_exp,
  pb.avg_fantasy_points,
  (pb.averages->>'avg_points')::numeric,
  (pb.averages->>'avg_rebounds')::numeric,
  (pb.averages->>'avg_assists')::numeric,
  (pb.averages->>'avg_steals')::numeric,
  (pb.averages->>'avg_blocks')::numeric,
  (pb.averages->>'avg_turnovers')::numeric,
  (pb.averages->>'avg_three_pointers_made')::numeric,
  (pb.averages->>'avg_minutes_played')::numeric,
  pb.games_played,
  proj.projection_fantasy_points,
  proj.projection_source,
  proj.projection_source_label,
  proj.projection_view,
  proj.projection_fetched_at,
  proj.projection_date,
  proj.next_game_opponent AS projection_opponent,
  proj.projection_minutes,
  proj.projection_points,
  proj.projection_rebounds,
  proj.projection_assists,
  proj.projection_steals,
  proj.projection_blocks,
  proj.projection_three_pointers_made,
  proj.projection_turnovers,
  proj.projection_status,
  v_stats_season,
  pb.career_regular_season_games,
  pb.birthdate,
  extract(year FROM age((now() AT TIME ZONE 'America/Los_Angeles')::date,pb.birthdate))::int,
  pb.injury_reason,
  pb.injury_expected_return
FROM paged_base pb
LEFT JOIN projection AS proj
  ON proj.player_id = pb.id
ORDER BY pb.page_rank;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_trades(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; refs jsonb; rows jsonb; page_size integer := LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 40), 1), 99);
  has_more boolean; next_cursor jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  IF COALESCE(p_params->>'tab', 'offers') = 'history' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(ref)), '[]') INTO refs FROM (
      SELECT trade.id AS trade_id, jsonb_build_object('proposedAt', trade.proposed_at, 'tradeId', trade.id)::text AS cursor_token
      FROM public.trades trade
      WHERE trade.league_id = p_league_id AND trade.status <> 'pending'
        AND (trade.status IN ('accepted', 'completed') OR EXISTS (SELECT 1 FROM public.trade_participants participant
          WHERE participant.trade_id = trade.id AND participant.member_id = p_member_id))
        AND (p_params->>'cursor' IS NULL OR (trade.proposed_at, trade.id) < (
          ((p_params->>'cursor')::jsonb->>'proposedAt')::timestamptz, ((p_params->>'cursor')::jsonb->>'tradeId')::uuid))
      ORDER BY trade.proposed_at DESC, trade.id DESC LIMIT page_size + 1) ref;
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(ref)), '[]') INTO refs FROM public.get_trade_page_refs(p_member_id, p_league_id, page_size + 1, p_params->>'cursor') ref;
  END IF;
  has_more := jsonb_array_length(refs) > page_size;
  IF jsonb_array_length(refs)=0 THEN rows:='[]'::jsonb;
  ELSE
  rows := public.get_trade_cards(p_league_id,p_member_id,ARRAY(
    SELECT (ref->>'trade_id')::uuid FROM jsonb_array_elements(refs) WITH ORDINALITY refs(ref,ordinal)
    WHERE ordinal<=page_size ORDER BY ordinal));
  END IF;
  IF has_more THEN next_cursor := jsonb_build_object('token', refs->(page_size - 1)->>'cursor_token'); END IF;
  RETURN jsonb_build_object('context', context, 'trades', rows, 'hasMore', has_more, 'nextCursor', next_cursor,
    'pendingIncomingCount', context->'pendingIncomingCount',
    'block', public.view_trade_block(p_league_id, p_member_id, p_params || jsonb_build_object('blockOnly', true))->'block',
    'members', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'team_name', team_name, 'role', role) ORDER BY id)
      FROM public.league_members WHERE league_id = p_league_id), '[]'));
END;
$$;
