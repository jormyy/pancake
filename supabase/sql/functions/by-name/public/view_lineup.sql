-- Canonical SQL source for public.view_lineup.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
        AND league_season_id = (context->>'seasonId')::uuid AND member_id = target AND target = p_member_id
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
