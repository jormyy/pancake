-- Canonical SQL source for public.get_league_activity_feed.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
