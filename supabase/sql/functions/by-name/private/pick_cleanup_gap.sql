-- Used round 1-3 picks whose real slot was removed still retain obsolete prediction fields until cleaned.
CREATE OR REPLACE FUNCTION private.pick_cleanup_gap(p_league_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
      WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
    WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
      AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
        OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
        OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
        OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL));
$$;
