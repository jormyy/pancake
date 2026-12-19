-- Shared pick-pricing read for the daily and source-publication workers.
-- Each distinct draft year and round resolves its nearest bands once for that pair. Source eligibility and the trade-reanalysis
-- barrier still include soft-deleted leagues, so this read must keep the legacy reader's scope.
CREATE OR REPLACE FUNCTION private.pick_pricing_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH league_context AS (
    SELECT league.future_pick_years,season.season_year
    FROM public.leagues league JOIN public.league_seasons season ON season.league_id=league.id
    WHERE league.id=p_league_id
    ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1
  ), season_context AS (
    SELECT context.*,(SELECT previous.id FROM public.league_seasons previous
      WHERE previous.league_id=p_league_id AND previous.season_year<context.season_year
      ORDER BY previous.season_year DESC LIMIT 1) AS previous_id
    FROM league_context context
  ), members AS MATERIALIZED (
    SELECT member.id FROM public.league_members member WHERE member.league_id=p_league_id ORDER BY member.id
  ), bands AS MATERIALIZED (
    SELECT value.draft_year,value.round,value.tier,value.trade_value
    FROM public.get_dynasty_pick_values(p_league_id) value
  ), picks AS MATERIALIZED (
    SELECT pick.id,pick.season_year AS draft_year,pick.round,slot.pick_in_round AS slot,
      CASE WHEN NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1' THEN to_jsonb(pick.projected_slot_odds) END AS slot_odds,
      pick.slot_projected_at
    FROM public.draft_picks pick
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
      WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) slot ON true
    WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3
      AND (NOT pick.is_used OR slot.pick_in_round IS NOT NULL)
  ), targets AS MATERIALIZED (
    SELECT DISTINCT pick.draft_year,pick.round FROM picks pick
  ), resolved_bands AS MATERIALIZED (
    SELECT target.draft_year,target.round,nearest.draft_year AS source_year,
      jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
    FROM targets target JOIN LATERAL (
      SELECT band.draft_year FROM bands band WHERE band.round=target.round
      ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
    ) nearest ON true
    JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
    GROUP BY target.draft_year,target.round,nearest.draft_year
  )
  SELECT jsonb_build_object(
    'leagueId',p_league_id,
    'seasonYear',context.season_year,
    'readAt',now(),
    'sourceVersion',(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id),
    'teamCount',(SELECT count(*) FROM members),
    'membership',private.pick_refresh_membership(p_league_id),
    'futurePickYears',context.future_pick_years,
    'previousStandings',context.previous_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM members member WHERE NOT EXISTS(
        SELECT 1 FROM public.standings standing WHERE standing.league_id=p_league_id
          AND standing.league_season_id=context.previous_id AND standing.member_id=member.id)),
    'picks',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id',pick.id,'draftYear',pick.draft_year,'round',pick.round,'slot',pick.slot,
      'slotOdds',pick.slot_odds,'slotProjectedAt',pick.slot_projected_at,'bands',band.values)
      ORDER BY pick.id) FROM picks pick
      LEFT JOIN resolved_bands band ON band.round=pick.round AND band.draft_year=pick.draft_year),'[]'::jsonb)
  ) FROM season_context context;
$$;
