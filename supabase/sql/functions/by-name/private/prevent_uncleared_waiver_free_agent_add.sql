-- Canonical SQL source for private.prevent_uncleared_waiver_free_agent_add.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
