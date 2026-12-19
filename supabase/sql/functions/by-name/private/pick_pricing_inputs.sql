-- Shared pick-pricing read for the daily and source-publication workers.
-- Each distinct draft year and round resolves its nearest bands once for that pair. Historical pages retain only used
-- picks with a real slot; the default keeps the released all-pick result for old workers during the release window.
CREATE OR REPLACE FUNCTION private.pick_pricing_inputs(
  p_league_id uuid,
  p_after uuid DEFAULT NULL,
  p_limit integer DEFAULT NULL,
  p_scope text DEFAULT 'all'
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('all','current','history') OR p_limit IS NOT NULL AND (p_limit<1 OR p_limit>256)
    OR p_scope<>'history' AND (p_after IS NOT NULL OR p_limit IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid pick pricing page.' USING ERRCODE='22023';
  END IF;
  RETURN (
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
        AND (p_scope='all' OR p_scope='current' AND NOT pick.is_used OR p_scope='history' AND pick.is_used)
        AND (p_after IS NULL OR pick.id>p_after)
      ORDER BY pick.id
      LIMIT CASE WHEN p_scope='history' THEN LEAST(GREATEST(COALESCE(p_limit,128),1),256) END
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
      'eligibilityRevision',COALESCE((SELECT revisions.revision FROM private.pick_refresh_league_revisions revisions
        WHERE revisions.league_id=p_league_id),0),
      'membership',CASE WHEN p_scope='history'
        THEN private.pick_pricing_page_membership(p_league_id,(SELECT COALESCE(array_agg(pick.id),'{}') FROM picks pick))
        ELSE private.pick_refresh_membership(p_league_id) END,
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
    ) || CASE WHEN p_scope='history' THEN jsonb_build_object(
      'nextCursor',(SELECT pick.id FROM picks pick ORDER BY pick.id DESC LIMIT 1),
      'hasMore',EXISTS(
        SELECT 1 FROM public.draft_picks pick
        LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
        ) slot ON true
        WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NOT NULL AND pick.id>(SELECT page.id FROM picks page ORDER BY page.id DESC LIMIT 1))
    ) ELSE '{}'::jsonb END FROM season_context context
  );
END;
$$;
