-- Release trade re-analysis once per completed publication, only after the indexed scan, every league unit and all
-- current per-league coverage evidence are done. The run row makes the release once-only; each recoverable gap
-- gets its own bounded sequence key so a second invalidation has a runnable idempotent successor.
CREATE OR REPLACE FUNCTION private.release_pick_prediction_refresh(p_source_version text,p_legacy boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_generation text:=private.pick_source_generation();
  v_enqueued bigint; target record; v_seq bigint; v_revision bigint; v_scope record; v_scan bigint;
  v_repair_enqueued boolean:=false;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND THEN
    IF NOT p_legacy THEN RETURN false; END IF;
    INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
      VALUES('source',p_source_version,v_generation,true)
      ON CONFLICT(path,revision) DO UPDATE SET generation=EXCLUDED.generation,scan_complete=true,rearmed_at=NULL;
    SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version;
  ELSIF v_run.generation IS DISTINCT FROM v_generation THEN
    RETURN false;
  END IF;
  IF v_run.rearmed_at IS NOT NULL THEN RETURN true; END IF;
  IF NOT v_run.scan_complete THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL
    AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_run.generation AND item.status IN ('pending','running','failed')) THEN
    RETURN false;
  END IF;
  IF p_legacy THEN
    -- Old callers keep the pre-queue publication behavior: rearm the open trades' nightly schedule and queue their
    -- indexed scan for today before the completion marker is written.
    FOR v_scope IN SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
      FROM private.screen_refresh_queue queued JOIN public.trades trade ON trade.league_season_id=queued.league_season_id
      WHERE trade.status IN ('pending','accepted') LOOP
      v_scan:=private.work_enqueue('trade-revaluation-scan',v_scope.league_season_id::text||':source:'||
        (now() AT TIME ZONE 'America/New_York')::date::text,now(),
        jsonb_build_object('revaluationScan',true,'leagueId',v_scope.league_id,'seasonId',v_scope.league_season_id,
          'version',v_scope.version,'sourcePublication',true,'legacySourceVersion',p_source_version),v_scope.league_id);
      IF v_scan IS NOT NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item
        WHERE item.kind='trade-revaluation-scan' AND item.id<>v_scan
          AND item.key LIKE v_scope.league_season_id::text||':source:'||
            (now() AT TIME ZONE 'America/New_York')::date::text||'%'
          AND item.status IN ('succeeded','running','failed','dead')) THEN
        UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
          FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=v_scope.league_season_id
          AND trade.status IN ('pending','accepted');
      END IF;
    END LOOP;
  ELSE
    -- Late eligible entrants behind the completed cursor and newly repaired inputs get a progress row before gap
    -- selection, so the barrier cannot release while any eligible pick still lacks current-source evidence.
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    SELECT 'source',p_source_version,v_run.generation,league.id,true
    FROM public.leagues league
    WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
      AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)
    ON CONFLICT(path,revision,generation,league_id) DO NOTHING;
    v_seq:=v_run.coverage_seq;
    -- Independent gaps are queued even when another league is terminally unresolved; recovery attempts are bounded
    -- per league input revision and effective band basis, so a changed floor gets its own bounded attempts and an
    -- exhausted basis stays visibly reset instead of passing completion.
    FOR target IN
      SELECT league.id,COALESCE(rev.revision,0) AS league_revision,digest.bands
      FROM private.pick_refresh_league_progress scanned
      JOIN public.leagues league ON league.id=scanned.league_id
      LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=league.id
      CROSS JOIN LATERAL (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
        ORDER BY draft_year,round,tier),'')) AS bands FROM public.get_dynasty_pick_values(league.id)) digest
      WHERE scanned.path='source' AND scanned.revision=p_source_version AND scanned.generation=v_run.generation
        AND scanned.scanned
        AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
        AND (EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)) OR NOT (COALESCE(scanned.decision,'') IN ('priced','ineligible')
          AND scanned.eligibility_revision=COALESCE(rev.revision,0)
          AND (scanned.band_basis IS NULL OR scanned.band_basis=digest.bands)))
        AND NOT (COALESCE(scanned.decision,'')='unresolved' AND scanned.unsupported
          AND scanned.eligibility_revision=COALESCE(rev.revision,0))
        AND (SELECT count(*) FROM private.work_items prior
          WHERE prior.kind='pick-predictions' AND prior.payload->>'sourceVersion'=p_source_version
            AND COALESCE(prior.payload->>'generation','')=v_run.generation
            AND prior.key LIKE 'source:'||p_source_version||':'||v_run.generation||':recover:'||league.id::text||':'
              ||COALESCE(rev.revision,0)::text||':'||digest.bands||':%')<3
      ORDER BY league.id LIMIT 32
    LOOP
      IF private.work_enqueue('pick-predictions',
        'source:'||p_source_version||':'||v_run.generation||':recover:'||target.id::text||':'
          ||target.league_revision::text||':'||target.bands||':'||(v_seq+1)::text,now(),
        jsonb_build_object('leagueId',target.id,'sourceVersion',p_source_version,'generation',v_run.generation),target.id) IS NOT NULL THEN
        v_seq:=v_seq+1;
        UPDATE private.pick_refresh_runs SET coverage_seq=v_seq WHERE path='source' AND revision=p_source_version
          AND generation=v_run.generation;
        v_repair_enqueued:=true;
        UPDATE private.pick_refresh_league_progress SET
          recovery_attempts=(SELECT count(*) FROM private.work_items prior
            WHERE prior.kind='pick-predictions' AND prior.payload->>'sourceVersion'=p_source_version
              AND COALESCE(prior.payload->>'generation','')=v_run.generation
              AND prior.key LIKE 'source:'||p_source_version||':'||v_run.generation||':recover:'||target.id::text||':'
                ||target.league_revision::text||':'||target.bands||':%'),
          recovery_revision=target.league_revision,band_basis='reset',stage='current',stage_cursor=NULL,
          decision='unresolved',eligibility=NULL,eligibility_revision=0,unsupported=false,verified_at=NULL,
          validated=0,validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
            AND league_id=target.id;
        UPDATE private.work_items item SET
          status=CASE WHEN item.status='succeeded' THEN item.status ELSE 'dead' END,
          completed_at=CASE WHEN item.status='succeeded' THEN item.completed_at ELSE now() END,
          last_error=CASE WHEN item.status='succeeded' THEN item.last_error ELSE 'Superseded by pricing basis reset' END,
          payload=CASE WHEN item.status='succeeded' THEN item.payload||jsonb_build_object('supersededByReset',true) ELSE item.payload END
          WHERE item.kind='pick-predictions' AND item.league_id=target.id
            AND (item.status IN ('pending','failed') OR (item.status='succeeded'
              AND NOT COALESCE((item.payload->>'supersededByReset')::boolean,false)))
            AND item.payload->>'sourceVersion'=p_source_version
            AND COALESCE(item.payload->>'generation','')=v_run.generation
            AND COALESCE(item.payload->>'historyStage','')='history';
      END IF;
    END LOOP;
    IF EXISTS(
      SELECT 1 FROM private.pick_refresh_league_progress scanned
      JOIN public.leagues league ON league.id=scanned.league_id
      LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=league.id
      CROSS JOIN LATERAL (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
        ORDER BY draft_year,round,tier),'')) AS bands FROM public.get_dynasty_pick_values(league.id)) digest
      WHERE scanned.path='source' AND scanned.revision=p_source_version AND scanned.generation=v_run.generation
        AND scanned.scanned
        AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
        AND (EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)) OR NOT (COALESCE(scanned.decision,'') IN ('priced','ineligible')
          AND scanned.eligibility_revision=COALESCE(rev.revision,0)
          AND (scanned.band_basis IS NULL OR scanned.band_basis=digest.bands)))) THEN
      -- Keep exhausted stale bases visibly reset instead of letting a later finish or dashboard mistake them for
      -- current coverage; if no repair was queued this pass, wake a bounded coordinator to re-evaluate drift.
      UPDATE private.pick_refresh_league_progress scanned SET band_basis='reset',stage='current',stage_cursor=NULL,
        updated_at=now()
        FROM private.pick_refresh_league_revisions rev
        WHERE rev.league_id=scanned.league_id
          AND scanned.path='source' AND scanned.revision=p_source_version AND scanned.generation=v_run.generation
          AND (SELECT count(*) FROM private.work_items prior
            WHERE prior.kind='pick-predictions' AND prior.payload->>'sourceVersion'=p_source_version
              AND COALESCE(prior.payload->>'generation','')=v_run.generation
              AND prior.key LIKE 'source:'||p_source_version||':'||v_run.generation||':recover:'||scanned.league_id::text||':'
                ||COALESCE(rev.revision,0)::text||':'||(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
                  ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(scanned.league_id))||':%')>=3
          AND NOT (COALESCE(scanned.decision,'')='unresolved' AND scanned.unsupported
            AND scanned.eligibility_revision=COALESCE(rev.revision,0))
          AND (EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=scanned.league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)) OR NOT (COALESCE(scanned.decision,'') IN ('priced','ineligible')
            AND scanned.eligibility_revision=COALESCE(rev.revision,0)
            AND scanned.band_basis=(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|'
              ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(scanned.league_id))));
      IF NOT v_repair_enqueued AND EXISTS(
        SELECT 1 FROM private.pick_refresh_league_progress scanned
        JOIN public.leagues league ON league.id=scanned.league_id
        LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=league.id
        WHERE scanned.path='source' AND scanned.revision=p_source_version AND scanned.generation=v_run.generation
          AND scanned.scanned AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND NOT (COALESCE(scanned.decision,'')='unresolved' AND scanned.unsupported
            AND scanned.eligibility_revision=COALESCE(rev.revision,0))
          AND (EXISTS(SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
        WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
          OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
          OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
          OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)) OR NOT (COALESCE(scanned.decision,'') IN ('priced','ineligible')
            AND scanned.eligibility_revision=COALESCE(rev.revision,0)
            AND (scanned.band_basis IS NULL OR scanned.band_basis=(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(league.id)))))
          AND (SELECT count(*) FROM private.work_items prior
            WHERE prior.kind='pick-predictions' AND prior.payload->>'sourceVersion'=p_source_version
              AND COALESCE(prior.payload->>'generation','')=v_run.generation
              AND prior.key LIKE 'source:'||p_source_version||':'||v_run.generation||':recover:'||league.id::text||':'
                ||COALESCE(rev.revision,0)::text||':'||(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(league.id))||':%')<3) THEN
        UPDATE private.pick_refresh_runs SET coverage_seq=coverage_seq+1
          WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
          RETURNING coverage_seq INTO v_seq;
        PERFORM private.work_enqueue('pick-predictions',
          'source:'||p_source_version||':'||v_run.generation||':recheck:release:'||COALESCE(v_seq,0)::text,now(),
          jsonb_build_object('sourceVersion',p_source_version,'generation',v_run.generation,'coordinator',true),NULL);
      END IF;
      RETURN false;
    END IF;
  END IF;
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  UPDATE private.pick_refresh_runs SET rearmed_at=now(),completed_at=COALESCE(completed_at,now()),updated_at=now()
    WHERE path='source' AND revision=p_source_version AND generation=v_run.generation AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  -- Legacy completion already queued today's source scan for every open scope; only the per-generation modern path
  -- fans out into the paged source completion work so the daily trade analysis is not queued twice.
  IF NOT p_legacy THEN
    v_enqueued:=private.work_enqueue('pick-source-completion',p_source_version||':'||v_run.generation,now(),
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_run.generation));
    IF v_enqueued IS NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item
      WHERE item.kind='pick-source-completion' AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','running','failed')) THEN
      RAISE EXCEPTION 'Source completion handoff is exhausted.' USING ERRCODE='PT409';
    END IF;
  END IF;
  RETURN true;
END;
$$;
