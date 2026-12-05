CREATE INDEX IF NOT EXISTS idx_fantasypros_run_player ON public.fantasypros_projection_rows(run_id, player_id) WHERE match_status = 'matched';
CREATE INDEX IF NOT EXISTS idx_sleeper_season_player_date ON public.sleeper_projection_rows(season_year, player_id, game_date);
CREATE INDEX IF NOT EXISTS idx_weekly_lineups_starter_cover ON public.weekly_lineups(league_id, league_season_id, member_id, week_number, game_date, player_id) WHERE slot_type NOT IN ('BE', 'IR');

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
      ELSE COALESCE((SELECT count(*)
        FROM public.trades AS trade
        JOIN public.trade_participants AS participant
          ON participant.trade_id = trade.id
         AND participant.member_id = p_member_id
         AND participant.accepted_at IS NULL
        WHERE trade.league_id = p_league_id
          AND trade.status = 'pending'::public.trade_status
          AND EXISTS (SELECT 1 FROM public.league_seasons AS cur_season
            WHERE cur_season.id = trade.league_season_id AND cur_season.is_current)), 0) END,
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

CREATE OR REPLACE FUNCTION private.live_score_basis(p_league_id uuid, p_season_id uuid, p_week integer, p_date date, p_detail_matchup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  v_result jsonb;
  v_season_year integer;
  v_scoring jsonb;
  c_pts numeric; c_reb numeric; c_ast numeric; c_stl numeric; c_blk numeric; c_tov numeric;
  c_tpm numeric; c_fgm numeric; c_fga numeric; c_ftm numeric; c_fta numeric; c_dd numeric; c_td numeric;
BEGIN
  SELECT ls.season_year, l.scoring_settings
  INTO v_season_year, v_scoring
  FROM public.league_seasons ls
  JOIN public.leagues l ON l.id = p_league_id
  WHERE ls.id = p_season_id;

  c_pts := COALESCE((v_scoring->>'points')::numeric, 0);
  c_reb := COALESCE((v_scoring->>'rebounds')::numeric, 0);
  c_ast := COALESCE((v_scoring->>'assists')::numeric, 0);
  c_stl := COALESCE((v_scoring->>'steals')::numeric, 0);
  c_blk := COALESCE((v_scoring->>'blocks')::numeric, 0);
  c_tov := COALESCE((v_scoring->>'turnovers')::numeric, 0);
  c_tpm := COALESCE((v_scoring->>'three_pointers_made')::numeric, 0);
  c_fgm := COALESCE((v_scoring->>'field_goals_made')::numeric, 0);
  c_fga := COALESCE((v_scoring->>'field_goals_attempted')::numeric, 0);
  c_ftm := COALESCE((v_scoring->>'free_throws_made')::numeric, 0);
  c_fta := COALESCE((v_scoring->>'free_throws_attempted')::numeric, 0);
  c_dd := COALESCE((v_scoring->>'double_double')::numeric, 0);
  c_td := COALESCE((v_scoring->>'triple_double')::numeric, 0);

  WITH matches AS MATERIALIZED (
    SELECT m.* FROM public.matchups m WHERE m.league_id=p_league_id AND m.league_season_id=p_season_id
      AND NOT m.is_voided AND m.week_number<=p_week AND COALESCE(m.end_week_number,m.week_number)>=p_week
  ), members AS MATERIALIZED (
    SELECT id, home_member_id AS member_id FROM matches UNION ALL SELECT id, away_member_id FROM matches
  ), week_bounds AS MATERIALIZED (
    SELECT week.week_number, week.week_start, week.week_end
    FROM public.season_weeks week
    WHERE week.season_year=v_season_year
      AND week.week_number BETWEEN (SELECT min(week_number) FROM matches) AND (SELECT max(COALESCE(end_week_number, week_number)) FROM matches)
  ), lineup_rows AS MATERIALIZED (
    SELECT m.id, member.member_id, lineup.player_id, lineup.game_date, lineup.week_number
    FROM matches m JOIN members member ON member.id=m.id
    JOIN public.weekly_lineups lineup ON lineup.league_id=p_league_id AND lineup.league_season_id=p_season_id
      AND lineup.member_id=member.member_id AND lineup.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number)
      AND lineup.slot_type NOT IN ('BE','IR')
  ), totals AS MATERIALIZED (
    SELECT member.id, member.member_id, COALESCE(sum(
      CASE WHEN game.id IS NOT NULL THEN round(
        COALESCE(stat.points,0)*c_pts + COALESCE(stat.rebounds,0)*c_reb + COALESCE(stat.assists,0)*c_ast +
        COALESCE(stat.steals,0)*c_stl + COALESCE(stat.blocks,0)*c_blk + COALESCE(stat.turnovers,0)*c_tov +
        COALESCE(stat.three_pointers_made,0)*c_tpm + COALESCE(stat.field_goals_made,0)*c_fgm +
        COALESCE(stat.field_goals_attempted,0)*c_fga + COALESCE(stat.free_throws_made,0)*c_ftm +
        COALESCE(stat.free_throws_attempted,0)*c_fta +
        CASE WHEN stat.double_double THEN c_dd ELSE 0 END +
        CASE WHEN stat.triple_double THEN c_td ELSE 0 END, 2) ELSE 0 END
    ), 0) AS points
    FROM members member
    LEFT JOIN lineup_rows lr ON lr.id=member.id AND lr.member_id=member.member_id
    LEFT JOIN week_bounds wb ON wb.week_number=lr.week_number AND lr.game_date BETWEEN wb.week_start AND wb.week_end
    LEFT JOIN public.player_game_stats stat ON wb.week_number IS NOT NULL AND stat.player_id=lr.player_id AND stat.game_date=lr.game_date AND NOT stat.did_not_play
    LEFT JOIN public.nba_games game ON game.id=stat.game_id
      AND game.nba_game_id IS NOT NULL AND (game.nba_game_id LIKE '002%' OR (btrim(game.nba_game_id) <> '' AND btrim(game.nba_game_id) !~ '^00[0-9]'))
    GROUP BY member.id, member.member_id
  ), active_dates AS MATERIALIZED (
    SELECT DISTINCT game.game_date
    FROM public.nba_games game
    WHERE game.season_year=v_season_year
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
    FROM public.nba_games game
    WHERE game.season_year=v_season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM players)
      AND game.nba_game_id IS NOT NULL AND (game.nba_game_id LIKE '002%' OR (btrim(game.nba_game_id) <> '' AND btrim(game.nba_game_id) !~ '^00[0-9]'))
  ), memberships AS MATERIALIZED (
    SELECT membership.player_id, membership.game_id, membership.nba_team, game.game_date AS live_date
    FROM private.player_game_memberships membership
    JOIN day_games game ON game.id=membership.game_id
    WHERE membership.player_id IN (SELECT DISTINCT player_id FROM players)
  ), lines AS MATERIALIZED (
    SELECT selected.id, jsonb_agg(jsonb_build_object(
      'playerId', player.id, 'memberId', selected.member_id,
      'nbaId', player.nba_id, 'espnId', player.espn_id, 'team', COALESCE(membership.nba_team, player.nba_team),
      'gameId', game.nba_game_id, 'gameDate', selected.game_date,
      'savedPoints', CASE WHEN stat.id IS NOT NULL AND NOT stat.did_not_play THEN round(
        COALESCE(stat.points,0)*c_pts + COALESCE(stat.rebounds,0)*c_reb + COALESCE(stat.assists,0)*c_ast +
        COALESCE(stat.steals,0)*c_stl + COALESCE(stat.blocks,0)*c_blk + COALESCE(stat.turnovers,0)*c_tov +
        COALESCE(stat.three_pointers_made,0)*c_tpm + COALESCE(stat.field_goals_made,0)*c_fgm +
        COALESCE(stat.field_goals_attempted,0)*c_fga + COALESCE(stat.free_throws_made,0)*c_ftm +
        COALESCE(stat.free_throws_attempted,0)*c_fta +
        CASE WHEN stat.double_double THEN c_dd ELSE 0 END +
        CASE WHEN stat.triple_double THEN c_td ELSE 0 END, 2) ELSE 0 END,
      'savedAt', COALESCE(extract(epoch FROM feed.stats_updated_at)*1000, 0),
      'starter', selected.starter,
      'final', game.status='Final' AND game.stats_synced_at IS NOT NULL
    ) ORDER BY selected.member_id, player.id, game.id) AS data
    FROM players selected
    JOIN public.players player ON player.id=selected.player_id
    LEFT JOIN memberships membership ON membership.player_id=player.id AND membership.live_date=selected.game_date
    LEFT JOIN day_games game ON game.game_date=selected.game_date
      AND (game.id=membership.game_id OR (membership.game_id IS NULL AND player.nba_team IN (game.home_team, game.away_team)))
    LEFT JOIN public.player_game_stats stat ON stat.player_id=player.id AND stat.game_id=game.id
    LEFT JOIN private.live_feed_state feed ON feed.game_id=game.id
    WHERE (selected.game_date=p_date OR game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
      AND (game.status IS NULL OR (game.status IN ('Scheduled','InProgress','Final') AND (game.game_status_text IS NULL OR game.game_status_text !~* 'postpon|cancel|suspend|(^|[^a-z])ppd([^a-z]|$)')))
    GROUP BY selected.id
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
    SELECT id, nba_game_id, home_team, away_team, home_score, away_score, status, game_status_text, game_date, game_time, started_at
    FROM public.nba_games WHERE game_date = selected
  ), teams AS (
    SELECT id, home_team AS team, away_team AS opp_team, true AS home, status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now() AS started FROM slate
    UNION ALL SELECT id, away_team, home_team, false, status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now() AS started FROM slate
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
      'game_status_text', game_status_text, 'game_date', game_date, 'game_time', game_time) ORDER BY game_time, id) FROM slate WHERE nba_game_id LIKE '002%'), '[]'),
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
      AND game.status IN ('Scheduled','InProgress','Final')
      AND (game.game_status_text IS NULL OR game.game_status_text !~* 'postpon|cancel|suspend|(^|[^a-z])ppd([^a-z]|$)')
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

