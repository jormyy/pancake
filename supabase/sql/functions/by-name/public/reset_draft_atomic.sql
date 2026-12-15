-- Canonical SQL source for public.reset_draft_atomic.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.reset_draft_atomic(
  p_draft_id uuid,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft drafts%ROWTYPE;
  v_player_ids uuid[];
  v_current_season_id uuid;
  v_returned uuid[] := '{}';
BEGIN
  -- Serialize with picks before taking draft, league or season row locks.
  PERFORM pg_advisory_xact_lock(hashtext(p_draft_id::text), 0);

  SELECT * INTO v_draft FROM drafts WHERE id = p_draft_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft not found.';
  END IF;

  -- Match season advancement's lock order before inspecting mutable context.
  PERFORM 1 FROM leagues WHERE id = v_draft.league_id FOR UPDATE;
  SELECT id INTO v_current_season_id
    FROM league_seasons
   WHERE league_id = v_draft.league_id AND is_current = true
   FOR UPDATE;
  SELECT * INTO v_draft FROM drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft not found.';
  END IF;
  IF NOT v_draft.is_mock AND v_draft.league_season_id IS DISTINCT FROM v_current_season_id THEN
    RAISE EXCEPTION 'Only current season drafts can be reset.';
  END IF;

  IF NOT v_draft.is_mock AND EXISTS (
    SELECT 1 FROM trades
     WHERE league_id = v_draft.league_id AND status = 'accepted'::trade_status
  ) THEN
    RAISE EXCEPTION 'Resolve accepted trades before resetting the draft.';
  END IF;

  IF v_draft.status NOT IN ('pending', 'in_progress', 'paused', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'Draft cannot be reset from status %.', v_draft.status;
  END IF;

  IF NOT v_draft.is_mock AND EXISTS (
    SELECT 1 FROM (
      SELECT player_id, member_id FROM snake_draft_picks WHERE draft_id=p_draft_id AND player_id IS NOT NULL
      UNION ALL
      SELECT player_id, winning_member_id FROM nominations WHERE draft_id=p_draft_id AND status='sold'
    ) drafted
    WHERE EXISTS (SELECT 1 FROM roster_players roster
      WHERE roster.league_season_id=v_draft.league_season_id AND roster.player_id=drafted.player_id
        AND (roster.member_id<>drafted.member_id OR roster.acquired_via<>'draft'))
  ) THEN
    RAISE EXCEPTION 'A player from this draft was traded, so this draft can no longer be reset.';
  END IF;

  IF v_draft.draft_type = 'auction' THEN
    v_player_ids := ARRAY(
      SELECT player_id
        FROM nominations
       WHERE draft_id = p_draft_id
         AND status = 'sold'
         AND player_id IS NOT NULL
    );

    IF NOT v_draft.is_mock THEN
      -- Undoing the draft is not the team moving players out of taxi, so no taxi exit is recorded.
      INSERT INTO private.taxi_acquisition_context(transaction_id,league_id,league_season_id,member_id,player_id,source,related_id)
      SELECT pg_current_xact_id(), league_id, league_season_id, member_id, player_id, 'draft_reset', p_draft_id
        FROM roster_players
       WHERE league_season_id = v_draft.league_season_id
         AND acquired_via = 'draft'
         AND player_id = ANY(v_player_ids)
         AND is_on_taxi
      ON CONFLICT (transaction_id,league_id,league_season_id,member_id,player_id)
        DO UPDATE SET source = EXCLUDED.source, related_id = EXCLUDED.related_id;

      DELETE FROM roster_players
       WHERE league_season_id = v_draft.league_season_id
         AND acquired_via = 'draft'
         AND player_id = ANY(v_player_ids);

      DELETE FROM private.taxi_acquisition_context
       WHERE transaction_id = pg_current_xact_id() AND source = 'draft_reset' AND related_id = p_draft_id;

      DELETE FROM roster_transactions
       WHERE league_season_id = v_draft.league_season_id
         AND related_nomination_id IN (
           SELECT id FROM nominations WHERE draft_id = p_draft_id
         );
    END IF;

    DELETE FROM bids
     WHERE nomination_id IN (SELECT id FROM nominations WHERE draft_id = p_draft_id);
    DELETE FROM nominations WHERE draft_id = p_draft_id;

    UPDATE draft_budgets
       SET remaining = initial_budget
     WHERE draft_id = p_draft_id;

  ELSE
    v_player_ids := ARRAY(
      SELECT player_id
        FROM snake_draft_picks
       WHERE draft_id = p_draft_id
         AND player_id IS NOT NULL
    );

    IF NOT v_draft.is_mock THEN
      -- Undoing the draft is not the team moving players out of taxi, so no taxi exit is recorded.
      INSERT INTO private.taxi_acquisition_context(transaction_id,league_id,league_season_id,member_id,player_id,source,related_id)
      SELECT pg_current_xact_id(), league_id, league_season_id, member_id, player_id, 'draft_reset', p_draft_id
        FROM roster_players
       WHERE league_season_id = v_draft.league_season_id
         AND acquired_via = 'draft'
         AND player_id = ANY(v_player_ids)
         AND is_on_taxi
      ON CONFLICT (transaction_id,league_id,league_season_id,member_id,player_id)
        DO UPDATE SET source = EXCLUDED.source, related_id = EXCLUDED.related_id;

      DELETE FROM roster_players
       WHERE league_season_id = v_draft.league_season_id
         AND acquired_via = 'draft'
         AND player_id = ANY(v_player_ids);

      -- Players a pick released go back to their team as they stood, unless a roster holds them now or a
      -- later drop put them on waivers again. Released rookies from this draft return to the pool instead.
      v_returned := ARRAY(
        SELECT dropped.roster_player_id
          FROM private.rookie_selection_drops dropped
          JOIN players player ON player.id = dropped.player_id
         WHERE dropped.draft_id = p_draft_id
           AND NOT dropped.player_id = ANY(v_player_ids)
           AND NOT EXISTS (
             SELECT 1 FROM roster_players roster
              WHERE roster.league_id = dropped.league_id AND roster.league_season_id = dropped.league_season_id
                AND roster.player_id = dropped.player_id)
           AND NOT EXISTS (
             SELECT 1 FROM waiver_wire_log later
              WHERE later.league_id = dropped.league_id AND later.league_season_id = dropped.league_season_id
                AND later.player_id = dropped.player_id AND later.id IS DISTINCT FROM dropped.waiver_log_id
                AND later.placed_on_waivers_at >= dropped.dropped_at));

      DELETE FROM waiver_wire_log waiver
       USING private.rookie_selection_drops dropped
       WHERE dropped.draft_id = p_draft_id AND waiver.id = dropped.waiver_log_id
         AND (dropped.player_id = ANY(v_player_ids) OR dropped.roster_player_id = ANY(v_returned));
      DELETE FROM roster_transactions history
       USING private.rookie_selection_drops dropped
       WHERE dropped.draft_id = p_draft_id AND history.id = dropped.drop_transaction_id
         AND (dropped.player_id = ANY(v_player_ids) OR dropped.roster_player_id = ANY(v_returned));
      DELETE FROM league_member_taxi_exits taxi_exit
       USING private.rookie_selection_drops dropped
       WHERE dropped.draft_id = p_draft_id AND dropped.roster_player_id = ANY(v_returned) AND dropped.taxi_exit_recorded
         AND taxi_exit.league_id = dropped.league_id AND taxi_exit.member_id = dropped.member_id
         AND taxi_exit.player_id = dropped.player_id;

      -- enforce_taxi_lifecycle lets a returned taxi player back in with the recorded taxi start.
      INSERT INTO private.taxi_acquisition_context(transaction_id,league_id,league_season_id,member_id,player_id,source,related_id)
      SELECT pg_current_xact_id(), league_id, league_season_id, member_id, player_id, 'draft_reset', p_draft_id
        FROM private.rookie_selection_drops
       WHERE draft_id = p_draft_id AND roster_player_id = ANY(v_returned) AND is_on_taxi
      ON CONFLICT (transaction_id,league_id,league_season_id,member_id,player_id)
        DO UPDATE SET source = EXCLUDED.source, related_id = EXCLUDED.related_id;

      INSERT INTO roster_players(id, league_id, league_season_id, member_id, player_id, is_on_ir, is_on_taxi,
        taxi_start_season_year, acquired_at, acquired_via, acquisition_cost)
      SELECT roster_player_id, league_id, league_season_id, member_id, player_id, is_on_ir, is_on_taxi,
             taxi_start_season_year, acquired_at, acquired_via, acquisition_cost
        FROM private.rookie_selection_drops
       WHERE draft_id = p_draft_id AND roster_player_id = ANY(v_returned);

      DELETE FROM private.rookie_selection_drops WHERE draft_id = p_draft_id;

      DELETE FROM private.taxi_acquisition_context
       WHERE transaction_id = pg_current_xact_id() AND source = 'draft_reset' AND related_id = p_draft_id;

      DELETE FROM roster_transactions
       WHERE league_season_id = v_draft.league_season_id
         AND transaction_type = 'draft_won'
         AND player_id = ANY(v_player_ids);

      UPDATE draft_picks
         SET is_used = false,
             used_at = NULL,
             rookie_draft_id = NULL
       WHERE rookie_draft_id = p_draft_id;
    END IF;

    UPDATE snake_draft_picks
       SET player_id = NULL,
           picked_at = NULL,
           skipped_at = NULL,
           skip_reason = NULL,
           timer_expires_at = NULL
     WHERE draft_id = p_draft_id;

    PERFORM private.arm_next_snake_pick_timer(
      p_draft_id,
      clock_timestamp() + make_interval(secs => v_draft.pick_timer_seconds)
    );
  END IF;

  UPDATE drafts
     SET status = 'in_progress',
         current_nomination_order = 1,
         completed_at = NULL,
         paused_at = NULL,
         timer_paused_remaining_seconds = NULL,
         pause_reason = NULL
   WHERE id = p_draft_id;

  IF NOT v_draft.is_mock THEN
    UPDATE leagues
       SET status = 'drafting'
     WHERE id = v_draft.league_id;
  END IF;

  INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
  VALUES (
    p_draft_id,
    v_draft.league_id,
    p_actor_user_id,
    'reset',
    jsonb_build_object(
      'previousStatus', v_draft.status,
      'draftType', v_draft.draft_type,
      'isMock', v_draft.is_mock,
      'playersRemoved', COALESCE(array_length(v_player_ids, 1), 0)
    )
  );
END;
$$;
