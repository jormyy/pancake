-- Canonical SQL source for private.playoff_round_start.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.playoff_round_start(p_season_id uuid, p_round int, p_default int)
RETURNS int LANGUAGE sql STABLE SET search_path = '' AS $$
  -- The cutoff is not the first game if that game moved. A later legal
  -- replacement of the schedule must not inherit the old plan's dates.
  SELECT COALESCE((SELECT move.start_week
    FROM private.playoff_round_moves move JOIN public.league_seasons s ON s.id=move.league_season_id
    WHERE move.league_season_id=p_season_id AND move.round_number=p_round
      AND s.playoff_start_week=move.playoff_start_week), p_default);
$$;