CREATE OR REPLACE FUNCTION public.view_players(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; players jsonb; ownership jsonb; waivers jsonb; pending jsonb; transaction_state jsonb;
  week_days jsonb; claims_data jsonb; visible_totals jsonb := '[]'::jsonb;
  owned_ids uuid[]; my_owned_ids uuid[]; waiver_ids_arr uuid[]; visible_ids uuid[];
  include_ids uuid[]; exclude_ids uuid[]; page_size integer := LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 20), 1), 50);
  v_season_year integer; v_week_number integer; v_today date; v_season_id uuid; v_is_current boolean;
  v_totals_season integer; v_needs_rounding boolean;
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
  IF NOT v_is_current THEN
    SELECT jsonb_build_object('leagueSeasonId', state.league_season_id, 'weekNumber', state.week_number,
      'weeklyAddLimit', state.weekly_add_limit, 'weeklyAddCount', state.weekly_add_count, 'waiverMode', state.waiver_mode,
      'faabStartingBudget', state.faab_starting_budget, 'faabBalance', state.faab_balance, 'addLimitResetsAt', state.add_limit_resets_at,
      'addLimitMessage', state.add_limit_message, 'addLimitResetsLabel', state.add_limit_resets_label) INTO transaction_state
      FROM public.get_member_transaction_state(p_member_id, p_league_id) state;
  ELSE
    SELECT jsonb_build_object(
      'leagueSeasonId', v_season_id,
      'weekNumber', aw.week_number,
      'weeklyAddLimit', (context->'league'->>'weekly_add_limit')::int,
      'weeklyAddCount', COALESCE(count_row.add_count, 0),
      'waiverMode', context->'league'->>'waiver_mode',
      'faabStartingBudget', (context->'league'->>'faab_starting_budget')::int,
      'faabBalance', COALESCE(balance_row.balance, (context->'league'->>'faab_starting_budget')::int, 100) - (
        SELECT COALESCE(sum(item.faab_amount), 0)::int
        FROM public.trade_items AS item
        JOIN public.trades AS trade ON trade.id = item.trade_id
        WHERE trade.league_id = p_league_id
          AND trade.league_season_id = v_season_id
          AND trade.status = 'accepted'
          AND item.from_member_id = p_member_id
      ),
      'addLimitResetsAt', aw.resets_at,
      'addLimitMessage', private.weekly_add_limit_message(COALESCE(count_row.add_count, 0), (context->'league'->>'weekly_add_limit')::int, aw.resets_at),
      'addLimitResetsLabel', private.weekly_add_limit_reset_label(aw.resets_at)
    ) INTO transaction_state
    FROM private.current_add_week(p_league_id, v_season_id) AS aw
    LEFT JOIN public.weekly_add_counts AS count_row
      ON count_row.league_id = p_league_id
     AND count_row.league_season_id = v_season_id
     AND count_row.member_id = p_member_id
     AND count_row.week_number = aw.week_number
    LEFT JOIN public.faab_balances AS balance_row
      ON balance_row.league_id = p_league_id
     AND balance_row.league_season_id = v_season_id
     AND balance_row.member_id = p_member_id;
  END IF;
  IF NOT v_is_current OR NOT EXISTS (
    SELECT 1 FROM public.waiver_claims claim
    WHERE claim.league_id = p_league_id AND claim.member_id = p_member_id
      AND claim.league_season_id = v_season_id
      AND claim.status IN ('pending', 'succeeded', 'failed_priority', 'failed_roster')
  ) THEN
    claims_data := '[]'::jsonb;
  ELSE
    claims_data := public.view_claims(p_league_id, p_member_id, p_params)->'claims';
  END IF;
  IF p_params->>'statsDays' IS NULL THEN
    SELECT COALESCE(array_agg((player->>'id')::uuid), '{}') INTO visible_ids FROM jsonb_array_elements(players) player;
    IF cardinality(visible_ids) > 0 THEN
      v_totals_season := COALESCE((p_params->>'seasonYear')::integer, (players->0->>'stats_season_year')::integer, v_season_year);
      SELECT EXISTS (
        SELECT 1 FROM jsonb_each_text(context->'league'->'scoring_settings') coefficient
        WHERE coefficient.key IN ('points','rebounds','assists','steals','blocks','turnovers',
          'three_pointers_made','field_goals_made','field_goals_attempted',
          'free_throws_made','free_throws_attempted','double_double','triple_double')
          AND coefficient.value::numeric <> round(coefficient.value::numeric, 2)
      ) INTO v_needs_rounding;
      WITH today_games AS MATERIALIZED (
        SELECT g.id, g.home_team, g.away_team, g.status, g.game_time, g.started_at
        FROM public.nba_games g
        WHERE g.game_date = (now() AT TIME ZONE 'America/New_York')::date
          AND g.season_year = v_totals_season AND g.nba_game_id LIKE '002%'
          AND private.lineup_game_available(g.status, g.game_status_text)
      )
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'player_id', p.id,
        'totals', COALESCE(to_jsonb(t) - 'player_id' - 'season_year', '{}'::jsonb),
        'rounded_fantasy_average', CASE WHEN v_needs_rounding THEN (
          SELECT round(avg(fp.fantasy_points), 2)
          FROM public.v_fantasy_points fp
          JOIN public.player_game_stats stat ON stat.id = fp.stat_id AND NOT stat.did_not_play
          WHERE fp.league_id = p_league_id AND fp.player_id = p.id AND fp.season_year = v_totals_season
        ) ELSE NULL::numeric END,
        'game_status', game.status::text,
        'game_time', game.game_time,
        'started_at', game.started_at
      )), '[]'::jsonb)
      INTO visible_totals
      FROM public.players p
      LEFT JOIN analytics.player_season_totals t ON t.player_id = p.id AND t.season_year = v_totals_season
      LEFT JOIN LATERAL (
        SELECT g.status, g.game_time, g.started_at
        FROM today_games g
        WHERE p.nba_team IN (g.home_team, g.away_team)
        ORDER BY g.game_time NULLS LAST, g.id LIMIT 1
      ) game ON true
      WHERE p.id = ANY(visible_ids);
    END IF;
  END IF;
  RETURN jsonb_build_object('context', context, 'players', players, 'ownedMap',
    CASE WHEN p_params->>'availability'='free_agents' AND NOT (p_params ? 'includePlayerIds') THEN '{}'::jsonb ELSE ownership END,
    'waiverClearsAt', waivers,
    'waiverIds', to_jsonb(waiver_ids_arr), 'pendingClaimIds', pending,
    'transactionState', transaction_state, 'claims', claims_data,
    'hasMore', jsonb_array_length(players) = page_size, 'weekDays', week_days,
    'visibleTotals', visible_totals)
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
  v_today date := (timezone('America/New_York', now()))::date;
  v_page_ids uuid[];
  v_missing_ids uuid[];
  v_proj_map jsonb := '{}'::jsonb;
  v_tier_map jsonb;
  v_scoring jsonb;
  v_uses_fp_unsupported boolean := false;
  v_week_number int;
  v_daily_run_id uuid;
  v_weekly_run_id uuid;
  v_next_games jsonb := '{}'::jsonb;
  c_pts numeric; c_reb numeric; c_ast numeric; c_stl numeric; c_blk numeric; c_tov numeric;
  c_tpm numeric; c_fgm numeric; c_fga numeric; c_ftm numeric; c_fta numeric; c_dd numeric; c_td numeric;
BEGIN
IF p_stats_days IS NOT NULL THEN
  PERFORM public.stats_window(p_stats_days);
END IF;
IF p_stats_days IS NOT NULL THEN
  v_stats_season := v_current_season;
ELSIF p_season_year IS NOT NULL THEN
  v_stats_season := p_season_year;
ELSIF EXISTS (
  SELECT 1 FROM public.nba_games g
  WHERE g.season_year = v_current_season AND public.is_regular_season_game_id(g.nba_game_id) AND g.status = 'Final'
) THEN
  v_stats_season := v_current_season;
ELSIF EXISTS (
  SELECT 1 FROM public.nba_games g
  WHERE g.season_year = v_current_season AND public.is_regular_season_game_id(g.nba_game_id)
    AND EXISTS (
      SELECT 1 FROM public.player_game_stats s
      WHERE s.game_id = g.id AND NOT s.did_not_play
        AND (s.minutes_played > 0 OR s.points > 0 OR s.rebounds > 0
          OR s.assists > 0 OR s.steals > 0 OR s.blocks > 0
          OR s.turnovers > 0 OR s.field_goals_attempted > 0
          OR s.free_throws_attempted > 0)
    )
) THEN
  v_stats_season := v_current_season;
ELSE
  v_stats_season := v_current_season - 1;
