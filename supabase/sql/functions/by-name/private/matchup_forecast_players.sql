CREATE OR REPLACE FUNCTION private.matchup_forecast_players(p_matchup_id uuid)
RETURNS TABLE(member_id uuid,player_id uuid,is_on_ir boolean,is_on_taxi boolean)
LANGUAGE sql STABLE SET search_path='' AS $$
  WITH matchup AS MATERIALIZED (
    SELECT m.*,s.season_year,(now() AT TIME ZONE 'America/New_York')::date AS today
    FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id
    WHERE m.id=p_matchup_id AND NOT m.is_voided
  ), roster AS MATERIALIZED (
    SELECT r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi
    FROM matchup m JOIN public.roster_players r ON r.league_id=m.league_id AND r.league_season_id=m.league_season_id
      AND r.member_id IN(m.home_member_id,m.away_member_id)
  ), locked AS (
    SELECT o.player_id FROM private.overnight_forecast_starts(p_matchup_id) o
    UNION
    -- A finished start still occupies its slot during the rest of today's slate.
    SELECT l.player_id FROM matchup m JOIN public.weekly_lineups l ON l.league_season_id=m.league_season_id
      AND l.member_id=ANY(ARRAY[m.home_member_id,m.away_member_id]) AND l.game_date=m.today
      AND l.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number)
    JOIN public.players p ON p.id=l.player_id
    JOIN public.nba_games g ON g.season_year=m.season_year AND g.game_date=l.game_date AND p.nba_team IN(g.home_team,g.away_team)
    WHERE NOT m.is_finalized AND l.slot_type NOT IN('BE','IR') AND public.is_regular_season_game_id(g.nba_game_id)
      AND private.lineup_game_available(g.status,g.game_status_text)
      AND (g.status IN('InProgress','Final') OR g.game_time<=now() OR g.started_at<=now())
  )
  SELECT * FROM roster
  UNION ALL
  -- Null membership supplies projections and game identity, never a candidate for a later lineup.
  SELECT NULL,l.player_id,NULL,NULL FROM locked l WHERE NOT EXISTS(SELECT FROM roster r WHERE r.player_id=l.player_id);
$$;
