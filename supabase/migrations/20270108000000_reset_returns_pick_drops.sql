BEGIN;
SET LOCAL lock_timeout = '5s';

-- One row per roster row a rookie pick released, so a reset of that draft can give it back.
CREATE TABLE private.rookie_selection_drops (
  draft_id uuid NOT NULL REFERENCES public.drafts(id) ON DELETE CASCADE,
  roster_player_id uuid NOT NULL,
  league_id uuid NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  league_season_id uuid NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.league_members(id) ON DELETE CASCADE,
  -- No foreign key: a player merge may remove this id, and the reset then leaves that player in place.
  player_id uuid NOT NULL,
  acquired_at timestamptz NOT NULL,
  acquired_via text NOT NULL,
  acquisition_cost int,
  is_on_ir boolean NOT NULL,
  is_on_taxi boolean NOT NULL,
  taxi_start_season_year int,
  taxi_exit_recorded boolean NOT NULL,
  waiver_log_id uuid,
  drop_transaction_id uuid,
  dropped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, roster_player_id)
);
ALTER TABLE private.rookie_selection_drops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.rookie_selection_drops FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.retention_rules(relation_name,retention_rule) VALUES
('private.rookie_selection_drops','A few rows per rookie pick that dropped players; a reset of the draft or its deletion removes them')
ON CONFLICT(relation_name) DO UPDATE SET retention_rule=EXCLUDED.retention_rule;

