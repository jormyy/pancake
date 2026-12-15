-- Canonical SQL source for private.release_rookie_selection_drop.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
