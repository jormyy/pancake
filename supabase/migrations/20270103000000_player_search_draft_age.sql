BEGIN;
SET LOCAL lock_timeout = '5s';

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
      CASE WHEN p_sort_by = 'draft_age' THEN array_position(p_include_player_ids, p.id) END,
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
          CASE WHEN p_sort_by = 'draft_age' THEN array_position(p_include_player_ids, filtered_base.id) END,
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

COMMIT;