END IF;
IF p_stats_days IS NULL AND v_stats_season = v_current_season AND p_sort_by = 'fpts' AND p_sort_dir <> 'asc' THEN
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
  paged_rows AS (
    SELECT p.id, row_number() OVER () AS rn
    FROM (
      SELECT p.id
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
    ) p
  )
  SELECT COALESCE(array_agg(id ORDER BY rn), ARRAY[]::uuid[]) INTO v_page_ids FROM paged_rows;

  IF p_league_id IS NOT NULL AND cardinality(v_page_ids) > 0 THEN
    SELECT
      l.scoring_settings,
      (
        COALESCE((l.scoring_settings->>'field_goals_made')::numeric, 0) <> 0 OR
        COALESCE((l.scoring_settings->>'field_goals_attempted')::numeric, 0) <> 0 OR
        COALESCE((l.scoring_settings->>'free_throws_made')::numeric, 0) <> 0 OR
        COALESCE((l.scoring_settings->>'free_throws_attempted')::numeric, 0) <> 0
      ),
      (SELECT sw.week_number FROM public.season_weeks sw
       WHERE sw.season_year = v_stats_season AND sw.week_start <= v_today AND sw.week_end >= v_today LIMIT 1),
      (SELECT latest_run.id FROM public.projection_sync_runs latest_run
       WHERE latest_run.source = 'fantasypros' AND latest_run.projection_type = 'daily'
         AND latest_run.projection_date = v_today AND latest_run.status = 'success' AND latest_run.completed_at IS NOT NULL
       ORDER BY latest_run.started_at DESC, latest_run.id DESC LIMIT 1)
    INTO v_scoring, v_uses_fp_unsupported, v_week_number, v_daily_run_id
    FROM public.leagues l
    WHERE l.id = p_league_id;

    IF v_scoring IS NOT NULL THEN
      c_pts := COALESCE((v_scoring->>'points')::numeric, 0);
      c_reb := COALESCE((v_scoring->>'rebounds')::numeric, 0);
      c_ast := COALESCE((v_scoring->>'assists')::numeric, 0);
      c_stl := COALESCE((v_scoring->>'steals')::numeric, 0);
      c_blk := COALESCE((v_scoring->>'blocks')::numeric, 0);
      c_tov := COALESCE((v_scoring->>'turnovers')::numeric, 0);
      c_tpm := COALESCE((v_scoring->>'three_pointers_made')::numeric, 0);
      c_fgm := COALESCE((v_scoring->>'field_goals_made')::numeric, 0);
      c_fga := COALESCE((v_scoring->>'field_goals_attempted')::numeric, 0);
      c_ftm := COALESCE((v_scoring->>'free_throws_made')::numeric, 0);
      c_fta := COALESCE((v_scoring->>'free_throws_attempted')::numeric, 0);
      c_dd := COALESCE((v_scoring->>'double_double')::numeric, 0);
      c_td := COALESCE((v_scoring->>'triple_double')::numeric, 0);
      v_missing_ids := v_page_ids;

      WITH team_list AS (
        SELECT DISTINCT p.nba_team
        FROM public.players p
        WHERE p.id = ANY(v_page_ids) AND p.nba_team IS NOT NULL
      ),
      upcoming AS (
        SELECT ng.id, ng.game_date, ng.home_team, ng.away_team, ng.game_time
        FROM public.nba_games ng
        WHERE ng.season_year = v_stats_season
          AND public.is_regular_season_game_id(ng.nba_game_id)
          AND ng.game_date >= v_today
          AND ng.status NOT IN ('InProgress', 'Final')
          AND (ng.game_time IS NULL OR ng.game_time > now())
          AND (ng.started_at IS NULL OR ng.started_at > now())
      ),
      team_next AS (
        SELECT DISTINCT ON (t.nba_team) t.nba_team, g.game_date, g.home_team, g.away_team
        FROM team_list t
        LEFT JOIN (
          SELECT home_team AS nba_team, id, game_date, home_team, away_team, game_time FROM upcoming
          UNION ALL
          SELECT away_team, id, game_date, home_team, away_team, game_time FROM upcoming
        ) g ON g.nba_team = t.nba_team
        ORDER BY t.nba_team, g.game_date ASC, g.game_time ASC NULLS LAST, g.id ASC
      )
      SELECT COALESCE(jsonb_object_agg(
        p.id::text,
        jsonb_build_object(
          'next_game_date', tn.game_date,
          'next_game_opponent', CASE
            WHEN tn.home_team = p.nba_team THEN 'vs ' || COALESCE(tn.away_team, '?')
            WHEN tn.away_team = p.nba_team THEN '@ ' || COALESCE(tn.home_team, '?')
            ELSE NULL
          END
        )
      ), '{}'::jsonb)
      INTO v_next_games
      FROM public.players p
      LEFT JOIN team_next tn ON tn.nba_team = p.nba_team
      WHERE p.id = ANY(v_page_ids);

      IF EXISTS (
        SELECT 1 FROM public.sleeper_projection_rows r
        WHERE r.season_year = v_stats_season AND r.player_id = ANY(v_missing_ids)
      ) THEN
        WITH sg AS (
          SELECT r.player_id,
            public.projection_stat_fantasy_points(
              r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
              r.field_goals_made, r.field_goals_attempted, r.free_throws_made, r.free_throws_attempted,
              r.double_doubles, r.triple_doubles, v_scoring
            ) AS fp,
            r.minutes, r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
            r.fetched_at, r.game_date
          FROM public.sleeper_projection_rows r
          JOIN public.players p ON p.id = r.player_id
          WHERE r.season_year = v_stats_season
            AND r.player_id = ANY(v_missing_ids)
            AND (r.game_date < v_today OR r.team = p.nba_team)
            AND r.game_date = COALESCE((v_next_games->p.id::text->>'next_game_date')::date, v_today)
            AND EXISTS (
              SELECT 1 FROM public.nba_games ng
              WHERE ng.season_year = v_stats_season
                AND public.is_regular_season_game_id(ng.nba_game_id)
                AND ng.game_date = r.game_date
                AND ((ng.home_team = r.team AND ng.away_team = r.opponent)
                  OR (ng.away_team = r.team AND ng.home_team = r.opponent))
            )
        ),
        st AS (
          SELECT player_id,
            ROUND(sum(fp), 2) AS fp, sum(minutes) AS minutes, sum(points) AS points,
            sum(rebounds) AS rebounds, sum(assists) AS assists, sum(steals) AS steals,
            sum(blocks) AS blocks, sum(three_pointers_made) AS threes, sum(turnovers) AS turnovers,
            max(fetched_at) AS fetched_at, min(game_date) AS game_date
          FROM sg GROUP BY player_id
        )
        SELECT COALESCE(jsonb_object_agg(
          st.player_id::text,
          jsonb_build_object(
            'fpts', st.fp, 'src', 'sleeper', 'lbl', 'Sleeper (RotoWire)', 'view', 'today',
            'fetched', st.fetched_at, 'date', COALESCE(st.game_date, (v_next_games->st.player_id::text->>'next_game_date')::date),
            'opp', v_next_games->st.player_id::text->>'next_game_opponent',
            'min', st.minutes, 'pts', st.points, 'reb', st.rebounds, 'ast', st.assists,
            'stl', st.steals, 'blk', st.blocks, 'tpm', st.threes, 'tov', st.turnovers, 'status', NULL
          )
        ), '{}'::jsonb)
        INTO v_tier_map FROM st;
        v_proj_map := v_proj_map || v_tier_map;
        v_missing_ids := ARRAY(SELECT pid FROM unnest(v_missing_ids) pid WHERE NOT (v_proj_map ? pid::text));
      END IF;

      IF cardinality(v_missing_ids) > 0 AND NOT v_uses_fp_unsupported AND v_daily_run_id IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(
          d.player_id::text,
          jsonb_build_object(
            'fpts', ROUND(
              COALESCE(d.points, 0)*c_pts + COALESCE(d.rebounds, 0)*c_reb + COALESCE(d.assists, 0)*c_ast +
              COALESCE(d.steals, 0)*c_stl + COALESCE(d.blocks, 0)*c_blk + COALESCE(d.three_pointers_made, 0)*c_tpm +
              COALESCE(d.turnovers, 0)*c_tov +
              CASE WHEN ((COALESCE(d.points,0)>=10)::int+(COALESCE(d.rebounds,0)>=10)::int+(COALESCE(d.assists,0)>=10)::int+(COALESCE(d.steals,0)>=10)::int+(COALESCE(d.blocks,0)>=10)::int)>=2 THEN c_dd ELSE 0 END +
              CASE WHEN ((COALESCE(d.points,0)>=10)::int+(COALESCE(d.rebounds,0)>=10)::int+(COALESCE(d.assists,0)>=10)::int+(COALESCE(d.steals,0)>=10)::int+(COALESCE(d.blocks,0)>=10)::int)>=3 THEN c_td ELSE 0 END
            , 2),
            'src', 'fantasypros_daily', 'lbl', 'FantasyPros Daily', 'view', 'today',
            'fetched', d.fetched_at, 'date', COALESCE(d.projection_date, (v_next_games->d.player_id::text->>'next_game_date')::date),
            'opp', v_next_games->d.player_id::text->>'next_game_opponent',
            'min', d.minutes, 'pts', d.points, 'reb', d.rebounds, 'ast', d.assists,
            'stl', d.steals, 'blk', d.blocks, 'tpm', d.three_pointers_made, 'tov', d.turnovers, 'status', d.source_status
          )
        ), '{}'::jsonb)
        INTO v_tier_map
        FROM (
          SELECT DISTINCT ON (r.player_id)
            r.player_id,
            r.minutes, r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
            r.source_status, r.fetched_at, r.projection_date
          FROM public.fantasypros_projection_rows r
          WHERE r.run_id = v_daily_run_id
            AND r.projection_type = 'daily'
            AND r.match_status = 'matched'
            AND r.player_id = ANY(v_missing_ids)
            AND r.projection_date = v_today
            AND r.fetched_at >= now() - interval '36 hours'
          ORDER BY r.player_id, r.fetched_at DESC, r.run_id DESC
        ) d;
        v_proj_map := v_proj_map || v_tier_map;
        v_missing_ids := ARRAY(SELECT pid FROM unnest(v_missing_ids) pid WHERE NOT (v_proj_map ? pid::text));
      END IF;

      IF cardinality(v_missing_ids) > 0 AND NOT v_uses_fp_unsupported THEN
        SELECT latest_run.id INTO v_weekly_run_id
        FROM public.projection_sync_runs latest_run
        WHERE latest_run.source = 'fantasypros'
          AND latest_run.projection_type = 'weekly_avg'
          AND latest_run.season_year = v_stats_season
          AND (v_week_number IS NULL OR latest_run.week_number IS NULL OR latest_run.week_number = v_week_number)
          AND latest_run.status = 'success'
          AND latest_run.completed_at IS NOT NULL
        ORDER BY latest_run.week_number DESC NULLS LAST, latest_run.started_at DESC, latest_run.id DESC
        LIMIT 1;

        IF v_weekly_run_id IS NOT NULL THEN
          SELECT COALESCE(jsonb_object_agg(
            d.player_id::text,
            jsonb_build_object(
              'fpts', ROUND(
                COALESCE(d.points, 0)*c_pts + COALESCE(d.rebounds, 0)*c_reb + COALESCE(d.assists, 0)*c_ast +
                COALESCE(d.steals, 0)*c_stl + COALESCE(d.blocks, 0)*c_blk + COALESCE(d.three_pointers_made, 0)*c_tpm +
                COALESCE(d.turnovers, 0)*c_tov +
                CASE WHEN ((COALESCE(d.points,0)>=10)::int+(COALESCE(d.rebounds,0)>=10)::int+(COALESCE(d.assists,0)>=10)::int+(COALESCE(d.steals,0)>=10)::int+(COALESCE(d.blocks,0)>=10)::int)>=2 THEN c_dd ELSE 0 END +
                CASE WHEN ((COALESCE(d.points,0)>=10)::int+(COALESCE(d.rebounds,0)>=10)::int+(COALESCE(d.assists,0)>=10)::int+(COALESCE(d.steals,0)>=10)::int+(COALESCE(d.blocks,0)>=10)::int)>=3 THEN c_td ELSE 0 END
              , 2),
              'src', 'fantasypros_weekly_avg', 'lbl', 'FantasyPros Week Avg', 'view', 'week_avg',
              'fetched', d.fetched_at, 'date', COALESCE(d.projection_date, (v_next_games->d.player_id::text->>'next_game_date')::date),
              'opp', v_next_games->d.player_id::text->>'next_game_opponent',
              'min', d.minutes, 'pts', d.points, 'reb', d.rebounds, 'ast', d.assists,
              'stl', d.steals, 'blk', d.blocks, 'tpm', d.three_pointers_made, 'tov', d.turnovers, 'status', d.source_status
            )
          ), '{}'::jsonb)
          INTO v_tier_map
          FROM (
            SELECT DISTINCT ON (r.player_id)
              r.player_id,
              r.minutes, r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
              r.source_status, r.fetched_at, r.projection_date
            FROM public.fantasypros_projection_rows r
            WHERE r.run_id = v_weekly_run_id
              AND r.projection_type = 'weekly_avg'
              AND r.match_status = 'matched'
              AND r.player_id = ANY(v_missing_ids)
              AND r.season_year = v_stats_season
              AND (v_week_number IS NULL OR r.week_number IS NULL OR r.week_number = v_week_number)
              AND r.fetched_at >= now() - interval '8 days'
            ORDER BY r.player_id, r.week_number DESC NULLS LAST, r.fetched_at DESC, r.run_id DESC
          ) d;
          v_proj_map := v_proj_map || v_tier_map;
          v_missing_ids := ARRAY(SELECT pid FROM unnest(v_missing_ids) pid WHERE NOT (v_proj_map ? pid::text));
        END IF;
      END IF;

      IF cardinality(v_missing_ids) > 0 AND v_week_number IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(
          d.player_id::text,
          jsonb_build_object(
            'fpts', ROUND(
              COALESCE(d.projected_stat_points, 0)*c_pts + COALESCE(d.projected_rebounds, 0)*c_reb + COALESCE(d.projected_assists, 0)*c_ast +
              COALESCE(d.projected_steals, 0)*c_stl + COALESCE(d.projected_blocks, 0)*c_blk + COALESCE(d.projected_three_pointers_made, 0)*c_tpm +
              COALESCE(d.projected_turnovers, 0)*c_tov + COALESCE(d.projected_field_goals_made, 0)*c_fgm +
              COALESCE(d.projected_field_goals_attempted, 0)*c_fga + COALESCE(d.projected_free_throws_made, 0)*c_ftm +
              COALESCE(d.projected_free_throws_attempted, 0)*c_fta +
              COALESCE(d.projected_double_doubles, CASE WHEN ((COALESCE(d.projected_stat_points,0)>=10)::int+(COALESCE(d.projected_rebounds,0)>=10)::int+(COALESCE(d.projected_assists,0)>=10)::int+(COALESCE(d.projected_steals,0)>=10)::int+(COALESCE(d.projected_blocks,0)>=10)::int)>=2 THEN 1 ELSE 0 END)*c_dd +
              COALESCE(d.projected_triple_doubles, CASE WHEN ((COALESCE(d.projected_stat_points,0)>=10)::int+(COALESCE(d.projected_rebounds,0)>=10)::int+(COALESCE(d.projected_assists,0)>=10)::int+(COALESCE(d.projected_steals,0)>=10)::int+(COALESCE(d.projected_blocks,0)>=10)::int)>=3 THEN 1 ELSE 0 END)*c_td
            , 2),
            'src', 'internal', 'lbl', 'Internal Projection', 'view', 'fallback',
            'fetched', d.fetched_at, 'date', (v_next_games->d.player_id::text->>'next_game_date')::date,
            'opp', v_next_games->d.player_id::text->>'next_game_opponent',
            'min', d.projected_minutes, 'pts', d.projected_stat_points, 'reb', d.projected_rebounds, 'ast', d.projected_assists,
            'stl', d.projected_steals, 'blk', d.projected_blocks, 'tpm', d.projected_three_pointers_made, 'tov', d.projected_turnovers, 'status', NULL
          )
        ), '{}'::jsonb)
        INTO v_tier_map
        FROM (
          SELECT DISTINCT ON (pp.player_id)
            pp.player_id,
            pp.projected_minutes, pp.projected_stat_points, pp.projected_rebounds, pp.projected_assists,
            pp.projected_steals, pp.projected_blocks, pp.projected_three_pointers_made, pp.projected_turnovers,
            pp.projected_field_goals_made, pp.projected_field_goals_attempted,
            pp.projected_free_throws_made, pp.projected_free_throws_attempted,
            pp.projected_double_doubles, pp.projected_triple_doubles,
            pp.fetched_at
          FROM public.player_projections pp
          WHERE pp.season_year = v_stats_season
            AND pp.week_number = v_week_number
            AND pp.projected_stat_points IS NOT NULL
            AND pp.player_id = ANY(v_missing_ids)
          ORDER BY pp.player_id, pp.fetched_at DESC
        ) d;
        v_proj_map := v_proj_map || v_tier_map;
        v_missing_ids := ARRAY(SELECT pid FROM unnest(v_missing_ids) pid WHERE NOT (v_proj_map ? pid::text));
      END IF;

      IF cardinality(v_missing_ids) > 0 THEN
        SELECT COALESCE(jsonb_object_agg(
          avg.player_id::text,
          jsonb_build_object(
            'fpts', ROUND(
              COALESCE(avg.avg_points, 0)*c_pts + COALESCE(avg.avg_rebounds, 0)*c_reb + COALESCE(avg.avg_assists, 0)*c_ast +
              COALESCE(avg.avg_steals, 0)*c_stl + COALESCE(avg.avg_blocks, 0)*c_blk + COALESCE(avg.avg_three_pointers_made, 0)*c_tpm +
              COALESCE(avg.avg_turnovers, 0)*c_tov + COALESCE(avg.avg_field_goals_made, 0)*c_fgm +
              COALESCE(avg.avg_field_goals_attempted, 0)*c_fga + COALESCE(avg.avg_free_throws_made, 0)*c_ftm +
              COALESCE(avg.avg_free_throws_attempted, 0)*c_fta +
              (CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.double_doubles, 0)::numeric / avg.games_played ELSE 0 END)*c_dd +
              (CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.triple_doubles, 0)::numeric / avg.games_played ELSE 0 END)*c_td
            , 2),
            'src', 'season_avg', 'lbl', 'Season Avg', 'view', 'fallback',
            'fetched', NULL, 'date', (v_next_games->avg.player_id::text->>'next_game_date')::date,
            'opp', v_next_games->avg.player_id::text->>'next_game_opponent',
            'min', avg.avg_minutes_played, 'pts', avg.avg_points, 'reb', avg.avg_rebounds, 'ast', avg.avg_assists,
            'stl', avg.avg_steals, 'blk', avg.avg_blocks, 'tpm', avg.avg_three_pointers_made, 'tov', avg.avg_turnovers, 'status', NULL
          )
        ), '{}'::jsonb)
        INTO v_tier_map
        FROM public.mv_player_season_averages avg
        WHERE avg.season_year = v_stats_season AND avg.player_id = ANY(v_missing_ids);
        v_proj_map := v_proj_map || v_tier_map;
      END IF;
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)),
    p.nba_team,
    p.position::text,
    ARRAY(SELECT pos::text FROM unnest(p.eligible_positions) AS pos),
    p.status,
    p.injury_status,
    p.headshot_url,
    p.nba_id,
    p.years_exp,
    cached.avg_fantasy_points,
    (cached.averages->>'avg_points')::numeric,
    (cached.averages->>'avg_rebounds')::numeric,
    (cached.averages->>'avg_assists')::numeric,
    (cached.averages->>'avg_steals')::numeric,
    (cached.averages->>'avg_blocks')::numeric,
    (cached.averages->>'avg_turnovers')::numeric,
    (cached.averages->>'avg_three_pointers_made')::numeric,
    (cached.averages->>'avg_minutes_played')::numeric,
    (cached.averages->>'games_played')::int,
    (proj->>'fpts')::numeric,
    proj->>'src',
    proj->>'lbl',
    proj->>'view',
    (proj->>'fetched')::timestamptz,
    (proj->>'date')::date,
    proj->>'opp',
    (proj->>'min')::numeric,
    (proj->>'pts')::numeric,
    (proj->>'reb')::numeric,
    (proj->>'ast')::numeric,
    (proj->>'stl')::numeric,
    (proj->>'blk')::numeric,
    (proj->>'tpm')::numeric,
    (proj->>'tov')::numeric,
    proj->>'status',
    v_stats_season,
    p.career_regular_season_games,
    p.birthdate,
    extract(year FROM age((now() AT TIME ZONE 'America/Los_Angeles')::date, p.birthdate))::int,
    p.injury_reason,
    p.injury_expected_return
  FROM unnest(v_page_ids) WITH ORDINALITY AS ord(pid, page_rank)
  JOIN public.players p ON p.id = ord.pid
  LEFT JOIN public.player_season_averages cached
    ON cached.league_id = p_league_id AND cached.season_year = v_stats_season AND cached.player_id = p.id AND cached.averages IS NOT NULL
  LEFT JOIN LATERAL (SELECT v_proj_map->p.id::text AS proj) pj ON true
  ORDER BY ord.page_rank;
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

