-- Canonical SQL source for public.get_player_compare_coverage.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_player_compare_coverage(p_season_years int[])
RETURNS TABLE (season_year int, first_recorded date, last_recorded date, recorded_games int, scheduled_games int)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT game.season_year,
    min(game.game_date) FILTER (WHERE game.status = 'Final'),
    max(game.game_date) FILTER (WHERE game.status = 'Final'),
    (count(*) FILTER (WHERE game.status = 'Final'))::int,
    count(*)::int
  FROM public.nba_games game
  WHERE game.season_year = ANY(p_season_years) AND game.nba_game_id LIKE '002%'
  GROUP BY game.season_year;
$$;
