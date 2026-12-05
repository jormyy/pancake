CREATE OR REPLACE FUNCTION private.live_score_basis(p_league_id uuid, p_season_id uuid, p_week integer, p_date date, p_detail_matchup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  v_result jsonb;
  v_season_year integer;
  v_scoring jsonb;
  c_pts numeric; c_reb numeric; c_ast numeric; c_stl numeric; c_blk numeric; c_tov numeric;
  c_tpm numeric; c_fgm numeric; c_fga numeric; c_ftm numeric; c_fta numeric; c_dd numeric; c_td numeric;
BEGIN
  SELECT ls.season_year, l.scoring_settings
  INTO v_season_year, v_scoring
  FROM public.league_seasons ls
  JOIN public.leagues l ON l.id = p_league_id
  WHERE ls.id = p_season_id;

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

  WITH matches AS MATERIALIZED (
    SELECT m.* FROM public.matchups m WHERE m.league_id=p_league_id AND m.league_season_id=p_season_id
      AND NOT m.is_voided AND m.week_number<=p_week AND COALESCE(m.end_week_number,m.week_number)>=p_week
  ), members AS MATERIALIZED (
    SELECT id, home_member_id AS member_id FROM matches UNION ALL SELECT id, away_member_id FROM matches
  ), week_bounds AS MATERIALIZED (
    SELECT week.week_number, week.week_start, week.week_end
    FROM public.season_weeks week
    WHERE week.season_year=v_season_year
      AND week.week_number BETWEEN (SELECT min(week_number) FROM matches) AND (SELECT max(COALESCE(end_week_number, week_number)) FROM matches)
  ), lineup_rows AS MATERIALIZED (
    SELECT m.id, member.member_id, lineup.player_id, lineup.game_date, lineup.week_number
    FROM matches m JOIN members member ON member.id=m.id
    JOIN public.weekly_lineups lineup ON lineup.league_id=p_league_id AND lineup.league_season_id=p_season_id
      AND lineup.member_id=member.member_id AND lineup.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number)
      AND lineup.slot_type NOT IN ('BE','IR')
  ), totals AS MATERIALIZED (
    SELECT member.id, member.member_id, COALESCE(sum(
      CASE WHEN game.id IS NOT NULL THEN round(
        COALESCE(stat.points,0)*c_pts + COALESCE(stat.rebounds,0)*c_reb + COALESCE(stat.assists,0)*c_ast +
        COALESCE(stat.steals,0)*c_stl + COALESCE(stat.blocks,0)*c_blk + COALESCE(stat.turnovers,0)*c_tov +
        COALESCE(stat.three_pointers_made,0)*c_tpm + COALESCE(stat.field_goals_made,0)*c_fgm +
        COALESCE(stat.field_goals_attempted,0)*c_fga + COALESCE(stat.free_throws_made,0)*c_ftm +
        COALESCE(stat.free_throws_attempted,0)*c_fta +
        CASE WHEN stat.double_double THEN c_dd ELSE 0 END +
        CASE WHEN stat.triple_double THEN c_td ELSE 0 END, 2) ELSE 0 END
    ), 0) AS points
    FROM members member
    LEFT JOIN lineup_rows lr ON lr.id=member.id AND lr.member_id=member.member_id
    LEFT JOIN week_bounds wb ON wb.week_number=lr.week_number AND lr.game_date BETWEEN wb.week_start AND wb.week_end
    LEFT JOIN public.player_game_stats stat ON wb.week_number IS NOT NULL AND stat.player_id=lr.player_id AND stat.game_date=lr.game_date AND NOT stat.did_not_play
    LEFT JOIN public.nba_games game ON game.id=stat.game_id
      AND game.nba_game_id IS NOT NULL AND (game.nba_game_id LIKE '002%' OR (btrim(game.nba_game_id) <> '' AND btrim(game.nba_game_id) !~ '^00[0-9]'))
    GROUP BY member.id, member.member_id
  ), active_dates AS MATERIALIZED (
    SELECT DISTINCT game.game_date
    FROM public.nba_games game
    WHERE game.season_year=v_season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM lineup_rows)
      AND (game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
  ), players AS MATERIALIZED (
    SELECT lr.id, lr.member_id, lr.player_id, lr.game_date, true AS starter
    FROM lineup_rows lr
    WHERE lr.game_date=p_date OR lr.game_date IN (SELECT game_date FROM active_dates)
    UNION ALL
    SELECT member.id, member.member_id, roster.player_id, p_date, false
    FROM members member
    JOIN public.roster_players roster ON roster.member_id=member.member_id AND roster.league_id=p_league_id
      AND roster.league_season_id=p_season_id
    WHERE member.id=p_detail_matchup_id AND NOT EXISTS(
      SELECT 1 FROM lineup_rows lr
      WHERE lr.member_id=member.member_id AND lr.game_date=p_date AND lr.player_id=roster.player_id)
  ), day_games AS MATERIALIZED (
    SELECT game.id, game.nba_game_id, game.game_date, game.home_team, game.away_team, game.status, game.game_status_text, game.stats_synced_at
    FROM public.nba_games game
    WHERE game.season_year=v_season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM players)
      AND game.nba_game_id IS NOT NULL AND (game.nba_game_id LIKE '002%' OR (btrim(game.nba_game_id) <> '' AND btrim(game.nba_game_id) !~ '^00[0-9]'))
  ), memberships AS MATERIALIZED (
    SELECT membership.player_id, membership.game_id, membership.nba_team, game.game_date AS live_date
    FROM private.player_game_memberships membership
    JOIN day_games game ON game.id=membership.game_id
    WHERE membership.player_id IN (SELECT DISTINCT player_id FROM players)
  ), lines AS MATERIALIZED (
    SELECT selected.id, jsonb_agg(jsonb_build_object(
      'playerId', player.id, 'memberId', selected.member_id,
      'nbaId', player.nba_id, 'espnId', player.espn_id, 'team', COALESCE(membership.nba_team, player.nba_team),
      'gameId', game.nba_game_id, 'gameDate', selected.game_date,
      'savedPoints', CASE WHEN stat.id IS NOT NULL AND NOT stat.did_not_play THEN round(
        COALESCE(stat.points,0)*c_pts + COALESCE(stat.rebounds,0)*c_reb + COALESCE(stat.assists,0)*c_ast +
        COALESCE(stat.steals,0)*c_stl + COALESCE(stat.blocks,0)*c_blk + COALESCE(stat.turnovers,0)*c_tov +
        COALESCE(stat.three_pointers_made,0)*c_tpm + COALESCE(stat.field_goals_made,0)*c_fgm +
        COALESCE(stat.field_goals_attempted,0)*c_fga + COALESCE(stat.free_throws_made,0)*c_ftm +
        COALESCE(stat.free_throws_attempted,0)*c_fta +
        CASE WHEN stat.double_double THEN c_dd ELSE 0 END +
        CASE WHEN stat.triple_double THEN c_td ELSE 0 END, 2) ELSE 0 END,
      'savedAt', COALESCE(extract(epoch FROM feed.stats_updated_at)*1000, 0),
      'starter', selected.starter,
      'final', game.status='Final' AND game.stats_synced_at IS NOT NULL
    ) ORDER BY selected.member_id, player.id, game.id) AS data
    FROM players selected
    JOIN public.players player ON player.id=selected.player_id
    LEFT JOIN memberships membership ON membership.player_id=player.id AND membership.live_date=selected.game_date
    LEFT JOIN day_games game ON game.game_date=selected.game_date
      AND (game.id=membership.game_id OR (membership.game_id IS NULL AND player.nba_team IN (game.home_team, game.away_team)))
    LEFT JOIN public.player_game_stats stat ON stat.player_id=player.id AND stat.game_id=game.id
    LEFT JOIN private.live_feed_state feed ON feed.game_id=game.id
    WHERE (selected.game_date=p_date OR game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
      AND (game.status IS NULL OR (game.status IN ('Scheduled','InProgress','Final') AND (game.game_status_text IS NULL OR game.game_status_text !~* 'postpon|cancel|suspend|(^|[^a-z])ppd([^a-z]|$)')))
    GROUP BY selected.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.id,'homeMemberId',m.home_member_id,'awayMemberId',m.away_member_id,
    'homePoints',COALESCE(m.home_points,0),'awayPoints',COALESCE(m.away_points,0),'finalized',COALESCE(m.is_finalized,false),
    'ready',COALESCE(m.home_points,0)=home.points AND COALESCE(m.away_points,0)=away.points,
    'players',COALESCE(lines.data,'[]'::jsonb)) ORDER BY m.id),'[]'::jsonb)
  INTO v_result
  FROM matches m JOIN totals home ON home.id=m.id AND home.member_id=m.home_member_id
    JOIN totals away ON away.id=m.id AND away.member_id=m.away_member_id LEFT JOIN lines ON lines.id=m.id;
  RETURN v_result;
END;
$$;
