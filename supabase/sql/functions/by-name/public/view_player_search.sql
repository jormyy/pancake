-- Canonical SQL source for public.view_player_search.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
