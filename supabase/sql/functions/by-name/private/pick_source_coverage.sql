-- Bounded per-league coverage evidence: qualifying picks are round 1-3 picks with a real slot, an unused simulated
-- slot matching the team count, or a used pick whose removed slot still retains any price field for cleanup.
-- Eligibility revisions are advanced by write triggers rather than hashing membership here, so this terminal check
-- reads only picks and slots.
CREATE OR REPLACE FUNCTION private.pick_source_coverage(p_league_id uuid,p_source text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH eligible AS (
    SELECT pick.id,pick.prediction_source_sha256
    FROM public.draft_picks pick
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
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)))
  )
  SELECT jsonb_build_object(
    'total',(SELECT count(*) FROM eligible),
    'missing',(SELECT count(*) FROM eligible WHERE prediction_source_sha256 IS DISTINCT FROM p_source))
  FROM (SELECT 1) one;
$$;
