CREATE OR REPLACE FUNCTION private.overnight_forecast_starts(p_matchup_id uuid)
RETURNS TABLE(game_id uuid,member_id uuid,player_id uuid)
LANGUAGE sql STABLE SET search_path='' AS $$
  -- Bound the schedule first. Most checks have no overnight game and need no lineup lookup.
  WITH live AS MATERIALIZED (
    SELECT m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,g.id,g.game_date,g.home_team,g.away_team
    FROM public.matchups m
    JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
    JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
    JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
    JOIN public.nba_games g ON g.season_year=s.season_year AND g.game_date BETWEEN w.week_start AND e.week_end
      AND g.game_date=(now() AT TIME ZONE 'America/New_York')::date-1
    WHERE m.id=p_matchup_id AND NOT m.is_finalized AND NOT m.is_voided
      AND g.status='InProgress' AND private.lineup_game_available(g.status,g.game_status_text)
      AND public.is_regular_season_game_id(g.nba_game_id)
  )
  SELECT g.id,l.member_id,l.player_id
  FROM live g
  JOIN public.weekly_lineups l ON l.league_id=g.league_id AND l.league_season_id=g.league_season_id AND l.game_date=g.game_date
    -- ANY keeps the date in the index condition instead of filtering both members' lineup histories.
    AND l.member_id=ANY(ARRAY[g.home_member_id,g.away_member_id]) AND l.slot_type NOT IN('BE','IR')
  JOIN public.roster_players r ON r.league_id=g.league_id AND r.league_season_id=g.league_season_id
    AND r.member_id=l.member_id AND r.player_id=l.player_id
  JOIN public.players p ON p.id=l.player_id AND p.nba_team IN(g.home_team,g.away_team);
$$;
