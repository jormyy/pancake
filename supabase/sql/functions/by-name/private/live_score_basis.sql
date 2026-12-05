CREATE OR REPLACE FUNCTION private.live_score_basis(p_league_id uuid, p_season_id uuid, p_week integer, p_date date, p_detail_matchup_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH season_ctx AS MATERIALIZED (
    SELECT season_year FROM public.league_seasons WHERE id = p_season_id
  ), matches AS MATERIALIZED (
    SELECT m.* FROM public.matchups m WHERE m.league_id=p_league_id AND m.league_season_id=p_season_id
      AND NOT m.is_voided AND m.week_number<=p_week AND COALESCE(m.end_week_number,m.week_number)>=p_week
  ), members AS MATERIALIZED (
    SELECT id, home_member_id AS member_id FROM matches UNION ALL SELECT id, away_member_id FROM matches
  ), week_bounds AS MATERIALIZED (
    SELECT week.week_number, week.week_start, week.week_end, season.season_year
    FROM season_ctx season
    JOIN public.season_weeks week ON week.season_year=season.season_year
    WHERE week.week_number BETWEEN (SELECT min(week_number) FROM matches) AND (SELECT max(COALESCE(end_week_number, week_number)) FROM matches)
  ), lineup_rows AS MATERIALIZED (
    SELECT m.id, member.member_id, lineup.player_id, lineup.game_date, lineup.week_number
    FROM matches m JOIN members member ON member.id=m.id
    JOIN public.weekly_lineups lineup ON lineup.league_id=p_league_id AND lineup.league_season_id=p_season_id
      AND lineup.member_id=member.member_id AND lineup.week_number BETWEEN m.week_number AND COALESCE(m.end_week_number,m.week_number)
      AND lineup.slot_type NOT IN ('BE','IR')
  ), totals_stats AS MATERIALIZED (
    SELECT lr.id, lr.member_id, stat.id AS stat_id
    FROM lineup_rows lr
    JOIN week_bounds wb ON wb.week_number=lr.week_number AND lr.game_date BETWEEN wb.week_start AND wb.week_end
    JOIN public.player_game_stats stat ON stat.player_id=lr.player_id AND stat.game_date=lr.game_date
      AND NOT stat.did_not_play
  ), active_dates AS MATERIALIZED (
    SELECT DISTINCT game.game_date
    FROM public.nba_games game CROSS JOIN season_ctx season
    WHERE game.season_year=season.season_year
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
    FROM public.nba_games game CROSS JOIN season_ctx season
    WHERE game.season_year=season.season_year
      AND game.game_date IN (SELECT DISTINCT game_date FROM players)
      AND public.is_regular_season_game_id(game.nba_game_id)
  ), memberships AS MATERIALIZED (
    SELECT membership.player_id, membership.game_id, membership.nba_team, game.game_date AS live_date
    FROM private.player_game_memberships membership
    JOIN day_games game ON game.id=membership.game_id
    WHERE membership.player_id IN (SELECT DISTINCT player_id FROM players)
  ), line_rows AS MATERIALIZED (
    SELECT selected.id, selected.member_id, selected.game_date, selected.starter,
      player.id AS player_id, player.nba_id, player.espn_id,
      COALESCE(membership.nba_team, player.nba_team) AS team,
      game.id AS game_id, game.nba_game_id, game.status, game.stats_synced_at,
      stat.id AS stat_id, feed.stats_updated_at
    FROM players selected
    JOIN public.players player ON player.id=selected.player_id
    LEFT JOIN memberships membership ON membership.player_id=player.id AND membership.live_date=selected.game_date
    LEFT JOIN day_games game ON game.game_date=selected.game_date
      AND (game.id=membership.game_id OR (membership.game_id IS NULL AND player.nba_team IN (game.home_team, game.away_team)))
    LEFT JOIN public.player_game_stats stat ON stat.player_id=player.id AND stat.game_id=game.id
    LEFT JOIN private.live_feed_state feed ON feed.game_id=game.id
    WHERE (selected.game_date=p_date OR game.status='InProgress' OR (game.status='Final' AND game.stats_synced_at IS NULL))
      AND (game.status IS NULL OR private.lineup_game_available(game.status, game.game_status_text))
  ), all_points AS MATERIALIZED (
    SELECT fp.stat_id, fp.points
    FROM private.fantasy_points_rows(
      p_league_id,
      ARRAY(
        SELECT DISTINCT stat_id FROM (
          SELECT stat_id FROM totals_stats
          UNION ALL
          SELECT stat_id FROM line_rows WHERE stat_id IS NOT NULL
        ) u
      )
    ) fp
  ), totals AS MATERIALIZED (
    SELECT member.id, member.member_id, COALESCE(sum(ap.points), 0) AS points
    FROM members member
    LEFT JOIN totals_stats ts ON ts.id=member.id AND ts.member_id=member.member_id
    LEFT JOIN all_points ap ON ap.stat_id=ts.stat_id
    GROUP BY member.id, member.member_id
  ), lines AS MATERIALIZED (
    SELECT lr.id, jsonb_agg(jsonb_build_object(
      'playerId', lr.player_id, 'memberId', lr.member_id,
      'nbaId', lr.nba_id, 'espnId', lr.espn_id, 'team', lr.team,
      'gameId', lr.nba_game_id, 'gameDate', lr.game_date,
      'savedPoints', COALESCE(ap.points, 0),
      'savedAt', COALESCE(extract(epoch FROM lr.stats_updated_at)*1000, 0),
      'starter', lr.starter,
      'final', lr.status='Final' AND lr.stats_synced_at IS NOT NULL
    ) ORDER BY lr.member_id, lr.player_id, lr.game_id) AS data
    FROM line_rows lr
    LEFT JOIN all_points ap ON ap.stat_id=lr.stat_id
    GROUP BY lr.id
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
