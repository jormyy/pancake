BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.release_rookie_selection_drop(p_draft_id uuid, p_drop public.roster_players)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_new_taxi_exit boolean;
BEGIN
  v_new_taxi_exit := p_drop.is_on_taxi AND NOT EXISTS (
    SELECT 1 FROM league_member_taxi_exits taxi_exit
     WHERE taxi_exit.league_id = p_drop.league_id AND taxi_exit.member_id = p_drop.member_id
       AND taxi_exit.player_id = p_drop.player_id);
  PERFORM private.release_roster_player_to_waivers(
    p_drop.id, p_drop.league_id, p_drop.league_season_id, p_drop.member_id, p_drop.player_id, 'fa_drop');
  -- reset_draft_atomic puts this row back as it stood and removes the waiver entry, transaction and taxi exit the drop wrote.
  INSERT INTO private.rookie_selection_drops(
    draft_id, roster_player_id, league_id, league_season_id, member_id, player_id,
    acquired_at, acquired_via, acquisition_cost, is_on_ir, is_on_taxi, taxi_start_season_year, taxi_exit_recorded,
    waiver_log_id, drop_transaction_id)
  VALUES (
    p_draft_id, p_drop.id, p_drop.league_id, p_drop.league_season_id, p_drop.member_id, p_drop.player_id,
    p_drop.acquired_at, p_drop.acquired_via, p_drop.acquisition_cost, p_drop.is_on_ir, p_drop.is_on_taxi,
    p_drop.taxi_start_season_year, v_new_taxi_exit,
    (SELECT waiver.id FROM waiver_wire_log waiver
      WHERE waiver.league_season_id = p_drop.league_season_id AND waiver.player_id = p_drop.player_id
        AND waiver.dropped_by_member_id = p_drop.member_id AND waiver.cleared_at IS NULL
      ORDER BY waiver.placed_on_waivers_at DESC LIMIT 1),
    (SELECT history.id FROM roster_transactions history
      WHERE history.league_season_id = p_drop.league_season_id AND history.member_id = p_drop.member_id
        AND history.player_id = p_drop.player_id AND history.transaction_type = 'fa_drop'
      ORDER BY history.occurred_at DESC LIMIT 1));
END;
$$;
REVOKE ALL ON FUNCTION private.release_rookie_selection_drop(uuid, public.roster_players) FROM PUBLIC, anon, authenticated, service_role;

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

  -- Release the chosen drops before the pick: the taxi trigger checks capacity when the pick adds the rookie,
  -- so a taxi player dropped afterwards could not make room for a rookie drafted to a full taxi squad.
  -- A refused pick rolls the drops back with it.
  FOR v_drop IN
    SELECT * FROM roster_players WHERE id = ANY(v_drop_ids) ORDER BY id FOR UPDATE
  LOOP
    PERFORM private.release_rookie_selection_drop(p_draft_id, v_drop);
  END LOOP;

  __request_result := private.make_snake_pick_atomic_internal(p_draft_id, p_member_id, p_player_id, false, p_destination = 'taxi');

  IF p_destination = 'drop' THEN
    FOR v_drop IN
      SELECT * FROM roster_players
       WHERE league_id = v_draft.league_id AND league_season_id = v_draft.league_season_id
         AND member_id = p_member_id AND player_id = p_player_id
       FOR UPDATE
    LOOP
      PERFORM private.release_rookie_selection_drop(p_draft_id, v_drop);
    END LOOP;
  END IF;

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

COMMIT;
