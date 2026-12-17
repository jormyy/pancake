BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_league_activity_feed(
  p_league_id uuid,
  p_limit int DEFAULT 50,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  member_id uuid,
  target_member_id uuid,
  team_name text,
  target_team_name text,
  player_id uuid,
  player_name text,
  player_position text,
  eligible_positions text[],
  nba_id text,
  transaction_type text,
  occurred_at timestamptz,
  is_system boolean,
  title text,
  body text,
  years_exp int,
  career_regular_season_games int,
  participant_team_names text[],
  player_mentions jsonb,
  trade_picks jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM league_members
   WHERE league_id = p_league_id
     AND user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Access denied.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH current_season AS (
    SELECT season.id
      FROM league_seasons AS season
     WHERE season.league_id = p_league_id
       AND season.is_current = true
     LIMIT 1
  ),
  feed AS (
    SELECT
      tx.id,
      tx.member_id,
      NULL::uuid AS target_member_id,
      member.team_name::text AS team_name,
      NULL::text AS target_team_name,
      tx.player_id,
      player.display_name::text AS player_name,
      player.position::text AS player_position,
      player.eligible_positions::text[] AS eligible_positions,
      player.nba_id::text AS nba_id,
      tx.transaction_type::text AS transaction_type,
      tx.occurred_at,
      false AS is_system,
      NULL::text AS title,
      CASE WHEN tx.acquired_to_taxi AND tx.transaction_type IN ('fa_add','waiver_add') THEN 'Player added to taxi.' ELSE NULL END::text AS body,
      player.years_exp,
      player.career_regular_season_games,
      ARRAY[]::text[] AS participant_team_names,
      CASE WHEN player.id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('id',player.id,'name',player.display_name)) END AS player_mentions,
      '[]'::jsonb AS trade_picks
    FROM roster_transactions AS tx
    JOIN current_season ON current_season.id = tx.league_season_id
    LEFT JOIN league_members AS member ON member.id = tx.member_id
    LEFT JOIN players AS player ON player.id = tx.player_id
    WHERE tx.league_id = p_league_id
      AND tx.transaction_type IN ('fa_add', 'fa_drop', 'waiver_add', 'waiver_drop', 'trade_in', 'trade_out', 'draft_won', 'carry_over')
      AND NOT (tx.transaction_type IN ('trade_in', 'trade_out') AND EXISTS (
        SELECT 1 FROM public.trades AS completed_trade
        WHERE completed_trade.id = tx.related_trade_id
          AND completed_trade.league_id = tx.league_id
          AND completed_trade.status = 'completed'
          AND completed_trade.completed_at IS NOT NULL
      ))

    UNION ALL

    SELECT
      activity.id,
      activity.actor_member_id AS member_id,
      activity.target_member_id,
      COALESCE(actor.team_name, 'League')::text AS team_name,
      target.team_name::text AS target_team_name,
      activity.related_player_id AS player_id,
      COALESCE(player.display_name, activity.title)::text AS player_name,
      player.position::text AS player_position,
      player.eligible_positions::text[] AS eligible_positions,
      player.nba_id::text AS nba_id,
      activity.event_type::text AS transaction_type,
      activity.created_at AS occurred_at,
      true AS is_system,
      activity.title,
      activity.body,
      player.years_exp,
      player.career_regular_season_games,
      CASE WHEN activity.event_type = 'trade_completed' THEN
        COALESCE((SELECT array_agg(participant_member.team_name::text ORDER BY participant.sort_order, participant.member_id)
          FROM trade_participants AS participant
          JOIN league_members AS participant_member ON participant_member.id = participant.member_id
            AND participant_member.league_id = activity.league_id
          WHERE participant.trade_id = activity.related_trade_id),
          array_remove(ARRAY[actor.team_name::text, target.team_name::text], NULL))
      ELSE ARRAY[]::text[] END AS participant_team_names,
      COALESCE(activity.metadata->'player_mentions','[]'::jsonb) AS player_mentions,
      CASE WHEN activity.event_type = 'trade_completed' THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year, 'round', pick.round,
          'originalTeamName', COALESCE(original.team_name, 'Unknown team'),
          'fromMemberId', item.from_member_id, 'toMemberId', item.to_member_id,
          'fromTeamName', COALESCE(sender.team_name, 'Unknown team'),
          'toTeamName', COALESCE(recipient.team_name, 'Unknown team'),
          'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) ORDER BY item.id)
        FROM public.trade_items item
        JOIN public.draft_picks pick ON pick.id = item.pick_id AND pick.league_id = activity.league_id
        -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
        LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        LEFT JOIN public.league_members original ON original.id = pick.original_owner_id AND original.league_id = activity.league_id
        LEFT JOIN public.league_members sender ON sender.id = item.from_member_id AND sender.league_id = activity.league_id
        LEFT JOIN public.league_members recipient ON recipient.id = item.to_member_id AND recipient.league_id = activity.league_id
        WHERE item.trade_id = activity.related_trade_id AND item.league_id = activity.league_id
      ), '[]'::jsonb) ELSE '[]'::jsonb END AS trade_picks
    FROM league_activity AS activity
    JOIN current_season
      ON activity.league_season_id = current_season.id
      OR activity.league_season_id IS NULL
    LEFT JOIN league_members AS actor ON actor.id = activity.actor_member_id
    LEFT JOIN league_members AS target ON target.id = activity.target_member_id
    LEFT JOIN players AS player ON player.id = activity.related_player_id
    WHERE activity.league_id = p_league_id
      AND activity.visibility = 'league'
      AND activity.event_type NOT IN ('trade_block_updated', 'free_agent_added', 'trade_accepted')
  )
  SELECT
    feed.id,
    feed.member_id,
    feed.target_member_id,
    feed.team_name,
    feed.target_team_name,
    feed.player_id,
    feed.player_name,
    feed.player_position,
    feed.eligible_positions,
    feed.nba_id,
    feed.transaction_type,
    feed.occurred_at,
    feed.is_system,
    feed.title,
    feed.body,
    feed.years_exp,
    feed.career_regular_season_games,
    feed.participant_team_names,
    feed.player_mentions,
    feed.trade_picks
  FROM feed
  ORDER BY feed.occurred_at DESC, feed.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_league_history(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; seasons jsonb; trades jsonb; trade_counts jsonb; trade_seasons jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  WITH completed AS (
    SELECT season.*, final.winner_member_id AS champion_id,
      CASE WHEN final.winner_member_id = final.home_member_id THEN final.away_member_id ELSE final.home_member_id END AS runner_up_id
    FROM public.league_seasons season
    CROSS JOIN LATERAL (
      SELECT matchup.* FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type = 'playoff_final'
        AND matchup.is_finalized AND NOT matchup.is_voided AND matchup.winner_member_id IS NOT NULL
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) final
    WHERE season.league_id = p_league_id
  ), records AS (
    SELECT season.id AS season_id, participant.member_id, COALESCE(member.team_name, 'Team') AS team_name,
      COALESCE(saved.wins, 0) AS wins, COALESCE(saved.losses, 0) AS losses, COALESCE(saved.ties, 0) AS ties,
      COALESCE(saved.points_for, 0) AS points_for, COALESCE(saved.points_against, 0) AS points_against,
      COALESCE(saved.max_possible_points, 0) AS max_points,
      array_position(COALESCE(season.playoff_bracket_seed_ids, season.playoff_seed_member_ids), participant.member_id) AS seed,
      season.champion_id, season.runner_up_id, cardinality(season.playoff_round_weeks) AS round_count, playoff.matchup_type AS playoff_type, playoff.playoff_round
    FROM completed season
    CROSS JOIN LATERAL (
      SELECT standing.member_id FROM public.standings standing WHERE standing.league_season_id = season.id
      UNION SELECT matchup.home_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
      UNION SELECT matchup.away_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
    ) participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    LEFT JOIN LATERAL (
      SELECT standing.* FROM public.standings standing
      WHERE standing.league_season_id = season.id AND standing.member_id = participant.member_id
      ORDER BY standing.week_number DESC LIMIT 1
    ) saved ON true
    LEFT JOIN LATERAL (
      SELECT matchup.matchup_type, COALESCE(matchup.playoff_round,
        CASE matchup.matchup_type WHEN 'playoff_final' THEN 3 WHEN 'playoff_semifinal' THEN 2 ELSE 1 END) AS playoff_round
      FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type <> 'regular_season'
        AND matchup.is_finalized AND NOT matchup.is_voided AND participant.member_id IN (matchup.home_member_id, matchup.away_member_id)
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) playoff ON true
  ), regular_ranked AS (
    SELECT records.*, row_number() OVER (PARTITION BY season_id ORDER BY
      (wins + 0.5 * ties) / GREATEST(wins + losses + ties, 1) DESC,
      points_for / GREATEST(wins + losses + ties, 1) DESC, max_points DESC, points_against,
      seed NULLS LAST, team_name COLLATE "en-US-x-icu", member_id) AS regular_rank
    FROM records
  ), ranked AS (
    SELECT regular_ranked.*, row_number() OVER (PARTITION BY season_id ORDER BY
      CASE member_id WHEN champion_id THEN 0 WHEN runner_up_id THEN 1 ELSE 2 END,
      playoff_round DESC NULLS LAST, regular_rank) AS final_rank
    FROM regular_ranked
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year,
    'champion', jsonb_build_object('memberId', season.champion_id, 'teamName', COALESCE(champion.team_name, 'Team')),
    'standings', (SELECT jsonb_agg(jsonb_build_object(
      'memberId', team.member_id, 'teamName', team.team_name, 'finalRank', team.final_rank,
      'regularSeasonRank', team.regular_rank, 'wins', team.wins, 'losses', team.losses, 'ties', team.ties,
      'pointsFor', team.points_for, 'pointsAgainst', team.points_against,
      'playoffResult', CASE team.member_id WHEN season.champion_id THEN 'Champion' WHEN season.runner_up_id THEN 'Runner-up'
        ELSE CASE team.playoff_type WHEN 'playoff_semifinal' THEN 'Semifinal' WHEN 'playoff_quarterfinal' THEN
          CASE WHEN team.round_count IS NULL OR team.playoff_round = team.round_count - 2 THEN 'Quarterfinal' ELSE 'Round ' || team.playoff_round END
          ELSE CASE WHEN team.playoff_round IS NULL THEN 'Did not qualify' ELSE 'Round ' || team.playoff_round END END END
    ) ORDER BY team.final_rank) FROM ranked team WHERE team.season_id = season.id),
    'stats', jsonb_build_object('teams', (SELECT count(*) FROM ranked team WHERE team.season_id = season.id),
      'games', (SELECT count(*) FROM public.matchups matchup WHERE matchup.league_season_id = season.id
        AND matchup.matchup_type = 'regular_season' AND matchup.is_finalized AND NOT matchup.is_voided),
      'pointsFor', (SELECT COALESCE(sum(team.points_for), 0) FROM ranked team WHERE team.season_id = season.id))
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  INTO seasons FROM completed season LEFT JOIN public.league_members champion ON champion.id = season.champion_id;

  WITH completed AS (
    SELECT trade.id, trade.completed_at, trade.league_season_id
    FROM public.trades trade
    WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
  ), participant_ids AS (
    SELECT participant.trade_id, participant.member_id, COALESCE(participant.sort_order, 100) AS sort_order
    FROM completed trade
    JOIN public.trade_participants participant ON participant.trade_id = trade.id AND participant.league_id = p_league_id
  ), participants AS (
    SELECT participant.trade_id, participant.member_id, min(participant.sort_order) AS sort_order
    FROM participant_ids participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    GROUP BY participant.trade_id, participant.member_id
  ), assets AS (
    SELECT item.trade_id, item.to_member_id, 'player'::text AS kind, COALESCE(min(player.display_name), 'Player') AS label,
      '{}'::jsonb AS pick
    FROM public.trade_items item
    JOIN public.players player ON player.id = item.player_id
    WHERE item.league_id = p_league_id AND item.player_id IS NOT NULL
    GROUP BY item.trade_id, item.to_member_id, item.player_id
    UNION ALL
    SELECT item.trade_id, item.to_member_id, 'pick',
      min(pick.season_year || ' Round ' || pick.round || ' (orig. ' || COALESCE(owner.team_name, 'Team') || ')'),
      jsonb_build_object('seasonYear', min(pick.season_year), 'round', min(pick.round),
        'originalTeamName', min(COALESCE(owner.team_name, 'Team')), 'projectedSlot', min(pick.projected_slot),
        'draftSlot', min(slot.pick_in_round))
    FROM public.trade_items item
    JOIN public.draft_picks pick ON pick.id = item.pick_id AND pick.league_id = p_league_id
    LEFT JOIN public.league_members owner ON owner.id = pick.original_owner_id AND owner.league_id = p_league_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    WHERE item.league_id = p_league_id AND item.pick_id IS NOT NULL
    GROUP BY item.trade_id, item.to_member_id, item.pick_id
    UNION ALL
    SELECT item.trade_id, item.to_member_id, 'faab', '$' || item.faab_amount || ' FAAB', '{}'::jsonb
    FROM public.trade_items item
    WHERE item.league_id = p_league_id AND item.faab_amount > 0
    GROUP BY item.trade_id, item.to_member_id, item.faab_amount
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', trade.id, 'seasonId', trade.league_season_id, 'completedAt', trade.completed_at,
    'participants', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'memberId', roster.member_id, 'teamName', COALESCE(member.team_name, 'Team'),
      'received', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', asset.kind, 'label', asset.label) || asset.pick ORDER BY asset.label)
        FROM assets asset WHERE asset.trade_id = trade.id AND asset.to_member_id = roster.member_id), '[]'::jsonb))
      ORDER BY roster.sort_order, COALESCE(member.team_name, 'Team') COLLATE "en-US-x-icu", roster.member_id)
      FROM participants roster
      JOIN public.league_members member ON member.id = roster.member_id
      WHERE roster.trade_id = trade.id), '[]'::jsonb)
  ) ORDER BY trade.completed_at DESC, trade.id DESC), '[]'::jsonb)
  INTO trades FROM completed trade;

  WITH completed AS (
    SELECT trade.id, trade.league_season_id
    FROM public.trades trade
    WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
  ), counted AS (
    SELECT trade.league_season_id AS season_id, count(*) AS trade_count
    FROM completed trade
    GROUP BY trade.league_season_id
  ), unattributed AS (
    SELECT trade.league_season_id AS season_id, count(*) AS trade_count
    FROM completed trade
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.trade_participants participant
      JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
      WHERE participant.trade_id = trade.id AND participant.league_id = p_league_id
    )
    GROUP BY trade.league_season_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year, 'isCurrent', season.is_current,
    'count', COALESCE(counted.trade_count, 0),
    'withoutManagers', COALESCE(unattributed.trade_count, 0)
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  INTO trade_seasons
  FROM public.league_seasons season
  LEFT JOIN counted ON counted.season_id = season.id
  LEFT JOIN unattributed ON unattributed.season_id = season.id
  WHERE season.league_id = p_league_id;

  WITH completed AS (
    SELECT trade.id, trade.league_season_id
    FROM public.trades trade
    WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
  ), participant_ids AS (
    SELECT DISTINCT participant.trade_id, participant.member_id
    FROM completed trade
    JOIN public.trade_participants participant ON participant.trade_id = trade.id AND participant.league_id = p_league_id
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
  ), counted AS (
    SELECT participant.member_id, count(*) AS trade_count
    FROM participant_ids participant
    GROUP BY participant.member_id
  ), season_counts AS (
    SELECT participant.member_id, trade.league_season_id AS season_id, count(*) AS trade_count
    FROM participant_ids participant
    JOIN completed trade ON trade.id = participant.trade_id
    GROUP BY participant.member_id, trade.league_season_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'memberId', member.id, 'teamName', COALESCE(member.team_name, 'Team'),
    'count', COALESCE(counted.trade_count, 0),
    'seasonCounts', (SELECT COALESCE(jsonb_object_agg(season.id::text, COALESCE(per_season.trade_count, 0) ORDER BY season.season_year DESC, season.id), '{}'::jsonb)
      FROM public.league_seasons season
      LEFT JOIN season_counts per_season ON per_season.season_id = season.id AND per_season.member_id = member.id
      WHERE season.league_id = p_league_id)
  ) ORDER BY COALESCE(counted.trade_count, 0) DESC, COALESCE(member.team_name, 'Team') COLLATE "en-US-x-icu", member.id), '[]'::jsonb)
  INTO trade_counts
  FROM public.league_members member
  LEFT JOIN counted ON counted.member_id = member.id
  WHERE member.league_id = p_league_id;

  RETURN jsonb_build_object('context', context, 'seasons', seasons, 'tradeSeasons', trade_seasons, 'trades', trades, 'tradeCounts', trade_counts);
END;
$$;

COMMIT;
