-- Season totals drive replacement-player averages and therefore the dynasty pick value floor. Only rows whose
-- scoring inputs changed wake open runs, all changes in one transaction coalesce into one wake, and an active
-- league unit or coordinator carries the dirty sequence to its finish.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_from_totals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_effective boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM wake_totals_new) THEN RETURN NULL; END IF;
  ELSIF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM wake_totals_old) THEN RETURN NULL; END IF;
  ELSE
    SELECT EXISTS(SELECT 1 FROM wake_totals_new n FULL JOIN wake_totals_old o USING(player_id,season_year)
      WHERE n.player_id IS NULL OR o.player_id IS NULL
        OR n.games_played IS DISTINCT FROM o.games_played OR n.points IS DISTINCT FROM o.points
        OR n.rebounds IS DISTINCT FROM o.rebounds OR n.assists IS DISTINCT FROM o.assists
        OR n.steals IS DISTINCT FROM o.steals OR n.blocks IS DISTINCT FROM o.blocks
        OR n.turnovers IS DISTINCT FROM o.turnovers
        OR n.three_pointers_made IS DISTINCT FROM o.three_pointers_made
        OR n.field_goals_made IS DISTINCT FROM o.field_goals_made
        OR n.field_goals_attempted IS DISTINCT FROM o.field_goals_attempted
        OR n.free_throws_made IS DISTINCT FROM o.free_throws_made
        OR n.free_throws_attempted IS DISTINCT FROM o.free_throws_attempted
        OR n.double_double IS DISTINCT FROM o.double_double
        OR n.triple_double IS DISTINCT FROM o.triple_double) INTO v_effective;
    IF NOT v_effective THEN RETURN NULL; END IF;
  END IF;
  IF COALESCE(current_setting('pancake.pick_refresh_totals_wake',true),'')='1' THEN RETURN NULL; END IF;
  PERFORM set_config('pancake.pick_refresh_totals_wake','1',true);
  PERFORM private.wake_pick_refresh_recheck();
  RETURN NULL;
END;
$$;
