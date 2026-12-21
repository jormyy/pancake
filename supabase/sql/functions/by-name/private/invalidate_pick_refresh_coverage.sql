-- Any membership, season, draft, pick or real-slot change advances that league's durable revision and retires its
-- coverage evidence until it is re-verified. Slot rows resolve their league through the affected draft or pick,
-- never through an unqualified outer column.
CREATE OR REPLACE FUNCTION private.invalidate_pick_refresh_coverage()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_leagues uuid[]; v_history_leagues uuid[]:='{}';
BEGIN
  -- The atomic pricing saves set this flag while writing price outputs only for one league. Projected slots and odds
  -- remain pricing inputs, so only a change confined to the named league's price columns skips revision invalidation.
  IF TG_TABLE_NAME='draft_picks' AND TG_OP='UPDATE'
    AND NULLIF(current_setting('pancake.pick_slot_refresh',true),'') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
      WHERE nr.league_id IS DISTINCT FROM current_setting('pancake.pick_slot_refresh',true)::uuid
        OR nr.created_at IS DISTINCT FROM orow.created_at
        OR nr.current_owner_id IS DISTINCT FROM orow.current_owner_id
        OR nr.id IS DISTINCT FROM orow.id
        OR nr.is_used IS DISTINCT FROM orow.is_used
        OR nr.original_owner_id IS DISTINCT FROM orow.original_owner_id
        OR nr.projected_slot IS DISTINCT FROM orow.projected_slot
        OR nr.projected_slot_odds IS DISTINCT FROM orow.projected_slot_odds
        OR nr.rookie_draft_id IS DISTINCT FROM orow.rookie_draft_id
        OR nr.round IS DISTINCT FROM orow.round
        OR nr.season_year IS DISTINCT FROM orow.season_year
        OR nr.slot_projected_at IS DISTINCT FROM orow.slot_projected_at
        OR nr.slot_projection_version IS DISTINCT FROM orow.slot_projection_version
        OR nr.used_at IS DISTINCT FROM orow.used_at
    ) THEN
      RETURN NULL;
    END IF;
  END IF;
  -- Ignore updates that do not touch an input the pick simulations or priced picks read.
  IF TG_OP='UPDATE' THEN
    IF TG_TABLE_NAME='draft_picks' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year
          OR nr.round IS DISTINCT FROM orow.round OR nr.is_used IS DISTINCT FROM orow.is_used
          OR nr.original_owner_id IS DISTINCT FROM orow.original_owner_id
          OR nr.current_owner_id IS DISTINCT FROM orow.current_owner_id
          OR nr.projected_slot IS DISTINCT FROM orow.projected_slot
          OR nr.projected_slot_odds IS DISTINCT FROM orow.projected_slot_odds
          OR nr.slot_projected_at IS DISTINCT FROM orow.slot_projected_at
          OR nr.slot_projection_version IS DISTINCT FROM orow.slot_projection_version
          OR nr.used_at IS DISTINCT FROM orow.used_at OR nr.rookie_draft_id IS DISTINCT FROM orow.rookie_draft_id
          OR nr.predicted_trade_value IS DISTINCT FROM orow.predicted_trade_value
          OR nr.predicted_value_bands IS DISTINCT FROM orow.predicted_value_bands
          OR nr.prediction_version IS DISTINCT FROM orow.prediction_version
          OR nr.prediction_source_sha256 IS DISTINCT FROM orow.prediction_source_sha256) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='snake_draft_picks' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.draft_pick_id IS DISTINCT FROM orow.draft_pick_id OR nr.draft_id IS DISTINCT FROM orow.draft_id
          OR nr.pick_in_round IS DISTINCT FROM orow.pick_in_round OR nr.picked_at IS DISTINCT FROM orow.picked_at) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='leagues' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.future_pick_years IS DISTINCT FROM orow.future_pick_years
          OR nr.scoring_settings IS DISTINCT FROM orow.scoring_settings
          OR nr.rookie_draft_order IS DISTINCT FROM orow.rookie_draft_order
          OR nr.roster_size IS DISTINCT FROM orow.roster_size OR nr.taxi_slots IS DISTINCT FROM orow.taxi_slots
          OR nr.taxi_max_seasons IS DISTINCT FROM orow.taxi_max_seasons OR nr.deleted_at IS DISTINCT FROM orow.deleted_at) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='league_members' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.league_id IS DISTINCT FROM orow.league_id OR nr.user_id IS DISTINCT FROM orow.user_id) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='roster_players' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.league_id IS DISTINCT FROM orow.league_id OR nr.league_season_id IS DISTINCT FROM orow.league_season_id
          OR nr.member_id IS DISTINCT FROM orow.member_id OR nr.player_id IS DISTINCT FROM orow.player_id
          OR nr.is_on_ir IS DISTINCT FROM orow.is_on_ir OR nr.is_on_taxi IS DISTINCT FROM orow.is_on_taxi) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='drafts' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.league_id IS DISTINCT FROM orow.league_id OR nr.is_mock IS DISTINCT FROM orow.is_mock) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='league_seasons' THEN
      IF NOT EXISTS(
        SELECT 1 FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
        WHERE nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year
          OR nr.is_current IS DISTINCT FROM orow.is_current) THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME='snake_draft_picks' THEN
    -- Only real drafts set a real pick slot; mock room edits never change pick inputs.
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM new_rows nr
          JOIN public.drafts draft ON draft.id=nr.draft_id AND NOT draft.is_mock
          JOIN public.leagues league ON league.id=draft.league_id
        UNION
        SELECT league.id AS league_id FROM new_rows nr
          JOIN public.drafts draft ON draft.id=nr.draft_id AND NOT draft.is_mock
          JOIN public.draft_picks pick ON pick.id=nr.draft_pick_id
          JOIN public.leagues league ON league.id=pick.league_id
      ) affected;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM old_rows old_row
          JOIN public.drafts draft ON draft.id=old_row.draft_id AND NOT draft.is_mock
          JOIN public.leagues league ON league.id=draft.league_id
        UNION
        SELECT league.id AS league_id FROM old_rows old_row
          JOIN public.drafts draft ON draft.id=old_row.draft_id AND NOT draft.is_mock
          JOIN public.draft_picks pick ON pick.id=old_row.draft_pick_id
          JOIN public.leagues league ON league.id=pick.league_id
      ) affected;
    ELSE
      WITH changed AS (
        SELECT nr.draft_id,nr.draft_pick_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
          WHERE nr.draft_pick_id IS DISTINCT FROM orow.draft_pick_id OR nr.draft_id IS DISTINCT FROM orow.draft_id
            OR nr.pick_in_round IS DISTINCT FROM orow.pick_in_round OR nr.picked_at IS DISTINCT FROM orow.picked_at
        UNION ALL
        SELECT orow.draft_id,orow.draft_pick_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
          WHERE nr.draft_pick_id IS DISTINCT FROM orow.draft_pick_id OR nr.draft_id IS DISTINCT FROM orow.draft_id
            OR nr.pick_in_round IS DISTINCT FROM orow.pick_in_round OR nr.picked_at IS DISTINCT FROM orow.picked_at
      )
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT league.id AS league_id FROM changed
          JOIN public.drafts draft ON draft.id=changed.draft_id AND NOT draft.is_mock
          JOIN public.leagues league ON league.id=draft.league_id
        UNION
        SELECT league.id AS league_id FROM changed
          JOIN public.drafts draft ON draft.id=changed.draft_id AND NOT draft.is_mock
          JOIN public.draft_picks pick ON pick.id=changed.draft_pick_id
          JOIN public.leagues league ON league.id=pick.league_id
      ) affected;
    END IF;
  ELSIF TG_TABLE_NAME='drafts' THEN
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT nr.league_id) INTO v_leagues FROM new_rows nr WHERE NOT nr.is_mock AND nr.league_id IS NOT NULL;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT old_row.league_id) INTO v_leagues FROM old_rows old_row WHERE NOT old_row.is_mock AND old_row.league_id IS NOT NULL;
    ELSE
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT nr.league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
          WHERE NOT nr.is_mock AND nr.league_id IS NOT NULL
            AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.is_mock IS DISTINCT FROM orow.is_mock)
        UNION SELECT orow.league_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
          WHERE NOT orow.is_mock AND orow.league_id IS NOT NULL
            AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.is_mock IS DISTINCT FROM orow.is_mock)) affected;
    END IF;
  ELSIF TG_TABLE_NAME='leagues' THEN
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT nr.id) INTO v_leagues FROM new_rows nr;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT old_row.id) INTO v_leagues FROM old_rows old_row;
    ELSE
      SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
        SELECT nr.id AS league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
          WHERE nr.future_pick_years IS DISTINCT FROM orow.future_pick_years
            OR nr.scoring_settings IS DISTINCT FROM orow.scoring_settings
            OR nr.rookie_draft_order IS DISTINCT FROM orow.rookie_draft_order
            OR nr.roster_size IS DISTINCT FROM orow.roster_size OR nr.taxi_slots IS DISTINCT FROM orow.taxi_slots
            OR nr.taxi_max_seasons IS DISTINCT FROM orow.taxi_max_seasons OR nr.deleted_at IS DISTINCT FROM orow.deleted_at) affected;
    END IF;
  ELSIF TG_TABLE_NAME IN ('draft_picks','league_members','league_seasons','roster_players') THEN
    IF TG_OP='INSERT' THEN
      SELECT array_agg(DISTINCT nr.league_id) INTO v_leagues FROM new_rows nr WHERE nr.league_id IS NOT NULL;
    ELSIF TG_OP='DELETE' THEN
      SELECT array_agg(DISTINCT old_row.league_id) INTO v_leagues FROM old_rows old_row WHERE old_row.league_id IS NOT NULL;
    ELSE
      IF TG_TABLE_NAME='draft_picks' THEN
        SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
          SELECT nr.league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
            WHERE nr.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year
              OR nr.round IS DISTINCT FROM orow.round OR nr.is_used IS DISTINCT FROM orow.is_used
              OR nr.original_owner_id IS DISTINCT FROM orow.original_owner_id OR nr.current_owner_id IS DISTINCT FROM orow.current_owner_id
              OR nr.projected_slot IS DISTINCT FROM orow.projected_slot OR nr.projected_slot_odds IS DISTINCT FROM orow.projected_slot_odds
              OR nr.slot_projected_at IS DISTINCT FROM orow.slot_projected_at OR nr.slot_projection_version IS DISTINCT FROM orow.slot_projection_version
              OR nr.used_at IS DISTINCT FROM orow.used_at OR nr.rookie_draft_id IS DISTINCT FROM orow.rookie_draft_id
              OR nr.predicted_trade_value IS DISTINCT FROM orow.predicted_trade_value OR nr.predicted_value_bands IS DISTINCT FROM orow.predicted_value_bands
              OR nr.prediction_version IS DISTINCT FROM orow.prediction_version OR nr.prediction_source_sha256 IS DISTINCT FROM orow.prediction_source_sha256)
          UNION SELECT orow.league_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
            WHERE orow.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year
              OR nr.round IS DISTINCT FROM orow.round OR nr.is_used IS DISTINCT FROM orow.is_used
              OR nr.original_owner_id IS DISTINCT FROM orow.original_owner_id OR nr.current_owner_id IS DISTINCT FROM orow.current_owner_id
              OR nr.projected_slot IS DISTINCT FROM orow.projected_slot OR nr.projected_slot_odds IS DISTINCT FROM orow.projected_slot_odds
              OR nr.slot_projected_at IS DISTINCT FROM orow.slot_projected_at OR nr.slot_projection_version IS DISTINCT FROM orow.slot_projection_version
              OR nr.used_at IS DISTINCT FROM orow.used_at OR nr.rookie_draft_id IS DISTINCT FROM orow.rookie_draft_id
              OR nr.predicted_trade_value IS DISTINCT FROM orow.predicted_trade_value OR nr.predicted_value_bands IS DISTINCT FROM orow.predicted_value_bands
              OR nr.prediction_version IS DISTINCT FROM orow.prediction_version OR nr.prediction_source_sha256 IS DISTINCT FROM orow.prediction_source_sha256)) affected;
      ELSIF TG_TABLE_NAME='league_members' THEN
        SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
          SELECT nr.league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
            WHERE nr.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.user_id IS DISTINCT FROM orow.user_id)
          UNION SELECT orow.league_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
            WHERE orow.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.user_id IS DISTINCT FROM orow.user_id)) affected;
      ELSIF TG_TABLE_NAME='league_seasons' THEN
        SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
          SELECT nr.league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
            WHERE nr.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year OR nr.is_current IS DISTINCT FROM orow.is_current)
          UNION SELECT orow.league_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
            WHERE orow.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.season_year IS DISTINCT FROM orow.season_year OR nr.is_current IS DISTINCT FROM orow.is_current)) affected;
      ELSE
        SELECT array_agg(DISTINCT league_id) INTO v_leagues FROM (
          SELECT nr.league_id FROM new_rows nr JOIN old_rows orow ON orow.id=nr.id
            WHERE nr.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.league_season_id IS DISTINCT FROM orow.league_season_id
              OR nr.member_id IS DISTINCT FROM orow.member_id OR nr.player_id IS DISTINCT FROM orow.player_id
              OR nr.is_on_ir IS DISTINCT FROM orow.is_on_ir OR nr.is_on_taxi IS DISTINCT FROM orow.is_on_taxi)
          UNION SELECT orow.league_id FROM old_rows orow JOIN new_rows nr ON nr.id=orow.id
            WHERE orow.league_id IS NOT NULL AND (nr.league_id IS DISTINCT FROM orow.league_id OR nr.league_season_id IS DISTINCT FROM orow.league_season_id
              OR nr.member_id IS DISTINCT FROM orow.member_id OR nr.player_id IS DISTINCT FROM orow.player_id
              OR nr.is_on_ir IS DISTINCT FROM orow.is_on_ir OR nr.is_on_taxi IS DISTINCT FROM orow.is_on_taxi)) affected;
      END IF;
    END IF;
  END IF;
  -- Only used-pick, real-slot, team, season and mock-draft changes alter historical pick pricing; forecast-only or
  -- current-only changes keep completed history evidence reusable. History invalidation is per league, not a
  -- statement-wide flag, so one league's used-pick change never discards another league's history proof.
  IF TG_TABLE_NAME='draft_picks' THEN
    IF TG_OP='INSERT' THEN
      SELECT COALESCE(array_agg(DISTINCT nr.league_id),'{}') INTO v_history_leagues FROM new_rows nr
        WHERE nr.is_used AND nr.league_id IS NOT NULL;
    ELSIF TG_OP='DELETE' THEN
      SELECT COALESCE(array_agg(DISTINCT old_row.league_id),'{}') INTO v_history_leagues FROM old_rows old_row
        WHERE old_row.is_used AND old_row.league_id IS NOT NULL;
    ELSE
      SELECT COALESCE(array_agg(DISTINCT change.league_id),'{}') INTO v_history_leagues FROM (
        SELECT nr.league_id FROM new_rows nr JOIN old_rows old_row ON old_row.id=nr.id
          WHERE (nr.is_used OR old_row.is_used) AND (nr.is_used IS DISTINCT FROM old_row.is_used
            OR nr.used_at IS DISTINCT FROM old_row.used_at OR nr.season_year IS DISTINCT FROM old_row.season_year
            OR nr.round IS DISTINCT FROM old_row.round OR nr.league_id IS DISTINCT FROM old_row.league_id
            OR nr.projected_slot IS DISTINCT FROM old_row.projected_slot
            OR nr.projected_slot_odds IS DISTINCT FROM old_row.projected_slot_odds
            OR nr.slot_projected_at IS DISTINCT FROM old_row.slot_projected_at
            OR nr.slot_projection_version IS DISTINCT FROM old_row.slot_projection_version
            OR nr.predicted_trade_value IS DISTINCT FROM old_row.predicted_trade_value
            OR nr.predicted_value_bands IS DISTINCT FROM old_row.predicted_value_bands
            OR nr.prediction_version IS DISTINCT FROM old_row.prediction_version
            OR nr.prediction_source_sha256 IS DISTINCT FROM old_row.prediction_source_sha256)
        UNION
        SELECT old_row.league_id FROM new_rows nr JOIN old_rows old_row ON old_row.id=nr.id
          WHERE (nr.is_used OR old_row.is_used) AND (nr.is_used IS DISTINCT FROM old_row.is_used
            OR nr.used_at IS DISTINCT FROM old_row.used_at OR nr.season_year IS DISTINCT FROM old_row.season_year
            OR nr.round IS DISTINCT FROM old_row.round OR nr.league_id IS DISTINCT FROM old_row.league_id
            OR nr.projected_slot IS DISTINCT FROM old_row.projected_slot
            OR nr.projected_slot_odds IS DISTINCT FROM old_row.projected_slot_odds
            OR nr.slot_projected_at IS DISTINCT FROM old_row.slot_projected_at
            OR nr.slot_projection_version IS DISTINCT FROM old_row.slot_projection_version
            OR nr.predicted_trade_value IS DISTINCT FROM old_row.predicted_trade_value
            OR nr.predicted_value_bands IS DISTINCT FROM old_row.predicted_value_bands
            OR nr.prediction_version IS DISTINCT FROM old_row.prediction_version
            OR nr.prediction_source_sha256 IS DISTINCT FROM old_row.prediction_source_sha256)
      ) change WHERE change.league_id IS NOT NULL;
    END IF;
  ELSIF TG_TABLE_NAME IN ('league_members','league_seasons','snake_draft_picks','drafts') THEN
    v_history_leagues:=COALESCE(v_leagues,'{}');
  END IF;
  IF v_leagues IS NOT NULL AND cardinality(v_leagues)>0 THEN
    -- Serialize with release under the publication state: release holds it FOR UPDATE while collecting late
    -- entrants and rearming, so an invalidation either commits before release gathers entrants or runs after the
    -- rearm instead of interleaving with a missing progress row. Same lock order as saves and work finish.
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR SHARE;
    -- Lock and advance affected league revisions first in stable order, then update progress, matching the
    -- revision-before-progress order used by saves and terminal coverage work.
    INSERT INTO private.pick_refresh_league_revisions(league_id,revision)
      SELECT league.id,1 FROM public.leagues league WHERE league.id=ANY(v_leagues) ORDER BY league.id
      ON CONFLICT(league_id) DO UPDATE SET revision=private.pick_refresh_league_revisions.revision+1;
    -- Record the correction only on runs that hold affected progress or whose source entrant pass must reopen;
    -- unrelated open days keep their dirty sequence and backoff state untouched. Dispatch drains bounded groups.
    WITH affected AS (
      SELECT run.path,run.revision,run.generation
      FROM private.pick_refresh_runs run
      WHERE run.coordinator_failures<3
        AND ((run.path='daily' AND (run.completed_at IS NULL
            OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
              AND item.league_id IS NULL AND item.payload->>'day'=run.revision
              AND item.status IN ('pending','running','failed')))
          AND EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
            WHERE progress.path='daily' AND progress.revision=run.revision AND progress.league_id=ANY(v_leagues)))
        OR (run.path='source' AND run.scan_complete AND run.rearmed_at IS NULL
          AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
          AND run.generation=private.pick_source_generation()
          AND (run.entrants_complete OR run.entrant_after IS NOT NULL
            OR EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
              WHERE progress.path='source' AND progress.revision=run.revision AND progress.generation=run.generation
                AND progress.league_id=ANY(v_leagues)))))
    )
    UPDATE private.pick_refresh_runs run SET recheck_seq=run.recheck_seq+1,
      completed_at=CASE WHEN run.path='daily' AND run.completed_at IS NOT NULL
        AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=run.revision
          AND item.status IN ('pending','running','failed')) THEN NULL ELSE run.completed_at END,
      entrant_after=CASE WHEN run.path='source' THEN NULL ELSE run.entrant_after END,
      entrants_complete=CASE WHEN run.path='source' THEN false ELSE run.entrants_complete END,
      updated_at=now()
    FROM affected WHERE run.path=affected.path AND run.revision=affected.revision
      AND run.generation=affected.generation;
    -- Only the open daily run and the current publication generation need their evidence rewritten; retained
    -- superseded generations and completed historical days drain through retention instead of being updated here.
    DELETE FROM private.pick_refresh_league_progress progress WHERE progress.league_id=ANY(v_leagues)
      AND NOT EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=progress.league_id)
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
        AND run.revision=progress.revision
        AND ((progress.path='daily' AND run.completed_at IS NULL)
          OR (progress.path='source' AND progress.generation=run.generation
            AND progress.generation=private.pick_source_generation()
            AND progress.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))));
    UPDATE private.pick_refresh_league_progress progress SET decision=NULL,eligibility=NULL,eligibility_revision=0,
      unsupported=false,verified_at=NULL,stage='current',stage_cursor=NULL,
      defer_stage=NULL,defer_cursor=NULL,defer_count=0,defer_until=NULL,defer_exhausted=false,defer_basis=NULL,restart_basis=NULL,updated_at=now()
      WHERE progress.league_id=ANY(v_leagues) AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run
        WHERE run.path=progress.path AND run.revision=progress.revision
          AND ((progress.path='daily' AND run.completed_at IS NULL)
            OR (progress.path='source' AND progress.generation=run.generation
              AND progress.generation=private.pick_source_generation()
              AND progress.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))))
      AND (progress.decision IS NOT NULL OR progress.stage IS DISTINCT FROM 'current'
        OR progress.stage_cursor IS NOT NULL OR progress.defer_exhausted OR progress.defer_count<>0
        OR progress.defer_stage IS NOT NULL);
    -- Any active pricing evidence for a league whose historical inputs changed is stale until a fresh current save
    -- establishes the new basis; only those leagues lose their completed-history proof.
    IF cardinality(v_history_leagues)>0 THEN
      UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',updated_at=now()
        WHERE progress.league_id=ANY(v_history_leagues) AND progress.band_basis IS NOT NULL
          AND progress.band_basis IS DISTINCT FROM 'reset'
          AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
            AND run.revision=progress.revision
            AND ((progress.path='daily' AND run.completed_at IS NULL)
              OR (progress.path='source' AND progress.generation=run.generation
                AND progress.generation=private.pick_source_generation()
                AND progress.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))));
      UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL
        WHERE league_id=ANY(v_history_leagues) AND history_basis IS NOT NULL;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
