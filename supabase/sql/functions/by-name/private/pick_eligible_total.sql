-- Number of round 1-3 picks the modern update must cover for a league: retained real slots, simulated unused slots
-- and used removed slots that still retain price fields for cleanup.
CREATE OR REPLACE FUNCTION private.pick_eligible_total(p_league_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.draft_picks pick
  WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3
    AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=pick.league_id)
    AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
      OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
        AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member
          WHERE member.league_id=pick.league_id))
      OR (pick.is_used AND (pick.prediction_source_sha256 IS NOT NULL
        OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
        OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
        OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)));
$$;
