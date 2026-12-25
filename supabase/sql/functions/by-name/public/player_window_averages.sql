CREATE OR REPLACE FUNCTION public.player_window_averages(p_league_id uuid, p_days integer, p_player_ids uuid[] DEFAULT NULL)
RETURNS TABLE(player_id uuid, season_year integer, avg_fantasy_points numeric,
  avg_points numeric, avg_rebounds numeric, avg_assists numeric, avg_steals numeric,
  avg_blocks numeric, avg_turnovers numeric, avg_three_pointers_made numeric,
  avg_minutes_played numeric, games_played integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Inline v_fantasy_points scoring against one league_scoring row to avoid per-stat
  -- view re-joins, while keeping nba_games unmaterialized so idx_pgs_game is used and
  -- preserving public.is_regular_season_game_id for idx_nba_games_regular_game_date.
  WITH selected_window AS MATERIALIZED (
    SELECT
      (dates->>'startDate')::date AS start_date,
      (dates->>'endDate')::date AS end_date,
      public.current_season_year_et() AS season_year
    FROM (SELECT public.stats_window(p_days) AS dates) sw
  ),
  league_scoring AS MATERIALIZED (
    SELECT
      l.id,
      COALESCE((l.scoring_settings->>'points')::numeric, 0) AS pts,
      COALESCE((l.scoring_settings->>'rebounds')::numeric, 0) AS reb,
      COALESCE((l.scoring_settings->>'assists')::numeric, 0) AS ast,
      COALESCE((l.scoring_settings->>'steals')::numeric, 0) AS stl,
      COALESCE((l.scoring_settings->>'blocks')::numeric, 0) AS blk,
      COALESCE((l.scoring_settings->>'turnovers')::numeric, 0) AS tov,
      COALESCE((l.scoring_settings->>'three_pointers_made')::numeric, 0) AS tpm,
      COALESCE((l.scoring_settings->>'field_goals_made')::numeric, 0) AS fgm,
      COALESCE((l.scoring_settings->>'field_goals_attempted')::numeric, 0) AS fga,
      COALESCE((l.scoring_settings->>'free_throws_made')::numeric, 0) AS ftm,
      COALESCE((l.scoring_settings->>'free_throws_attempted')::numeric, 0) AS fta,
      COALESCE((l.scoring_settings->>'double_double')::numeric, 0) AS dd,
      COALESCE((l.scoring_settings->>'triple_double')::numeric, 0) AS td
    FROM public.leagues l
    WHERE l.id = p_league_id
  )
  SELECT
    s.player_id,
    sw.season_year,
    round(avg(
      CASE WHEN ls.id IS NOT NULL THEN round(
        COALESCE(s.points * ls.pts, 0) +
        COALESCE(s.rebounds * ls.reb, 0) +
        COALESCE(s.assists * ls.ast, 0) +
        COALESCE(s.steals * ls.stl, 0) +
        COALESCE(s.blocks * ls.blk, 0) +
        COALESCE(s.turnovers * ls.tov, 0) +
        COALESCE(s.three_pointers_made * ls.tpm, 0) +
        COALESCE(s.field_goals_made * ls.fgm, 0) +
        COALESCE(s.field_goals_attempted * ls.fga, 0) +
        COALESCE(s.free_throws_made * ls.ftm, 0) +
        COALESCE(s.free_throws_attempted * ls.fta, 0) +
        CASE WHEN s.double_double = true THEN ls.dd ELSE 0 END +
        CASE WHEN s.triple_double = true THEN ls.td ELSE 0 END,
        2
      ) END
    ), 2),
    round(avg(s.points), 1),
    round(avg(s.rebounds), 1),
    round(avg(s.assists), 1),
    round(avg(s.steals), 2),
    round(avg(s.blocks), 2),
    round(avg(s.turnovers), 2),
    round(avg(s.three_pointers_made), 2),
    round(avg(s.minutes_played), 1),
    count(*)::integer
  FROM selected_window sw
  JOIN public.nba_games g
    ON g.game_date BETWEEN sw.start_date AND sw.end_date
   AND public.is_regular_season_game_id(g.nba_game_id)
  JOIN public.player_game_stats s
    ON s.game_id = g.id
   AND NOT s.did_not_play
  LEFT JOIN league_scoring ls ON true
  WHERE p_days IS NOT NULL
    AND (p_player_ids IS NULL OR s.player_id = ANY(p_player_ids))
  GROUP BY s.player_id, sw.season_year;
$$;
