-- Canonical SQL source for public.view_player.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_player(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; player public.players%ROWTYPE; average jsonb; fantasy numeric; lines jsonb; transactions jsonb; projection jsonb;
  games jsonb; fantasy_map jsonb;
  v_cur_season int; v_today date; v_scoring jsonb; v_uses_fp_unsupported boolean;
  v_live_date date; v_next_date date; v_next_opp text; v_next_time timestamptz; v_run_id uuid; v_wk int; v_base_proj jsonb;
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
          AND ng.status = 'Scheduled' AND private.lineup_game_available(ng.status, ng.game_status_text)
          AND (ng.game_time IS NULL OR ng.game_time > now())
          AND (ng.started_at IS NULL OR ng.started_at > now())
          AND player.nba_team IN (ng.home_team, ng.away_team)
        ORDER BY ng.game_date ASC, ng.game_time ASC NULLS LAST, ng.id ASC
        LIMIT 1;
        SELECT ng.game_date INTO v_live_date
        FROM public.nba_games ng
        WHERE ng.season_year = v_cur_season AND ng.game_date = v_today
          AND ng.status = 'InProgress' AND private.lineup_game_available(ng.status, ng.game_status_text)
          AND public.is_regular_season_game_id(ng.nba_game_id)
          AND player.nba_team IN (ng.home_team, ng.away_team)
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
        AND r.game_date = COALESCE(v_live_date, v_next_date, v_today)
        AND EXISTS (
          SELECT 1 FROM public.nba_games ng
          WHERE ng.season_year = v_cur_season AND public.is_regular_season_game_id(ng.nba_game_id)
            AND ng.game_date = r.game_date
            AND private.lineup_game_available(ng.status, ng.game_status_text)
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
      AND ng.status = 'Scheduled' AND private.lineup_game_available(ng.status, ng.game_status_text)
      AND (ng.game_time IS NULL OR ng.game_time > now())
      AND (ng.started_at IS NULL OR ng.started_at > now())
      AND player.nba_team IN (ng.home_team, ng.away_team)
    ORDER BY ng.game_date ASC, ng.game_time ASC NULLS LAST, ng.id ASC
    LIMIT 1;
    SELECT ng.game_date INTO v_live_date
    FROM public.nba_games ng
    WHERE ng.season_year = v_cur_season AND ng.game_date = v_today
      AND ng.status = 'InProgress' AND private.lineup_game_available(ng.status, ng.game_status_text)
      AND public.is_regular_season_game_id(ng.nba_game_id)
      AND player.nba_team IN (ng.home_team, ng.away_team)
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
    AND r.game_date = COALESCE(v_live_date, v_next_date, v_today)
    AND EXISTS (
      SELECT 1 FROM public.nba_games ng
      WHERE ng.season_year = v_cur_season AND public.is_regular_season_game_id(ng.nba_game_id)
        AND ng.game_date = r.game_date
        AND private.lineup_game_available(ng.status, ng.game_status_text)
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