CREATE OR REPLACE FUNCTION private.prevent_uncleared_waiver_free_agent_add()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- A draft reset puts back, under its old id, a free-agent pickup that one of the draft's picks released.
  IF NEW.acquired_via = 'free_agent' AND NOT EXISTS (
    SELECT 1 FROM private.rookie_selection_drops dropped
     WHERE dropped.roster_player_id = NEW.id AND dropped.league_id = NEW.league_id
       AND dropped.league_season_id = NEW.league_season_id AND dropped.member_id = NEW.member_id
       AND dropped.player_id = NEW.player_id AND dropped.acquired_via = 'free_agent'
  ) THEN
    PERFORM private.assert_free_agent_waiver_cleared(NEW.league_id, NEW.league_season_id, NEW.player_id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.enforce_taxi_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,private AS $$
DECLARE
  v_entry boolean := false;
  v_continuity boolean := false;
  v_context private.taxi_acquisition_context%ROWTYPE;
  v_year int;
  v_prior_year int;
  v_cap int;
BEGIN
  IF TG_OP <> 'DELETE' THEN
    IF TG_OP = 'INSERT' THEN
      v_entry := NEW.is_on_taxi;
    ELSE
      v_entry := NEW.is_on_taxi AND (NOT OLD.is_on_taxi OR
        (OLD.league_id,OLD.league_season_id,OLD.member_id,OLD.player_id)
          IS DISTINCT FROM (NEW.league_id,NEW.league_season_id,NEW.member_id,NEW.player_id));
    END IF;
    IF TG_OP='UPDATE' AND NOT v_entry THEN NEW.taxi_start_season_year := OLD.taxi_start_season_year; END IF;
    IF v_entry THEN
      SELECT * INTO v_context FROM private.taxi_acquisition_context
       WHERE transaction_id=pg_current_xact_id() AND league_id=NEW.league_id
         AND league_season_id=NEW.league_season_id AND member_id=NEW.member_id AND player_id=NEW.player_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Players can enter taxi only through a draft or trade acquisition, a free-agent add, or a waiver claim.' USING ERRCODE='P0001';
      END IF;
      SELECT season_year INTO v_year FROM league_seasons WHERE id=NEW.league_season_id;
      SELECT taxi_max_seasons INTO v_cap FROM leagues WHERE id=NEW.league_id;
      IF TG_OP='UPDATE' AND (OLD.is_on_taxi OR v_context.source='trade') THEN
        NEW.taxi_start_season_year := private.taxi_start_year(NEW.league_id,NEW.player_id,COALESCE(OLD.taxi_start_season_year,v_year));
      ELSIF v_context.source='carry_over' THEN
        SELECT COALESCE(taxi_start_season_year,season.season_year) INTO v_prior_year
          FROM roster_players roster JOIN league_seasons season ON season.id=roster.league_season_id
          WHERE roster.league_season_id=v_context.related_id AND roster.member_id=NEW.member_id AND roster.player_id=NEW.player_id;
        v_prior_year := private.taxi_start_year(NEW.league_id,NEW.player_id,v_prior_year);
        NEW.taxi_start_season_year := v_prior_year;
        IF v_cap IS NOT NULL AND v_year-v_prior_year >= v_cap THEN
          NEW.is_on_taxi := false;
          INSERT INTO league_member_taxi_exits(league_id,member_id,player_id,exited_at) VALUES(NEW.league_id,NEW.member_id,NEW.player_id,now()) ON CONFLICT DO NOTHING;
        END IF;
      ELSE
        NEW.taxi_start_season_year := private.taxi_start_year(NEW.league_id,NEW.player_id,v_year);
      END IF;
      IF v_context.source='carry_over' AND TG_OP='INSERT' THEN
        v_continuity := EXISTS (SELECT 1 FROM roster_players
          WHERE league_id=NEW.league_id AND league_season_id=v_context.related_id
            AND member_id=NEW.member_id AND player_id=NEW.player_id AND is_on_taxi);
      ELSIF v_context.source='merge' AND TG_OP='UPDATE' THEN
        v_continuity := OLD.is_on_taxi AND OLD.player_id=v_context.related_id
          AND (OLD.league_id,OLD.league_season_id,OLD.member_id)=(NEW.league_id,NEW.league_season_id,NEW.member_id);
      ELSIF v_context.source='draft_reset' AND TG_OP='INSERT' THEN
        -- A draft reset returns a taxi player that one of its picks released, with the recorded taxi start.
        SELECT dropped.taxi_start_season_year INTO NEW.taxi_start_season_year
          FROM private.rookie_selection_drops dropped
         WHERE dropped.draft_id=v_context.related_id AND dropped.roster_player_id=NEW.id
           AND dropped.league_id=NEW.league_id AND dropped.league_season_id=NEW.league_season_id
           AND dropped.member_id=NEW.member_id AND dropped.player_id=NEW.player_id AND dropped.is_on_taxi;
        v_continuity := FOUND;
      ELSIF v_context.source IN ('draft','trade','free_agent','waiver') THEN
        IF NOT EXISTS (SELECT 1 FROM league_seasons WHERE id=NEW.league_season_id AND league_id=NEW.league_id AND is_current) THEN
          RAISE EXCEPTION 'Taxi acquisitions require the current season.' USING ERRCODE='P0001';
        END IF;
        PERFORM private.assert_taxi_acquisition_allowed(NEW.league_id,NEW.league_season_id,NEW.member_id,NEW.player_id);
      ELSE
        RAISE EXCEPTION 'Invalid taxi acquisition.' USING ERRCODE='P0001';
      END IF;
      IF v_context.source='trade' AND TG_OP='UPDATE' AND OLD.is_on_taxi AND NEW.is_on_taxi THEN v_continuity := true; END IF;
      IF v_context.source IN ('carry_over','merge','draft_reset') AND NOT v_continuity THEN
        RAISE EXCEPTION 'Taxi continuity does not match the existing roster.' USING ERRCODE='P0001';
      END IF;

    END IF;
  END IF;

  IF TG_OP <> 'INSERT' AND OLD.is_on_taxi
     AND EXISTS (SELECT 1 FROM leagues WHERE id=OLD.league_id)
     AND EXISTS (SELECT 1 FROM players WHERE id=OLD.player_id)
     AND EXISTS (SELECT 1 FROM league_seasons WHERE id=OLD.league_season_id AND is_current) THEN
    IF TG_OP='DELETE' THEN
      -- Removing a duplicate identity that still has a taxi row is continuity.
      v_continuity := EXISTS (
        SELECT 1 FROM private.taxi_acquisition_context c JOIN roster_players r
          ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id AND r.player_id=c.player_id
         WHERE c.transaction_id=pg_current_xact_id() AND c.source='merge' AND c.related_id=OLD.player_id
           AND c.league_id=OLD.league_id AND c.league_season_id=OLD.league_season_id
           AND c.member_id=OLD.member_id AND r.member_id=OLD.member_id AND r.is_on_taxi)
        -- A commissioner's draft reset undoes the acquisition; the team did not move the player out.
        OR EXISTS (
        SELECT 1 FROM private.taxi_acquisition_context c
         WHERE c.transaction_id=pg_current_xact_id() AND c.source='draft_reset'
           AND c.league_id=OLD.league_id AND c.league_season_id=OLD.league_season_id
           AND c.member_id=OLD.member_id AND c.player_id=OLD.player_id);
    END IF;
    IF NOT v_continuity AND (TG_OP='DELETE' OR NOT NEW.is_on_taxi OR v_entry) THEN
      INSERT INTO league_member_taxi_exits(league_id,member_id,player_id,exited_at)
      VALUES (OLD.league_id,OLD.member_id,OLD.player_id,now()) ON CONFLICT(league_id,member_id,player_id) DO NOTHING;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.make_rookie_selection_atomic(
  p_draft_id uuid,
  p_member_id uuid,
  p_player_id uuid,
  p_destination text,
  p_drop_roster_player_ids uuid[] DEFAULT '{}',
  p_expected_overall_pick int DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  __request_context jsonb;
  __request_result jsonb;
BEGIN
  __request_context := private.request_begin('public.make_rookie_selection_atomic',
    jsonb_build_array(p_draft_id, p_member_id, p_player_id, p_destination, p_drop_roster_player_ids, p_expected_overall_pick), NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN __request_context->'result'; END IF;
  <<request_write>>
DECLARE
  v_draft drafts%ROWTYPE;
  v_league leagues%ROWTYPE;
  v_next snake_draft_picks%ROWTYPE;
  v_drop_ids uuid[] := ARRAY(SELECT DISTINCT unnest(COALESCE(p_drop_roster_player_ids, '{}')));
  v_drop_player_ids uuid[];
  v_drop roster_players%ROWTYPE;
  v_new_taxi_exit boolean;
  v_found int;
  v_active int;
  v_taxi int;
BEGIN
  IF p_destination IS NULL OR p_destination NOT IN ('active', 'taxi', 'drop') THEN
    RAISE EXCEPTION 'Choose where the rookie goes.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_draft FROM drafts WHERE id = p_draft_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(array_agg(player_id), '{}') INTO v_drop_player_ids
    FROM roster_players WHERE id = ANY(v_drop_ids);
  PERFORM private.lock_roster_scope(v_draft.league_id, ARRAY[p_member_id], ARRAY[p_player_id] || v_drop_player_ids, p_draft_id);

  SELECT * INTO v_draft FROM drafts WHERE id = p_draft_id FOR UPDATE;
  SELECT * INTO v_next
    FROM snake_draft_picks
   WHERE draft_id = p_draft_id AND player_id IS NULL AND skipped_at IS NULL
   ORDER BY overall_pick
   LIMIT 1;
  IF p_expected_overall_pick IS NOT NULL AND (v_next.id IS NULL OR v_next.overall_pick <> p_expected_overall_pick) THEN
    RAISE EXCEPTION 'Pick % was already made. Refresh the board.', p_expected_overall_pick USING ERRCODE = 'PA013';
  END IF;

  IF v_draft.is_mock THEN
    IF cardinality(v_drop_ids) > 0 THEN
      RAISE EXCEPTION 'Practice drafts do not change rosters.' USING ERRCODE = '22023';
    END IF;
    __request_result := private.make_snake_pick_atomic_internal(p_draft_id, p_member_id, p_player_id, false, false)
      || jsonb_build_object('destination', p_destination, 'dropped', '[]'::jsonb);
    EXIT request_write;
  END IF;

  SELECT * INTO v_league FROM leagues WHERE id = v_draft.league_id;
  IF p_player_id = ANY(v_drop_player_ids) THEN
    RAISE EXCEPTION 'Choose Drop rookie to release the player you are drafting.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_found
    FROM roster_players
   WHERE id = ANY(v_drop_ids)
     AND league_id = v_draft.league_id
     AND league_season_id = v_draft.league_season_id
     AND member_id = p_member_id;
  IF v_found <> cardinality(v_drop_ids) THEN
    RAISE EXCEPTION 'A player you chose to drop is no longer on your roster. Refresh and try again.' USING ERRCODE = 'PA010';
  END IF;

  __request_result := private.make_snake_pick_atomic_internal(p_draft_id, p_member_id, p_player_id, false, p_destination = 'taxi');

  -- Drop rookie releases the rookie with the chosen drops.
  FOR v_drop IN
    SELECT * FROM roster_players
     WHERE id = ANY(v_drop_ids)
        OR (p_destination = 'drop' AND league_id = v_draft.league_id AND league_season_id = v_draft.league_season_id
            AND member_id = p_member_id AND player_id = p_player_id)
     ORDER BY id FOR UPDATE
  LOOP
    v_new_taxi_exit := v_drop.is_on_taxi AND NOT EXISTS (
      SELECT 1 FROM league_member_taxi_exits taxi_exit
       WHERE taxi_exit.league_id = v_drop.league_id AND taxi_exit.member_id = v_drop.member_id
         AND taxi_exit.player_id = v_drop.player_id);
    PERFORM private.release_roster_player_to_waivers(
      v_drop.id, v_drop.league_id, v_drop.league_season_id, v_drop.member_id, v_drop.player_id, 'fa_drop');
    -- reset_draft_atomic puts this row back as it stood and removes the waiver entry, transaction and taxi exit the drop wrote.
    INSERT INTO private.rookie_selection_drops(
      draft_id, roster_player_id, league_id, league_season_id, member_id, player_id,
      acquired_at, acquired_via, acquisition_cost, is_on_ir, is_on_taxi, taxi_start_season_year, taxi_exit_recorded,
      waiver_log_id, drop_transaction_id)
    VALUES (
      p_draft_id, v_drop.id, v_drop.league_id, v_drop.league_season_id, v_drop.member_id, v_drop.player_id,
      v_drop.acquired_at, v_drop.acquired_via, v_drop.acquisition_cost, v_drop.is_on_ir, v_drop.is_on_taxi,
      v_drop.taxi_start_season_year, v_new_taxi_exit,
      (SELECT waiver.id FROM waiver_wire_log waiver
        WHERE waiver.league_season_id = v_drop.league_season_id AND waiver.player_id = v_drop.player_id
          AND waiver.dropped_by_member_id = v_drop.member_id AND waiver.cleared_at IS NULL
        ORDER BY waiver.placed_on_waivers_at DESC LIMIT 1),
      (SELECT history.id FROM roster_transactions history
        WHERE history.league_season_id = v_drop.league_season_id AND history.member_id = v_drop.member_id
          AND history.player_id = v_drop.player_id AND history.transaction_type = 'fa_drop'
        ORDER BY history.occurred_at DESC LIMIT 1));
  END LOOP;

  SELECT count(*) FILTER (WHERE NOT is_on_ir AND NOT is_on_taxi), count(*) FILTER (WHERE is_on_taxi)
    INTO v_active, v_taxi
    FROM roster_players
   WHERE league_id = v_draft.league_id AND league_season_id = v_draft.league_season_id AND member_id = p_member_id;
  IF v_active > v_league.roster_size THEN
    RAISE EXCEPTION 'Your active roster would be % over the limit of %. Choose a player to drop.', v_active - v_league.roster_size, v_league.roster_size
      USING ERRCODE = 'PA012';
  END IF;
  IF v_taxi > v_league.taxi_slots THEN
    RAISE EXCEPTION 'Your taxi squad would be % over the limit of %. Choose a player to drop.', v_taxi - v_league.taxi_slots, v_league.taxi_slots
      USING ERRCODE = 'PA012';
  END IF;

  IF COALESCE((__request_result->>'completed')::boolean, false) AND NOT COALESCE((__request_result->>'activated')::boolean, false) THEN
    __request_result := __request_result || jsonb_build_object('activated', private.activate_rookie_draft_league_if_ready(p_draft_id));
  END IF;
  __request_result := __request_result || jsonb_build_object(
    'destination', p_destination,
    'dropped', to_jsonb(v_drop_ids),
    'active_count', v_active,
    'taxi_count', v_taxi,
    'roster_size', v_league.roster_size,
    'taxi_slots', v_league.taxi_slots
  );
END request_write;
  PERFORM private.request_finish(__request_context, __request_result);
  RETURN __request_result;
END;
$$;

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

COMMIT;