CREATE OR REPLACE FUNCTION public.view_player(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; player public.players%ROWTYPE; average jsonb; fantasy numeric; lines jsonb; transactions jsonb; projection jsonb;
  games jsonb; fantasy_map jsonb;
  v_cur_season int; v_today date; v_scoring jsonb; v_uses_fp_unsupported boolean;
  v_next_date date; v_next_opp text; v_next_time timestamptz; v_run_id uuid; v_wk int; v_base_proj jsonb;
BEGIN
  IF p_params->>'section' IN ('overview', 'games', 'news', 'history') THEN
    DECLARE
      context jsonb; player public.players%ROWTYPE; average jsonb; fantasy numeric; projection jsonb;
      items jsonb; own public.roster_players%ROWTYPE; owner_name text; waiver_time timestamptz;
      page_size integer := LEAST(GREATEST(COALESCE((p_params->>'gameLimit')::integer, 15), 1), 100);
    BEGIN
      context := public.view_context(p_league_id, p_member_id, p_params || jsonb_build_object('seasonYear', COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())));
      SELECT * INTO player FROM public.players WHERE id = (p_params->>'playerId')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
      IF p_params->>'section' = 'games' THEN
        DECLARE
          cursor_value jsonb := p_params->'gameAfter';
          cursor_date date;
          cursor_id uuid;
          has_more boolean;
          last_item jsonb;
        BEGIN
          IF cursor_value IS NOT NULL AND cursor_value <> 'null'::jsonb THEN
            IF jsonb_typeof(cursor_value) <> 'object' OR NOT cursor_value ?& ARRAY['date','id']
              OR cursor_value->>'id' IS NULL THEN
              RAISE EXCEPTION 'Invalid game cursor.' USING ERRCODE='22023';
            END IF;
            cursor_date := (cursor_value->>'date')::date;
            cursor_id := (cursor_value->>'id')::uuid;
          END IF;
          SELECT COALESCE(jsonb_agg(to_jsonb(stat) - 'game_id' || jsonb_build_object('nba_games', to_jsonb(game))
            ORDER BY stat.game_date DESC NULLS FIRST, stat.id DESC), '[]') INTO items
          FROM (
            SELECT stat.id,stat.player_id,stat.game_id,stat.season_year,stat.week_number,stat.game_date,
              stat.minutes_played,stat.points,stat.rebounds,stat.assists,stat.steals,stat.blocks,stat.turnovers,
              stat.personal_fouls,stat.field_goals_made,stat.field_goals_attempted,stat.three_pointers_made,
              stat.three_pointers_attempted,stat.free_throws_made,stat.free_throws_attempted,stat.plus_minus,
              stat.double_double,stat.triple_double,stat.did_not_play,stat.created_at,stat.updated_at,
              stat.is_home,stat.offensive_rebounds,stat.defensive_rebounds
            FROM public.player_game_stats stat JOIN public.nba_games game ON game.id=stat.game_id
            WHERE stat.player_id=player.id AND stat.season_year=(context->>'seasonYear')::integer
              AND game.nba_game_id LIKE '002%'
              AND (cursor_id IS NULL
                OR cursor_date IS NULL AND (stat.game_date IS NOT NULL OR stat.id<cursor_id)
                OR cursor_date IS NOT NULL AND (stat.game_date,stat.id)<(cursor_date,cursor_id))
            ORDER BY stat.game_date DESC NULLS FIRST,stat.id DESC LIMIT page_size+1
          ) stat JOIN public.nba_games game ON game.id=stat.game_id;
          has_more := jsonb_array_length(items)>page_size;
          SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]') INTO items
            FROM jsonb_array_elements(items) WITH ORDINALITY row(value,ordinal) WHERE ordinal<=page_size;
          last_item := items->(jsonb_array_length(items)-1);
          RETURN jsonb_build_object('context',context,'lines',items,'hasMoreGames',has_more,
            'nextGameCursor',CASE WHEN has_more THEN jsonb_build_object('date',last_item->'game_date','id',last_item->'id') END);
        END;
      ELSIF p_params->>'section' = 'news' THEN
        SELECT COALESCE(jsonb_agg(to_jsonb(item) ORDER BY item.published_at DESC, item.id), '[]') INTO items
          FROM (SELECT id, title, summary, source, url, published_at FROM public.dynasty_news
            WHERE player_id = player.id ORDER BY published_at DESC, id LIMIT 20) item;
        RETURN jsonb_build_object('context', context, 'news', items);
      ELSIF p_params->>'section' = 'history' THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'transactionType', t.transaction_type, 'label', CASE t.transaction_type
          WHEN 'fa_add' THEN 'Added' WHEN 'fa_drop' THEN 'Dropped' WHEN 'waiver_add' THEN 'Claimed' WHEN 'waiver_drop' THEN 'Dropped'
          WHEN 'trade_in' THEN 'Acquired via Trade' WHEN 'trade_out' THEN 'Traded Away' WHEN 'ir_designate' THEN 'Placed on IR'
          WHEN 'ir_return' THEN 'Activated from IR' WHEN 'taxi_designate' THEN 'Placed on Taxi Squad' WHEN 'taxi_return' THEN 'Activated from Taxi Squad'
          WHEN 'draft_won' THEN 'Drafted' WHEN 'carry_over' THEN 'Carried Over' ELSE t.transaction_type END,
          'teamName', COALESCE(member.team_name, 'Unknown'), 'occurredAt', t.occurred_at) ORDER BY t.occurred_at DESC, t.id DESC), '[]') INTO items
          FROM (SELECT * FROM public.roster_transactions WHERE league_id = p_league_id AND player_id = player.id
            ORDER BY occurred_at DESC, id DESC LIMIT 20) t LEFT JOIN public.league_members member ON member.id = t.member_id;
        RETURN jsonb_build_object('context', context, 'transactions', items);
      END IF;
      SELECT averages, avg_fantasy_points INTO average, fantasy FROM public.player_season_averages
        WHERE league_id = p_league_id AND player_id = player.id AND season_year = (context->>'seasonYear')::integer;
      IF NOT FOUND THEN
        SELECT to_jsonb(row) INTO average FROM public.mv_player_season_averages row WHERE player_id = player.id AND season_year = (context->>'seasonYear')::integer;
        SELECT avg_fantasy_points INTO fantasy FROM public.v_player_avg_fantasy_points WHERE league_id = p_league_id AND player_id = player.id AND season_year = (context->>'seasonYear')::integer;
      END IF;
      v_cur_season := public.current_season_year_et();
      v_today := (context->>'today')::date;
      v_scoring := context->'league'->'scoring_settings';
      v_uses_fp_unsupported := (
        COALESCE((v_scoring->>'field_goals_made')::numeric, 0) <> 0 OR
        COALESCE((v_scoring->>'field_goals_attempted')::numeric, 0) <> 0 OR
        COALESCE((v_scoring->>'free_throws_made')::numeric, 0) <> 0 OR
        COALESCE((v_scoring->>'free_throws_attempted')::numeric, 0) <> 0
      );
      IF player.nba_team IS NOT NULL THEN
        SELECT ng.game_date,
          CASE WHEN ng.home_team = player.nba_team THEN 'vs ' || COALESCE(ng.away_team, '?') ELSE '@ ' || COALESCE(ng.home_team, '?') END,
          ng.game_time
        INTO v_next_date, v_next_opp, v_next_time
        FROM public.nba_games ng
        WHERE ng.season_year = v_cur_season
          AND public.is_regular_season_game_id(ng.nba_game_id)
          AND ng.game_date >= v_today
          AND ng.status NOT IN ('InProgress', 'Final')
          AND (ng.game_time IS NULL OR ng.game_time > now())
          AND (ng.started_at IS NULL OR ng.started_at > now())
          AND player.nba_team IN (ng.home_team, ng.away_team)
        ORDER BY ng.game_date ASC, ng.game_time ASC NULLS LAST, ng.id ASC
        LIMIT 1;
      END IF;
      v_base_proj := jsonb_build_object(
        'player_id', player.id,
        'display_name', COALESCE(player.display_name, concat_ws(' ', player.first_name, player.last_name)),
        'nba_team', player.nba_team,
        'position', player.position::text,
        'eligible_positions', ARRAY(SELECT pos::text FROM unnest(player.eligible_positions) AS pos),
        'injury_status', player.injury_status,
        'headshot_url', player.headshot_url,
        'nba_id', player.nba_id,
        'next_game_date', v_next_date,
        'next_game_opponent', v_next_opp,
        'next_game_time', v_next_time
      );
      SELECT v_base_proj || jsonb_build_object(
        'projection_source', 'sleeper', 'projection_source_label', 'Sleeper (RotoWire)', 'projection_view', 'today',
        'projection_fantasy_points', ROUND(sum(public.projection_stat_fantasy_points(
          r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
          r.field_goals_made, r.field_goals_attempted, r.free_throws_made, r.free_throws_attempted,
          r.double_doubles, r.triple_doubles, v_scoring)), 2),
        'projection_minutes', sum(r.minutes), 'projection_points', sum(r.points), 'projection_rebounds', sum(r.rebounds),
        'projection_assists', sum(r.assists), 'projection_steals', sum(r.steals), 'projection_blocks', sum(r.blocks),
        'projection_three_pointers_made', sum(r.three_pointers_made), 'projection_turnovers', sum(r.turnovers),
        'projection_games_played', count(*)::int,
        'projection_field_goal_pct', 100 * sum(r.field_goals_made) / NULLIF(sum(r.field_goals_attempted), 0),
        'projection_free_throw_pct', 100 * sum(r.free_throws_made) / NULLIF(sum(r.free_throws_attempted), 0),
        'projection_status', NULL::text, 'projection_fetched_at', max(r.fetched_at),
        'projection_date', COALESCE(min(r.game_date), v_next_date), 'projection_week_number', min(r.week_number),
        'projection_is_fresh', max(r.fetched_at) >= now() - interval '36 hours'
      ) INTO projection
      FROM public.sleeper_projection_rows r
      WHERE r.season_year = v_cur_season AND r.player_id = player.id
        AND (r.game_date < v_today OR r.team = player.nba_team)
        AND r.game_date = COALESCE(v_next_date, v_today)
        AND EXISTS (
          SELECT 1 FROM public.nba_games ng
          WHERE ng.season_year = v_cur_season AND public.is_regular_season_game_id(ng.nba_game_id)
            AND ng.game_date = r.game_date
            AND ((ng.home_team = r.team AND ng.away_team = r.opponent) OR (ng.away_team = r.team AND ng.home_team = r.opponent))
        )
      HAVING count(*) > 0;
      IF projection IS NULL AND NOT v_uses_fp_unsupported THEN
        SELECT latest_run.id INTO v_run_id FROM public.projection_sync_runs latest_run
        WHERE latest_run.source = 'fantasypros' AND latest_run.projection_type = 'daily'
          AND latest_run.projection_date = v_today AND latest_run.status = 'success' AND latest_run.completed_at IS NOT NULL
        ORDER BY latest_run.started_at DESC, latest_run.id DESC LIMIT 1;
        IF v_run_id IS NOT NULL THEN
          SELECT v_base_proj || jsonb_build_object(
            'projection_source', 'fantasypros_daily', 'projection_source_label', 'FantasyPros Daily', 'projection_view', 'today',
            'projection_fantasy_points', public.projection_stat_fantasy_points(
              r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
              NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, v_scoring),
            'projection_minutes', r.minutes, 'projection_points', r.points, 'projection_rebounds', r.rebounds,
            'projection_assists', r.assists, 'projection_steals', r.steals, 'projection_blocks', r.blocks,
            'projection_three_pointers_made', r.three_pointers_made, 'projection_turnovers', r.turnovers,
            'projection_games_played', r.games_played, 'projection_field_goal_pct', r.field_goal_pct,
            'projection_free_throw_pct', r.free_throw_pct, 'projection_status', r.source_status,
            'projection_fetched_at', r.fetched_at, 'projection_date', COALESCE(r.projection_date, v_next_date),
            'projection_week_number', r.week_number, 'projection_is_fresh', true
          ) INTO projection
          FROM public.fantasypros_projection_rows r
          WHERE r.run_id = v_run_id AND r.projection_type = 'daily' AND r.match_status = 'matched'
            AND r.player_id = player.id AND r.projection_date = v_today AND r.fetched_at >= now() - interval '36 hours'
          ORDER BY r.fetched_at DESC, r.run_id DESC LIMIT 1;
        END IF;
      END IF;
      IF projection IS NULL THEN
        SELECT sw.week_number INTO v_wk FROM public.season_weeks sw
        WHERE sw.season_year = v_cur_season AND sw.week_start <= v_today AND sw.week_end >= v_today LIMIT 1;
        IF NOT v_uses_fp_unsupported THEN
          SELECT latest_run.id INTO v_run_id FROM public.projection_sync_runs latest_run
          WHERE latest_run.source = 'fantasypros' AND latest_run.projection_type = 'weekly_avg'
            AND latest_run.season_year = v_cur_season AND (v_wk IS NULL OR latest_run.week_number IS NULL OR latest_run.week_number = v_wk)
            AND latest_run.status = 'success' AND latest_run.completed_at IS NOT NULL
          ORDER BY latest_run.week_number DESC NULLS LAST, latest_run.started_at DESC, latest_run.id DESC LIMIT 1;
          IF v_run_id IS NOT NULL THEN
            SELECT v_base_proj || jsonb_build_object(
              'projection_source', 'fantasypros_weekly_avg', 'projection_source_label', 'FantasyPros Week Avg', 'projection_view', 'week_avg',
              'projection_fantasy_points', public.projection_stat_fantasy_points(
                r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
                NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, v_scoring),
              'projection_minutes', r.minutes, 'projection_points', r.points, 'projection_rebounds', r.rebounds,
              'projection_assists', r.assists, 'projection_steals', r.steals, 'projection_blocks', r.blocks,
              'projection_three_pointers_made', r.three_pointers_made, 'projection_turnovers', r.turnovers,
              'projection_games_played', r.games_played, 'projection_field_goal_pct', r.field_goal_pct,
              'projection_free_throw_pct', r.free_throw_pct, 'projection_status', r.source_status,
              'projection_fetched_at', r.fetched_at, 'projection_date', COALESCE(r.projection_date, v_next_date),
              'projection_week_number', r.week_number, 'projection_is_fresh', true
            ) INTO projection
            FROM public.fantasypros_projection_rows r
            WHERE r.run_id = v_run_id AND r.projection_type = 'weekly_avg' AND r.match_status = 'matched'
              AND r.player_id = player.id AND r.season_year = v_cur_season
              AND (v_wk IS NULL OR r.week_number IS NULL OR r.week_number = v_wk)
              AND r.fetched_at >= now() - interval '8 days'
            ORDER BY r.week_number DESC NULLS LAST, r.fetched_at DESC, r.run_id DESC LIMIT 1;
          END IF;
        END IF;
      END IF;
      IF projection IS NULL AND v_wk IS NOT NULL THEN
        SELECT v_base_proj || jsonb_build_object(
          'projection_source', 'internal', 'projection_source_label', 'Internal Projection', 'projection_view', 'fallback',
          'projection_fantasy_points', public.projection_stat_fantasy_points(
            pp.projected_stat_points, pp.projected_rebounds, pp.projected_assists, pp.projected_steals, pp.projected_blocks,
            pp.projected_three_pointers_made, pp.projected_turnovers, pp.projected_field_goals_made, pp.projected_field_goals_attempted,
            pp.projected_free_throws_made, pp.projected_free_throws_attempted, pp.projected_double_doubles, pp.projected_triple_doubles, v_scoring),
          'projection_minutes', pp.projected_minutes, 'projection_points', pp.projected_stat_points, 'projection_rebounds', pp.projected_rebounds,
          'projection_assists', pp.projected_assists, 'projection_steals', pp.projected_steals, 'projection_blocks', pp.projected_blocks,
          'projection_three_pointers_made', pp.projected_three_pointers_made, 'projection_turnovers', pp.projected_turnovers,
          'projection_games_played', NULL::int, 'projection_field_goal_pct', NULL::numeric, 'projection_free_throw_pct', NULL::numeric,
          'projection_status', NULL::text, 'projection_fetched_at', pp.fetched_at, 'projection_date', v_next_date,
          'projection_week_number', pp.week_number, 'projection_is_fresh', true
        ) INTO projection
        FROM public.player_projections pp
        WHERE pp.season_year = v_cur_season AND pp.week_number = v_wk AND pp.projected_stat_points IS NOT NULL AND pp.player_id = player.id
        ORDER BY pp.fetched_at DESC LIMIT 1;
      END IF;
      IF projection IS NULL THEN
        SELECT v_base_proj || jsonb_build_object(
          'projection_source', 'season_avg', 'projection_source_label', 'Season Avg', 'projection_view', 'fallback',
          'projection_fantasy_points', public.projection_stat_fantasy_points(
            avg.avg_points, avg.avg_rebounds, avg.avg_assists, avg.avg_steals, avg.avg_blocks,
            avg.avg_three_pointers_made, avg.avg_turnovers, avg.avg_field_goals_made, avg.avg_field_goals_attempted,
            avg.avg_free_throws_made, avg.avg_free_throws_attempted,
            CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.double_doubles, 0)::numeric / avg.games_played ELSE 0 END,
            CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.triple_doubles, 0)::numeric / avg.games_played ELSE 0 END, v_scoring),
          'projection_minutes', avg.avg_minutes_played, 'projection_points', avg.avg_points, 'projection_rebounds', avg.avg_rebounds,
          'projection_assists', avg.avg_assists, 'projection_steals', avg.avg_steals, 'projection_blocks', avg.avg_blocks,
          'projection_three_pointers_made', avg.avg_three_pointers_made, 'projection_turnovers', avg.avg_turnovers,
          'projection_games_played', avg.games_played::int, 'projection_field_goal_pct', NULL::numeric, 'projection_free_throw_pct', NULL::numeric,
          'projection_status', NULL::text, 'projection_fetched_at', NULL::timestamptz, 'projection_date', v_next_date,
          'projection_week_number', NULL::int, 'projection_is_fresh', true
        ) INTO projection
        FROM public.mv_player_season_averages avg
        WHERE avg.season_year = v_cur_season AND avg.player_id = player.id
        LIMIT 1;
      END IF;
      SELECT r.* INTO own FROM public.roster_players r WHERE r.league_id = p_league_id AND r.league_season_id = (context->>'seasonId')::uuid AND r.player_id = player.id LIMIT 1;
      SELECT team_name INTO owner_name FROM public.league_members WHERE id = own.member_id;
      SELECT max(clears_at) INTO waiver_time FROM public.waiver_wire_log WHERE league_id = p_league_id AND player_id = player.id AND cleared_at IS NULL AND clears_at > now() AND league_season_id = (context->>'seasonId')::uuid;
      RETURN jsonb_build_object('context', context, 'player', to_jsonb(player) || jsonb_build_object('display_name', COALESCE(player.display_name, concat_ws(' ', player.first_name, player.last_name)),
        'five_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id
          AND ranking.source='hashtagbasketball.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1),
        'three_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id
          AND ranking.source='hashtagbasketball.com/points-3' ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1)),
        'availableSeasons', COALESCE((SELECT jsonb_agg(season_year ORDER BY season_year DESC) FROM (
          SELECT season_year FROM public.mv_player_season_averages WHERE player_id = player.id UNION SELECT public.current_season_year_et()) years), '[]'),
        'averages', CASE WHEN COALESCE((average->>'games_played')::integer, 0) > 0 THEN jsonb_build_object(
          'gamesPlayed', average->'games_played', 'avgPoints', COALESCE(NULLIF(average->'avg_points', 'null'), '0'), 'avgRebounds', COALESCE(NULLIF(average->'avg_rebounds', 'null'), '0'),
          'avgAssists', COALESCE(NULLIF(average->'avg_assists', 'null'), '0'), 'avgSteals', COALESCE(NULLIF(average->'avg_steals', 'null'), '0'), 'avgBlocks', COALESCE(NULLIF(average->'avg_blocks', 'null'), '0'),
          'avgTurnovers', COALESCE(NULLIF(average->'avg_turnovers', 'null'), '0'), 'avgThreePointersMade', COALESCE(NULLIF(average->'avg_three_pointers_made', 'null'), '0'),
          'avgFieldGoalsMade', COALESCE(NULLIF(average->'avg_field_goals_made', 'null'), '0'), 'avgFieldGoalsAttempted', COALESCE(NULLIF(average->'avg_field_goals_attempted', 'null'), '0'),
          'avgFreeThrowsMade', COALESCE(NULLIF(average->'avg_free_throws_made', 'null'), '0'), 'avgFreeThrowsAttempted', COALESCE(NULLIF(average->'avg_free_throws_attempted', 'null'), '0'),
          'avgMinutesPlayed', COALESCE(NULLIF(average->'avg_minutes_played', 'null'), '0'), 'doubleDoubles', COALESCE(NULLIF(average->'double_doubles', 'null'), '0'), 'tripleDoubles', COALESCE(NULLIF(average->'triple_doubles', 'null'), '0')) END,
        'avgFantasyPoints', fantasy, 'nextProjection', projection, 'scoringSettings', context->'league'->'scoring_settings',
        'pickup', jsonb_build_object('status', CASE WHEN own.member_id = p_member_id THEN jsonb_build_object('status', 'mine', 'rosterPlayerId', own.id, 'isOnTaxi', own.is_on_taxi)
          WHEN own.id IS NOT NULL THEN jsonb_build_object('status', 'taken', 'ownerTeamName', COALESCE(owner_name, 'Team'), 'isOnTaxi', own.is_on_taxi)
          WHEN waiver_time IS NOT NULL THEN jsonb_build_object('status', 'on_waivers', 'logId', '', 'clearsAt', waiver_time) ELSE jsonb_build_object('status', 'free_agent') END,
          'transactionState', public.view_transaction_state(p_league_id, p_member_id, p_params),
          'claimPending', EXISTS (SELECT 1 FROM public.waiver_claims WHERE member_id = p_member_id AND league_id = p_league_id AND league_season_id = (context->>'seasonId')::uuid AND player_id = player.id AND status = 'pending'),
          'roster', COALESCE((SELECT jsonb_agg(jsonb_build_object('is_on_ir', is_on_ir, 'is_on_taxi', is_on_taxi)) FROM public.roster_players WHERE member_id = p_member_id AND league_id = p_league_id AND league_season_id = (context->>'seasonId')::uuid), '[]')));
    END;
  END IF;
  context := public.view_context(p_league_id, p_member_id,
    p_params || jsonb_build_object('seasonYear', COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())));
  SELECT * INTO player FROM public.players WHERE id = (p_params->>'playerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT averages, avg_fantasy_points INTO average, fantasy FROM public.player_season_averages
    WHERE league_id = p_league_id AND player_id = player.id AND season_year = (context->>'seasonYear')::integer;
  IF NOT FOUND THEN
    SELECT to_jsonb(row) INTO average FROM public.mv_player_season_averages row WHERE player_id = player.id AND season_year = (context->>'seasonYear')::integer;
    SELECT avg_fantasy_points INTO fantasy FROM public.v_player_avg_fantasy_points WHERE league_id = p_league_id AND player_id = player.id AND season_year = (context->>'seasonYear')::integer;
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(stat) - 'game_id' || jsonb_build_object('nba_games', to_jsonb(game)) ORDER BY stat.game_date DESC, stat.id DESC), '[]')
    INTO lines FROM (SELECT stat.* FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id
      WHERE stat.player_id = player.id AND stat.season_year = (context->>'seasonYear')::integer AND game.nba_game_id LIKE '002%'
      ORDER BY stat.game_date DESC, stat.id DESC LIMIT 100) stat JOIN public.nba_games game ON game.id = stat.game_id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'transactionType', t.transaction_type, 'label', CASE t.transaction_type
    WHEN 'fa_add' THEN 'Added' WHEN 'fa_drop' THEN 'Dropped' WHEN 'waiver_add' THEN 'Claimed' WHEN 'waiver_drop' THEN 'Dropped'
    WHEN 'trade_in' THEN 'Acquired via Trade' WHEN 'trade_out' THEN 'Traded Away' WHEN 'ir_designate' THEN 'Placed on IR'
    WHEN 'ir_return' THEN 'Activated from IR' WHEN 'taxi_designate' THEN 'Placed on Taxi Squad' WHEN 'taxi_return' THEN 'Activated from Taxi Squad'
    WHEN 'draft_won' THEN 'Drafted' WHEN 'carry_over' THEN 'Carried Over' ELSE t.transaction_type END,
    'teamName', COALESCE(member.team_name, 'Unknown'), 'occurredAt', t.occurred_at) ORDER BY t.occurred_at DESC, t.id DESC), '[]')
    INTO transactions FROM (SELECT * FROM public.roster_transactions WHERE league_id = p_league_id AND player_id = player.id
      ORDER BY occurred_at DESC, id DESC LIMIT 20) t LEFT JOIN public.league_members member ON member.id = t.member_id;
  v_cur_season := public.current_season_year_et();
  v_today := (context->>'today')::date;
  v_scoring := context->'league'->'scoring_settings';
  v_uses_fp_unsupported := (
    COALESCE((v_scoring->>'field_goals_made')::numeric, 0) <> 0 OR
    COALESCE((v_scoring->>'field_goals_attempted')::numeric, 0) <> 0 OR
    COALESCE((v_scoring->>'free_throws_made')::numeric, 0) <> 0 OR
    COALESCE((v_scoring->>'free_throws_attempted')::numeric, 0) <> 0
  );
  IF player.nba_team IS NOT NULL THEN
    SELECT ng.game_date,
      CASE WHEN ng.home_team = player.nba_team THEN 'vs ' || COALESCE(ng.away_team, '?') ELSE '@ ' || COALESCE(ng.home_team, '?') END,
      ng.game_time
    INTO v_next_date, v_next_opp, v_next_time
    FROM public.nba_games ng
    WHERE ng.season_year = v_cur_season
      AND public.is_regular_season_game_id(ng.nba_game_id)
      AND ng.game_date >= v_today
      AND ng.status NOT IN ('InProgress', 'Final')
      AND (ng.game_time IS NULL OR ng.game_time > now())
      AND (ng.started_at IS NULL OR ng.started_at > now())
      AND player.nba_team IN (ng.home_team, ng.away_team)
    ORDER BY ng.game_date ASC, ng.game_time ASC NULLS LAST, ng.id ASC
    LIMIT 1;
  END IF;
  v_base_proj := jsonb_build_object(
    'player_id', player.id,
    'display_name', COALESCE(player.display_name, concat_ws(' ', player.first_name, player.last_name)),
    'nba_team', player.nba_team,
    'position', player.position::text,
    'eligible_positions', ARRAY(SELECT pos::text FROM unnest(player.eligible_positions) AS pos),
    'injury_status', player.injury_status,
    'headshot_url', player.headshot_url,
    'nba_id', player.nba_id,
    'next_game_date', v_next_date,
    'next_game_opponent', v_next_opp,
    'next_game_time', v_next_time
  );
  SELECT v_base_proj || jsonb_build_object(
    'projection_source', 'sleeper', 'projection_source_label', 'Sleeper (RotoWire)', 'projection_view', 'today',
    'projection_fantasy_points', ROUND(sum(public.projection_stat_fantasy_points(
      r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
      r.field_goals_made, r.field_goals_attempted, r.free_throws_made, r.free_throws_attempted,
      r.double_doubles, r.triple_doubles, v_scoring)), 2),
    'projection_minutes', sum(r.minutes), 'projection_points', sum(r.points), 'projection_rebounds', sum(r.rebounds),
    'projection_assists', sum(r.assists), 'projection_steals', sum(r.steals), 'projection_blocks', sum(r.blocks),
    'projection_three_pointers_made', sum(r.three_pointers_made), 'projection_turnovers', sum(r.turnovers),
    'projection_games_played', count(*)::int,
    'projection_field_goal_pct', 100 * sum(r.field_goals_made) / NULLIF(sum(r.field_goals_attempted), 0),
    'projection_free_throw_pct', 100 * sum(r.free_throws_made) / NULLIF(sum(r.free_throws_attempted), 0),
    'projection_status', NULL::text, 'projection_fetched_at', max(r.fetched_at),
    'projection_date', COALESCE(min(r.game_date), v_next_date), 'projection_week_number', min(r.week_number),
    'projection_is_fresh', max(r.fetched_at) >= now() - interval '36 hours'
  ) INTO projection
  FROM public.sleeper_projection_rows r
  WHERE r.season_year = v_cur_season AND r.player_id = player.id
    AND (r.game_date < v_today OR r.team = player.nba_team)
    AND r.game_date = COALESCE(v_next_date, v_today)
    AND EXISTS (
      SELECT 1 FROM public.nba_games ng
      WHERE ng.season_year = v_cur_season AND public.is_regular_season_game_id(ng.nba_game_id)
        AND ng.game_date = r.game_date
        AND ((ng.home_team = r.team AND ng.away_team = r.opponent) OR (ng.away_team = r.team AND ng.home_team = r.opponent))
    )
  HAVING count(*) > 0;
  IF projection IS NULL AND NOT v_uses_fp_unsupported THEN
    SELECT latest_run.id INTO v_run_id FROM public.projection_sync_runs latest_run
    WHERE latest_run.source = 'fantasypros' AND latest_run.projection_type = 'daily'
      AND latest_run.projection_date = v_today AND latest_run.status = 'success' AND latest_run.completed_at IS NOT NULL
    ORDER BY latest_run.started_at DESC, latest_run.id DESC LIMIT 1;
    IF v_run_id IS NOT NULL THEN
      SELECT v_base_proj || jsonb_build_object(
        'projection_source', 'fantasypros_daily', 'projection_source_label', 'FantasyPros Daily', 'projection_view', 'today',
        'projection_fantasy_points', public.projection_stat_fantasy_points(
          r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
          NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, v_scoring),
        'projection_minutes', r.minutes, 'projection_points', r.points, 'projection_rebounds', r.rebounds,
        'projection_assists', r.assists, 'projection_steals', r.steals, 'projection_blocks', r.blocks,
        'projection_three_pointers_made', r.three_pointers_made, 'projection_turnovers', r.turnovers,
        'projection_games_played', r.games_played, 'projection_field_goal_pct', r.field_goal_pct,
        'projection_free_throw_pct', r.free_throw_pct, 'projection_status', r.source_status,
        'projection_fetched_at', r.fetched_at, 'projection_date', COALESCE(r.projection_date, v_next_date),
        'projection_week_number', r.week_number, 'projection_is_fresh', true
      ) INTO projection
      FROM public.fantasypros_projection_rows r
      WHERE r.run_id = v_run_id AND r.projection_type = 'daily' AND r.match_status = 'matched'
        AND r.player_id = player.id AND r.projection_date = v_today AND r.fetched_at >= now() - interval '36 hours'
      ORDER BY r.fetched_at DESC, r.run_id DESC LIMIT 1;
    END IF;
  END IF;
  IF projection IS NULL THEN
    SELECT sw.week_number INTO v_wk FROM public.season_weeks sw
    WHERE sw.season_year = v_cur_season AND sw.week_start <= v_today AND sw.week_end >= v_today LIMIT 1;
    IF NOT v_uses_fp_unsupported THEN
      SELECT latest_run.id INTO v_run_id FROM public.projection_sync_runs latest_run
      WHERE latest_run.source = 'fantasypros' AND latest_run.projection_type = 'weekly_avg'
        AND latest_run.season_year = v_cur_season AND (v_wk IS NULL OR latest_run.week_number IS NULL OR latest_run.week_number = v_wk)
        AND latest_run.status = 'success' AND latest_run.completed_at IS NOT NULL
      ORDER BY latest_run.week_number DESC NULLS LAST, latest_run.started_at DESC, latest_run.id DESC LIMIT 1;
      IF v_run_id IS NOT NULL THEN
        SELECT v_base_proj || jsonb_build_object(
          'projection_source', 'fantasypros_weekly_avg', 'projection_source_label', 'FantasyPros Week Avg', 'projection_view', 'week_avg',
          'projection_fantasy_points', public.projection_stat_fantasy_points(
            r.points, r.rebounds, r.assists, r.steals, r.blocks, r.three_pointers_made, r.turnovers,
            NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, v_scoring),
          'projection_minutes', r.minutes, 'projection_points', r.points, 'projection_rebounds', r.rebounds,
          'projection_assists', r.assists, 'projection_steals', r.steals, 'projection_blocks', r.blocks,
          'projection_three_pointers_made', r.three_pointers_made, 'projection_turnovers', r.turnovers,
          'projection_games_played', r.games_played, 'projection_field_goal_pct', r.field_goal_pct,
          'projection_free_throw_pct', r.free_throw_pct, 'projection_status', r.source_status,
          'projection_fetched_at', r.fetched_at, 'projection_date', COALESCE(r.projection_date, v_next_date),
          'projection_week_number', r.week_number, 'projection_is_fresh', true
        ) INTO projection
        FROM public.fantasypros_projection_rows r
        WHERE r.run_id = v_run_id AND r.projection_type = 'weekly_avg' AND r.match_status = 'matched'
          AND r.player_id = player.id AND r.season_year = v_cur_season
          AND (v_wk IS NULL OR r.week_number IS NULL OR r.week_number = v_wk)
          AND r.fetched_at >= now() - interval '8 days'
        ORDER BY r.week_number DESC NULLS LAST, r.fetched_at DESC, r.run_id DESC LIMIT 1;
      END IF;
    END IF;
  END IF;
  IF projection IS NULL AND v_wk IS NOT NULL THEN
    SELECT v_base_proj || jsonb_build_object(
      'projection_source', 'internal', 'projection_source_label', 'Internal Projection', 'projection_view', 'fallback',
      'projection_fantasy_points', public.projection_stat_fantasy_points(
        pp.projected_stat_points, pp.projected_rebounds, pp.projected_assists, pp.projected_steals, pp.projected_blocks,
        pp.projected_three_pointers_made, pp.projected_turnovers, pp.projected_field_goals_made, pp.projected_field_goals_attempted,
        pp.projected_free_throws_made, pp.projected_free_throws_attempted, pp.projected_double_doubles, pp.projected_triple_doubles, v_scoring),
      'projection_minutes', pp.projected_minutes, 'projection_points', pp.projected_stat_points, 'projection_rebounds', pp.projected_rebounds,
      'projection_assists', pp.projected_assists, 'projection_steals', pp.projected_steals, 'projection_blocks', pp.projected_blocks,
      'projection_three_pointers_made', pp.projected_three_pointers_made, 'projection_turnovers', pp.projected_turnovers,
      'projection_games_played', NULL::int, 'projection_field_goal_pct', NULL::numeric, 'projection_free_throw_pct', NULL::numeric,
      'projection_status', NULL::text, 'projection_fetched_at', pp.fetched_at, 'projection_date', v_next_date,
      'projection_week_number', pp.week_number, 'projection_is_fresh', true
    ) INTO projection
    FROM public.player_projections pp
    WHERE pp.season_year = v_cur_season AND pp.week_number = v_wk AND pp.projected_stat_points IS NOT NULL AND pp.player_id = player.id
    ORDER BY pp.fetched_at DESC LIMIT 1;
  END IF;
  IF projection IS NULL THEN
    SELECT v_base_proj || jsonb_build_object(
      'projection_source', 'season_avg', 'projection_source_label', 'Season Avg', 'projection_view', 'fallback',
      'projection_fantasy_points', public.projection_stat_fantasy_points(
        avg.avg_points, avg.avg_rebounds, avg.avg_assists, avg.avg_steals, avg.avg_blocks,
        avg.avg_three_pointers_made, avg.avg_turnovers, avg.avg_field_goals_made, avg.avg_field_goals_attempted,
        avg.avg_free_throws_made, avg.avg_free_throws_attempted,
        CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.double_doubles, 0)::numeric / avg.games_played ELSE 0 END,
        CASE WHEN COALESCE(avg.games_played, 0) > 0 THEN COALESCE(avg.triple_doubles, 0)::numeric / avg.games_played ELSE 0 END, v_scoring),
      'projection_minutes', avg.avg_minutes_played, 'projection_points', avg.avg_points, 'projection_rebounds', avg.avg_rebounds,
      'projection_assists', avg.avg_assists, 'projection_steals', avg.avg_steals, 'projection_blocks', avg.avg_blocks,
      'projection_three_pointers_made', avg.avg_three_pointers_made, 'projection_turnovers', avg.avg_turnovers,
      'projection_games_played', avg.games_played::int, 'projection_field_goal_pct', NULL::numeric, 'projection_free_throw_pct', NULL::numeric,
      'projection_status', NULL::text, 'projection_fetched_at', NULL::timestamptz, 'projection_date', v_next_date,
      'projection_week_number', NULL::int, 'projection_is_fresh', true
    ) INTO projection
    FROM public.mv_player_season_averages avg
    WHERE avg.season_year = v_cur_season AND avg.player_id = player.id
    LIMIT 1;
  END IF;
  WITH sc AS (
    SELECT
      COALESCE((v_scoring->>'points')::numeric, 0) AS c_pts,
      COALESCE((v_scoring->>'rebounds')::numeric, 0) AS c_reb,
      COALESCE((v_scoring->>'assists')::numeric, 0) AS c_ast,
      COALESCE((v_scoring->>'steals')::numeric, 0) AS c_stl,
      COALESCE((v_scoring->>'blocks')::numeric, 0) AS c_blk,
      COALESCE((v_scoring->>'turnovers')::numeric, 0) AS c_tov,
      COALESCE((v_scoring->>'three_pointers_made')::numeric, 0) AS c_tpm,
      COALESCE((v_scoring->>'field_goals_made')::numeric, 0) AS c_fgm,
      COALESCE((v_scoring->>'field_goals_attempted')::numeric, 0) AS c_fga,
      COALESCE((v_scoring->>'free_throws_made')::numeric, 0) AS c_ftm,
      COALESCE((v_scoring->>'free_throws_attempted')::numeric, 0) AS c_fta,
      COALESCE((v_scoring->>'double_double')::numeric, 0) AS c_dd,
      COALESCE((v_scoring->>'triple_double')::numeric, 0) AS c_td
  ), ordered AS (
    SELECT line, line->'nba_games' AS game, COALESCE((line->>'is_home')::boolean,
      CASE WHEN line->'nba_games'->>'home_team' = player.nba_team THEN true WHEN line->'nba_games'->>'away_team' = player.nba_team THEN false END) AS home
    FROM jsonb_array_elements(lines) line
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('gameId', line->'id', 'nbaGameId', game->'id', 'gameDate', game->'game_date',
    'opponent', CASE WHEN home THEN 'vs ' || (game->>'away_team') WHEN home = false THEN '@ ' || (game->>'home_team')
      ELSE (game->>'away_team') || ' @ ' || (game->>'home_team') END, 'isHome', COALESCE(home, false),
    'live', replace(lower(game->>'status'), '_', '') = 'inprogress', 'didNotPlay', line->'did_not_play',
    'minutes', line->'minutes_played', 'points', COALESCE(NULLIF(line->'points', 'null'), '0'), 'rebounds', COALESCE(NULLIF(line->'rebounds', 'null'), '0'),
    'assists', COALESCE(NULLIF(line->'assists', 'null'), '0'), 'steals', COALESCE(NULLIF(line->'steals', 'null'), '0'), 'blocks', COALESCE(NULLIF(line->'blocks', 'null'), '0'),
    'turnovers', COALESCE(NULLIF(line->'turnovers', 'null'), '0'), 'personalFouls', COALESCE(NULLIF(line->'personal_fouls', 'null'), '0'),
    'fgMade', COALESCE(NULLIF(line->'field_goals_made', 'null'), '0'), 'fgAttempted', COALESCE(NULLIF(line->'field_goals_attempted', 'null'), '0'),
    'threeMade', COALESCE(NULLIF(line->'three_pointers_made', 'null'), '0'), 'threeAttempted', COALESCE(NULLIF(line->'three_pointers_attempted', 'null'), '0'),
    'ftMade', COALESCE(NULLIF(line->'free_throws_made', 'null'), '0'), 'ftAttempted', COALESCE(NULLIF(line->'free_throws_attempted', 'null'), '0'),
    'plusMinus', COALESCE(NULLIF(line->'plus_minus', 'null'), '0'), 'doubleDouble', COALESCE(NULLIF(line->'double_double', 'null'), 'false'),
    'tripleDouble', COALESCE(NULLIF(line->'triple_double', 'null'), 'false')) ORDER BY game->>'game_date' DESC, line->>'id' DESC), '[]'),
    COALESCE(jsonb_object_agg(line->>'id', CASE WHEN (line->>'did_not_play')::boolean THEN 0 ELSE round(
      COALESCE((line->>'points')::numeric, 0) * sc.c_pts +
      COALESCE((line->>'rebounds')::numeric, 0) * sc.c_reb +
      COALESCE((line->>'assists')::numeric, 0) * sc.c_ast +
      COALESCE((line->>'steals')::numeric, 0) * sc.c_stl +
      COALESCE((line->>'blocks')::numeric, 0) * sc.c_blk +
      COALESCE((line->>'turnovers')::numeric, 0) * sc.c_tov +
      COALESCE((line->>'three_pointers_made')::numeric, 0) * sc.c_tpm +
      COALESCE((line->>'field_goals_made')::numeric, 0) * sc.c_fgm +
      COALESCE((line->>'field_goals_attempted')::numeric, 0) * sc.c_fga +
      COALESCE((line->>'free_throws_made')::numeric, 0) * sc.c_ftm +
      COALESCE((line->>'free_throws_attempted')::numeric, 0) * sc.c_fta +
      CASE WHEN (line->>'double_double')::boolean THEN sc.c_dd ELSE 0 END +
      CASE WHEN (line->>'triple_double')::boolean THEN sc.c_td ELSE 0 END
    , 2) END), '{}')
    INTO games, fantasy_map FROM ordered CROSS JOIN sc;
  IF fantasy IS NULL THEN
    SELECT COALESCE(avg((fantasy_map->>(line->>'id'))::numeric) FILTER (WHERE NOT (line->>'did_not_play')::boolean), 0) INTO fantasy
      FROM jsonb_array_elements(lines) line;
  END IF;
  RETURN jsonb_build_object('context', context, 'player', to_jsonb(player) || jsonb_build_object('display_name', COALESCE(player.display_name, concat_ws(' ', player.first_name, player.last_name)),
    'five_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id
          AND ranking.source='hashtagbasketball.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1),
        'three_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id
          AND ranking.source='hashtagbasketball.com/points-3' ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1)),
    'availableSeasons', COALESCE((SELECT jsonb_agg(season_year ORDER BY season_year DESC) FROM (
      SELECT season_year FROM public.mv_player_season_averages WHERE player_id = player.id
      UNION SELECT public.current_season_year_et()) years), '[]'),
    'averages', CASE WHEN COALESCE((average->>'games_played')::integer, 0) > 0 THEN jsonb_build_object(
      'gamesPlayed', average->'games_played', 'avgPoints', COALESCE(NULLIF(average->'avg_points', 'null'), '0'), 'avgRebounds', COALESCE(NULLIF(average->'avg_rebounds', 'null'), '0'),
      'avgAssists', COALESCE(NULLIF(average->'avg_assists', 'null'), '0'), 'avgSteals', COALESCE(NULLIF(average->'avg_steals', 'null'), '0'), 'avgBlocks', COALESCE(NULLIF(average->'avg_blocks', 'null'), '0'),
      'avgTurnovers', COALESCE(NULLIF(average->'avg_turnovers', 'null'), '0'), 'avgThreePointersMade', COALESCE(NULLIF(average->'avg_three_pointers_made', 'null'), '0'),
      'avgFieldGoalsMade', COALESCE(NULLIF(average->'avg_field_goals_made', 'null'), '0'), 'avgFieldGoalsAttempted', COALESCE(NULLIF(average->'avg_field_goals_attempted', 'null'), '0'),
      'avgFreeThrowsMade', COALESCE(NULLIF(average->'avg_free_throws_made', 'null'), '0'), 'avgFreeThrowsAttempted', COALESCE(NULLIF(average->'avg_free_throws_attempted', 'null'), '0'),
      'avgMinutesPlayed', COALESCE(NULLIF(average->'avg_minutes_played', 'null'), '0'), 'doubleDoubles', COALESCE(NULLIF(average->'double_doubles', 'null'), '0'), 'tripleDoubles', COALESCE(NULLIF(average->'triple_doubles', 'null'), '0')) END,
    'avgFantasyPoints', fantasy, 'lines', lines, 'transactions', transactions, 'projection', projection, 'nextProjection', projection,
    'gameLog', COALESCE((SELECT jsonb_agg(game ORDER BY ordinal) FROM jsonb_array_elements(games) WITH ORDINALITY entries(game, ordinal)
      WHERE ordinal <= LEAST(GREATEST(COALESCE((p_params->>'gameLimit')::integer, 15), 1), 100)), '[]'),
    'hasMoreGames', jsonb_array_length(games) > LEAST(GREATEST(COALESCE((p_params->>'gameLimit')::integer, 15), 1), 100),
    'includesLive', EXISTS (SELECT 1 FROM jsonb_array_elements(games) game WHERE (game->>'live')::boolean AND NOT (game->>'didNotPlay')::boolean),
    'liveGame', (SELECT game FROM jsonb_array_elements(games) game WHERE (game->>'live')::boolean AND NOT (game->>'didNotPlay')::boolean LIMIT 1),
    'fantasyPointsMap', fantasy_map, 'selectedSeason', (context->>'seasonYear')::integer,
    'ownership', (SELECT jsonb_build_object('memberId', r.member_id, 'teamName', COALESCE(m.team_name, 'Team'), 'isOnTaxi', r.is_on_taxi) FROM public.roster_players r JOIN public.league_members m ON m.id = r.member_id WHERE r.league_id = p_league_id AND r.league_season_id = (context->>'seasonId')::uuid AND r.player_id = player.id LIMIT 1),
    'clearsAt', (SELECT max(clears_at) FROM public.waiver_wire_log WHERE league_id = p_league_id AND player_id = player.id AND cleared_at IS NULL AND clears_at > now() AND league_season_id = (context->>'seasonId')::uuid),
    'scoringSettings', context->'league'->'scoring_settings', 'roster', public.view_roster(p_league_id, p_member_id, p_params));
END;
$$;
