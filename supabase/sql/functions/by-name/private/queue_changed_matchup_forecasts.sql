-- Canonical SQL source for private.queue_changed_matchup_forecasts.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.queue_changed_matchup_forecasts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target_league uuid; target_matchup uuid; target_player uuid; affected jsonb;
  today date:=(now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  IF TG_TABLE_NAME='matchups' THEN
    IF TG_OP='UPDATE' AND (NEW.week_number,NEW.end_week_number,NEW.home_member_id,NEW.away_member_id,
      NEW.is_finalized,NEW.is_voided,NEW.home_points,NEW.away_points) IS NOT DISTINCT FROM
      (OLD.week_number,OLD.end_week_number,OLD.home_member_id,OLD.away_member_id,
      OLD.is_finalized,OLD.is_voided,OLD.home_points,OLD.away_points) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.is_finalized AND
      (NEW.is_finalized,NEW.home_points,NEW.away_points) IS DISTINCT FROM (OLD.is_finalized,OLD.home_points,OLD.away_points) THEN
      UPDATE private.matchup_forecast_queue SET finalized=false WHERE matchup_id=NEW.id AND finalized;
    END IF;
    IF TG_OP='INSERT' OR NEW.is_finalized OR NEW.week_number IS DISTINCT FROM OLD.week_number
      OR NEW.end_week_number IS DISTINCT FROM OLD.end_week_number OR NEW.is_voided IS DISTINCT FROM OLD.is_voided THEN
      PERFORM private.queue_matchup_forecasts(NEW.league_id,NEW.id);
      RETURN NEW;
    END IF;
    target_league:=NEW.league_id;
    target_matchup:=NEW.id;
  ELSIF TG_TABLE_NAME='lineup_optimizer_settings' THEN
    -- A refill updates its checkpoint while the forecast worker may be publishing. Only a
    -- change in automatic membership can invalidate that claim, not the refill timestamp.
    IF TG_OP='UPDATE' AND (OLD.league_season_id,OLD.member_id,OLD.enabled)
      IS NOT DISTINCT FROM (NEW.league_season_id,NEW.member_id,NEW.enabled) THEN RETURN NEW; END IF;
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id WHEN TG_OP='INSERT' OR OLD.league_id=NEW.league_id THEN NEW.league_id END;
    affected:=jsonb_build_array(
      CASE WHEN OLD.enabled THEN jsonb_build_object('season_id',OLD.league_season_id,'member_id',OLD.member_id) END,
      CASE WHEN NEW.enabled THEN jsonb_build_object('season_id',NEW.league_season_id,'member_id',NEW.member_id) END);
  ELSIF TG_TABLE_NAME='lineup_player_pins' THEN
    -- Saving a pin need not change a slot. Fence prior claims before the optimizer runs.
    IF GREATEST(OLD.game_date,NEW.game_date)<today OR (TG_OP='UPDATE' AND OLD IS NOT DISTINCT FROM NEW) THEN RETURN NEW; END IF;
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id WHEN TG_OP='INSERT' OR OLD.league_id=NEW.league_id THEN NEW.league_id END;
    affected:=jsonb_build_array(
      CASE WHEN OLD.game_date>=today THEN jsonb_build_object('season_id',OLD.league_season_id,'member_id',OLD.member_id,'date',OLD.game_date) END,
      CASE WHEN NEW.game_date>=today THEN jsonb_build_object('season_id',NEW.league_season_id,'member_id',NEW.member_id,'date',NEW.game_date) END);
  ELSIF TG_TABLE_NAME='lineup_slot_templates' THEN
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id ELSE NEW.league_id END;
  ELSIF TG_TABLE_NAME='players' THEN
    target_player:=NEW.id;
  ELSIF NEW.topic IN ('lineup','roster') THEN
    target_league:=NEW.league_id;
    affected:=NEW.scopes;
  ELSIF NEW.topic='inventory' AND (NEW.details IS NULL OR NEW.details @> '[{"resource":"season"}]'::jsonb)
    OR NEW.topic='version' AND NEW.details->0->'scope'->'topics' ? 'trade'
      AND NEW.details->0->'scope'->'tables' ?| ARRAY['weekly_lineups','roster_players'] THEN
    -- Only deferred trade publication omits the scoped lineup and roster hints above.
    target_league:=NEW.league_id;
  ELSE
    -- Score changes already carry the exact matchup above; a second league walk would duplicate them.
    RETURN NEW;
  END IF;

  -- Even a no-op ON CONFLICT update locks the row. A player update must not hold the
  -- request live scoring writes, and either transaction can still roll back independently.
  INSERT INTO private.forecast_refresh_requests AS request(scope,league_id,matchup_id,available_at)
  SELECT CASE WHEN target_player IS NULL THEN 'matchup:' ELSE 'availability:' END||m.id,m.league_id,m.id,now()
  FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
  JOIN public.leagues l ON l.id=m.league_id AND l.deleted_at IS NULL
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE NOT m.is_voided AND NOT m.is_finalized AND w.week_start<=today AND e.week_end>=today-1
    AND (target_league IS NULL OR m.league_id=target_league)
    AND (target_matchup IS NULL OR m.id=target_matchup)
    AND (target_player IS NULL OR EXISTS(SELECT 1 FROM public.roster_players r WHERE r.player_id=target_player
      AND r.league_season_id=s.id AND r.member_id IN(m.home_member_id,m.away_member_id)))
    AND (affected IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(affected) hint
      WHERE hint->>'season_id'=s.id::text AND hint->>'member_id' IN(m.home_member_id::text,m.away_member_id::text)
        -- A correction may remove the last live start; check the date even if none remain.
        AND (hint->>'date' IS NULL OR (hint->>'date')::date BETWEEN GREATEST(w.week_start,today-1) AND e.week_end)))
  ORDER BY m.id
  ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,available_at=now()
    WHERE request.available_at>now();
  RETURN NEW;
END;
$$;
