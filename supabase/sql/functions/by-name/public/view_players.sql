-- Canonical SQL source for public.view_players.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_players(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; players jsonb; ownership jsonb; waivers jsonb; pending jsonb; transaction_state jsonb;
  week_days jsonb; claims_data jsonb; visible_totals jsonb := '[]'::jsonb;
  owned_ids uuid[]; my_owned_ids uuid[]; waiver_ids_arr uuid[]; visible_ids uuid[];
  include_ids uuid[]; exclude_ids uuid[]; page_size integer := LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 20), 1), 50);
  v_season_year integer; v_week_number integer; v_today date; v_season_id uuid; v_is_current boolean;
  v_totals_season integer; v_needs_rounding boolean;
  draft_age_before integer := (p_params->>'draftAgeBefore')::integer;
  draft_ages jsonb;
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
  IF draft_age_before IS NOT NULL THEN
    -- NBA draft dates are local calendar days, not the year a fantasy league held its draft.
    -- Add each announced class here; never substitute a June date for an unknown round.
    WITH calendar(year, first_night, second_night) AS (VALUES
      (2003, DATE '2003-06-26', NULL::date), (2004, '2004-06-24', NULL), (2005, '2005-06-28', NULL),
      (2006, '2006-06-28', NULL), (2007, '2007-06-28', NULL), (2008, '2008-06-26', NULL),
      (2009, '2009-06-25', NULL), (2010, '2010-06-24', NULL), (2011, '2011-06-23', NULL),
      (2012, '2012-06-28', NULL), (2013, '2013-06-27', NULL), (2014, '2014-06-26', NULL),
      (2015, '2015-06-25', NULL), (2016, '2016-06-23', NULL), (2017, '2017-06-22', NULL),
      (2018, '2018-06-21', NULL), (2019, '2019-06-20', NULL), (2020, '2020-11-18', NULL),
      (2021, '2021-07-29', NULL), (2022, '2022-06-23', NULL), (2023, '2023-06-22', NULL),
      (2024, '2024-06-26', '2024-06-27'), (2025, '2025-06-25', '2025-06-26'), (2026, '2026-06-23', '2026-06-24')
    ), picks AS (
      SELECT p.id, p.display_name, p.birthdate,
        CASE p.draft_round WHEN 1 THEN c.first_night WHEN 2 THEN COALESCE(c.second_night, c.first_night) END AS picked
      FROM public.players p JOIN calendar c ON c.year = p.draft_year
      WHERE p.draft_status = 'drafted' AND p.birthdate IS NOT NULL
        AND (include_ids IS NULL OR p.id = ANY(include_ids)) AND p.id <> ALL(exclude_ids)
    ), ages AS (
      SELECT *, extract(year FROM age(picked::timestamp, birthdate::timestamp))::integer AS years
      FROM picks WHERE picked >= birthdate
    ), eligible AS (
      SELECT *, picked - (birthdate + make_interval(years => years))::date AS days
      FROM ages WHERE years < draft_age_before
    )
    -- Carry the ranking through both search plans so filtering and pagination stay in one place.
    SELECT COALESCE(array_agg(id ORDER BY years, days, display_name, id), '{}'),
      jsonb_object_agg(id, jsonb_build_object('draft_age', jsonb_build_object('years', years, 'days', days)))
    INTO include_ids, draft_ages FROM eligible;
  END IF;
  SELECT COALESCE(jsonb_agg((to_jsonb(player) - 'ordinality') || jsonb_build_object('dynasty_rank', dp.dynasty_rank)
      || COALESCE(draft_ages->player.id::text, '{}') ORDER BY player.ordinality), '[]') INTO players
    FROM public.view_player_search(
      p_query := COALESCE(p_params->>'query', ''), p_position := COALESCE(p_params->>'position', 'ALL'),
      p_teams := ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_params->'teams', '[]'))), p_league_id := p_league_id,
      p_playing_teams := CASE WHEN p_params->>'playing' = 'today' THEN ARRAY(SELECT home_team FROM public.nba_games WHERE game_date = (context->>'today')::date UNION SELECT away_team FROM public.nba_games WHERE game_date = (context->>'today')::date) WHEN p_params ? 'playingTeams' THEN ARRAY(SELECT jsonb_array_elements_text(p_params->'playingTeams')) END,
      p_excluded_teams := CASE WHEN p_params->>'playing' = 'not_today' THEN ARRAY(SELECT home_team FROM public.nba_games WHERE game_date = (context->>'today')::date UNION SELECT away_team FROM public.nba_games WHERE game_date = (context->>'today')::date) ELSE ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_params->'excludedTeams', '[]'))) END,
      p_include_player_ids := include_ids, p_exclude_player_ids := exclude_ids,
      p_rookies_only := COALESCE((p_params->>'rookiesOnly')::boolean, false), p_health := COALESCE(p_params->>'health', 'all'),
      p_sort_by := CASE WHEN draft_age_before IS NOT NULL THEN 'draft_age' ELSE COALESCE(p_params->>'sortBy', 'fpts') END,
      p_sort_dir := COALESCE(p_params->>'sortDir', 'desc'),
      p_season_year := (p_params->>'seasonYear')::integer, p_limit := page_size,
      p_stats_days := (p_params->>'statsDays')::integer,
      p_offset := GREATEST(COALESCE((p_params->>'offset')::integer, 0), 0)) WITH ORDINALITY AS player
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
    'hasMore', jsonb_array_length(players) = page_size, 'weekDays', week_days, 'supportsDraftAge', true,
    'visibleTotals', visible_totals)
    || CASE WHEN p_params->>'statsDays' IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('statsWindow', public.stats_window((p_params->>'statsDays')::integer)) END;
END;
$$;
