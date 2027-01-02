-- Stop idle score syncs, season-rollover calls and completed-run alert scans, and shrink screen reads.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE OR REPLACE FUNCTION private.enqueue_live_poll(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.live_poll_leases WHERE lock_key = 779001 AND expires_at > p_now) THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.get_live_checkpoint_work(p_now)) THEN
    PERFORM private.work_enqueue('live-poll',date_trunc('minute',p_now)::text,p_now);
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.edge_invocations
    WHERE function_name = 'sync-scores' AND queued_at > p_now - interval '30 minutes') THEN
    RETURN;
  END IF;
  IF EXISTS (
    WITH candidates AS MATERIALIZED (
      SELECT season.id, matchup.week_number, week.week_end, bool_and(matchup.is_finalized) AS is_finalized
      FROM public.league_seasons season
      JOIN public.leagues league ON league.id = season.league_id
      JOIN public.matchups matchup ON matchup.league_season_id = season.id
      JOIN public.season_weeks week ON week.season_year = season.season_year
        AND week.week_number = COALESCE(matchup.end_week_number, matchup.week_number)
      WHERE season.is_current AND league.status IN ('active', 'playoffs') AND NOT matchup.is_voided
        AND (matchup.matchup_type = 'regular_season' OR NOT private.playoff_matchup_is_consumed(matchup.id))
        AND NOT EXISTS (SELECT 1 FROM public.matchups final
          WHERE final.league_season_id = season.id AND final.matchup_type = 'playoff_final'
            AND final.is_finalized AND NOT final.is_voided)
        AND NOT (matchup.week_number = ANY(season.skipped_weeks))
        AND NOT EXISTS (SELECT 1 FROM private.retired_score_inputs retired WHERE retired.league_season_id = season.id)
        AND week.week_end <= (p_now AT TIME ZONE 'America/New_York')::date
      GROUP BY season.id, matchup.week_number, week.week_end
    ), season_tokens AS MATERIALIZED (
      SELECT candidate.id,
        CASE WHEN NOT EXISTS (
          SELECT 1 FROM public.matchups stored WHERE stored.league_season_id = candidate.id
            AND stored.matchup_type <> 'regular_season'
        ) THEN private.score_input_token(candidate.id, max(candidate.week_number)) END AS input_token
      FROM candidates candidate GROUP BY candidate.id
    )
    SELECT 1 FROM candidates candidate
    JOIN season_tokens season_token ON season_token.id = candidate.id
    LEFT JOIN private.score_week_certificates certificate
      ON certificate.league_season_id = candidate.id AND certificate.week_number = candidate.week_number
    WHERE NOT candidate.is_finalized
      OR certificate.input_token IS NULL
      OR certificate.input_token IS DISTINCT FROM CASE WHEN season_token.input_token IS NULL
        THEN private.score_input_token(candidate.id, candidate.week_number)
        ELSE (SELECT jsonb_object_agg(input.key, input.value) FROM jsonb_each(season_token.input_token) input
          WHERE CASE WHEN split_part(input.key, ':', 1) IN ('nba', 'lineup', 'result')
            THEN split_part(input.key, ':', 3)::int <= candidate.week_number ELSE true END)
      END
  ) THEN
    PERFORM private.work_enqueue('sync-scores',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_season_boundary(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (p_now AT TIME ZONE 'America/New_York')::time<time '09:00' THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.leagues WHERE status='setup' AND deleted_at IS NULL) THEN
    PERFORM private.work_enqueue('setup-season-rollover',date_trunc('hour',p_now)::text||':'||(extract(minute FROM p_now)::int/15)::text,p_now);
  END IF;
  IF EXISTS(SELECT 1 FROM public.leagues WHERE status IN ('active','playoffs','offseason','drafting')) THEN
    PERFORM private.work_enqueue('season-boundary',(p_now AT TIME ZONE 'America/New_York')::date::text,p_now);
  END IF;
END;
$$;

DROP FUNCTION public.pick_refresh_dashboard();
CREATE OR REPLACE FUNCTION public.pick_refresh_dashboard(p_open_only boolean DEFAULT false)
RETURNS TABLE(path text,revision text,generation text,queued bigint,processed bigint,unchanged bigint,stale bigint,overdue bigint,failed bigint,
  unsupported bigint,picks_changed bigint,priced bigint,stages bigint,bytes bigint,duration_ms bigint,cpu_ms bigint,cpu_unavailable bigint,retries bigint,queue_age_seconds double precision,
  scan_complete boolean,completed_at timestamptz,rearmed_at timestamptz,alert text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Future deferrals stay visible in queue age, but only ready past-due work is overdue.
  SELECT run.path,run.revision,run.generation,run.queued,run.processed,run.unchanged,run.stale,
    (SELECT count(*) FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
      AND item.status IN ('pending','failed') AND item.due_at<=now()
      AND (run.path='daily' AND item.payload->>'day'=run.revision
        OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
          AND COALESCE(item.payload->>'generation','')=run.generation)),
    -- cpu_ms sums only known measurements; cpu_unavailable counts units without a supported reading.
    run.failed,run.unsupported,run.picks_changed,run.priced,run.stages,run.bytes,run.duration_ms,run.cpu_ms,run.cpu_unavailable,run.retries,
    COALESCE((SELECT max(extract(epoch FROM now()-item.created_at)) FROM private.work_items item
      WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND item.league_id IS NOT NULL AND item.status IN ('pending','failed')
        AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
          AND COALESCE(item.payload->>'generation','')=run.generation)),0),
    run.scan_complete,run.completed_at,run.rearmed_at,
    CASE
      WHEN run.path='source' AND (run.alert_state='superseded'
        OR run.revision IS DISTINCT FROM (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        OR run.generation IS DISTINCT FROM private.pick_source_generation()) THEN NULL
      WHEN run.alert_state IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted') THEN run.alert_state
      WHEN run.completed_at IS NOT NULL THEN NULL
      WHEN EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.defer_exhausted) THEN 'deferral-exhausted'
      WHEN EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.band_basis='reset')
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.status IN ('pending','running') AND item.league_id IS NOT NULL
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation)) THEN 'unpriced-coverage'
      WHEN run.unsupported>0 OR EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
        WHERE progress.path='source' AND progress.revision=run.revision AND progress.generation=run.generation
          AND progress.decision='unresolved' AND progress.unsupported) THEN 'unsupported-coverage'
      WHEN run.completed_at IS NULL AND run.created_at<now()-interval '20 hours' THEN 'missed-coverage'
      WHEN run.completed_at IS NULL AND run.last_progress_at<now()-interval '30 minutes' AND NOT EXISTS(
        SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.status='running' AND item.lease_until>now()
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation))
        THEN 'stalled-coverage'
      WHEN run.completed_at IS NULL AND (SELECT count(*) FROM private.work_items item
        WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.league_id IS NOT NULL AND item.status IN ('pending','running','failed')
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision
            AND COALESCE(item.payload->>'generation','')=run.generation))>=32 THEN 'approaching-limit'
    END
  FROM private.pick_refresh_runs run
  -- The minute alert pass reads only runs it can still act on: open ones, and an exhaustion not yet recorded.
  WHERE NOT p_open_only OR run.completed_at IS NULL OR (run.alert_notified_at IS NULL
    AND run.alert_state IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted'))
  ORDER BY run.completed_at IS NOT NULL,run.created_at DESC LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.pick_refresh_dashboard(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pick_refresh_dashboard(boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0; due_day date; due_at timestamptz; v_zone text; v_offset interval;
BEGIN
  -- Never wait behind dispatch holding run rows: a concurrent poll skips and retries on the next minute tick.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.record_pick_coverage_alerts',0)) THEN RETURN 0; END IF;
  FOR line IN SELECT path,revision,generation,alert FROM public.pick_refresh_dashboard(true) WHERE alert IS NOT NULL LOOP
    IF line.alert IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted') THEN
      -- Durable exhaustion is claimed only while the locked run still holds that exact state; a concurrent
      -- recovery that already cleared it must never be overwritten by this snapshot.
      UPDATE private.pick_refresh_runs SET alert_notified_at=now(),updated_at=now()
        WHERE path=line.path AND revision=line.revision AND generation=line.generation
          AND alert_state=line.alert AND alert_notified_at IS NULL;
      IF FOUND THEN
        INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
          VALUES('pick-coverage-alert','failed',p_now,p_now,0,
            left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
        recorded:=recorded+1;
      END IF;
    ELSE
      UPDATE private.pick_refresh_runs SET alert_state=line.alert,alerted_at=now(),alert_notified_at=now(),updated_at=now()
        WHERE path=line.path AND revision=line.revision AND generation=line.generation
          AND alert_state IS DISTINCT FROM line.alert
          AND COALESCE(alert_state,'') NOT IN ('trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted');
      IF FOUND THEN
        INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
          VALUES('pick-coverage-alert','failed',p_now,p_now,0,
            left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
        recorded:=recorded+1;
      END IF;
    END IF;
  END LOOP;
  -- Clear only confirmed recoveries: completed transient coverage notifications no longer apply, and open runs
  -- clear when the dashboard still contains their row with no alert. Durable exhaustion markers stay until the
  -- owning workflow clears them.
  UPDATE private.pick_refresh_runs run SET alert_state=NULL,alerted_at=NULL,alert_notified_at=NULL,updated_at=now()
    WHERE run.alert_state IS NOT NULL
      AND run.alert_state NOT IN ('superseded','trade-reanalysis-exhausted','source-completion-exhausted','coordinator-exhausted')
      AND (run.completed_at IS NOT NULL
        OR EXISTS(SELECT 1 FROM public.pick_refresh_dashboard(true) current_line
          WHERE current_line.path=run.path AND current_line.revision=run.revision
            AND current_line.generation=run.generation AND current_line.alert IS NULL));
  -- Absent daily coverage: no run row exists after the work kind's own scheduled offset in its cadence zone.
  SELECT cadence_zone,due_offset INTO v_zone,v_offset FROM private.work_kinds WHERE kind='pick-slot-projections';
  v_zone:=COALESCE(v_zone,'America/New_York'); v_offset:=COALESCE(v_offset,interval '5 hours');
  due_day:=(p_now AT TIME ZONE v_zone)::date;
  due_at:=((due_day::timestamp+v_offset) AT TIME ZONE v_zone);
  IF p_now>=due_at
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily' AND run.revision=due_day::text)
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NULL
      AND ((item.status='running' AND item.lease_until>p_now)
        OR (item.status='pending' AND item.created_at>p_now-interval '15 minutes'))
      AND (item.payload->>'day'=due_day::text OR item.key=due_day::text)) THEN
    IF NOT EXISTS(SELECT 1 FROM public.sync_runs recorded_run WHERE recorded_run.function_name='pick-coverage-alert'
      AND recorded_run.error='absent-coverage: daily pick refresh '||due_day::text
      AND recorded_run.started_at>p_now-interval '20 hours') THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('pick-coverage-alert','failed',p_now,p_now,0,
          'absent-coverage: daily pick refresh '||due_day::text);
      recorded:=recorded+1;
    END IF;
  END IF;
  RETURN recorded;
END;
$$;

CREATE OR REPLACE FUNCTION public.screen_pick_rows(p_league_id uuid, p_context jsonb, p_target uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', pick.id, 'seasonYear', pick.season_year, 'round', pick.round,
    'isUsed', pick.is_used, 'originalOwnerMemberId', pick.original_owner_id, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
    'currentOwnerMemberId', pick.current_owner_id, 'currentTeamName', COALESCE(owner.team_name, 'Unknown'),
    'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) ORDER BY pick.season_year, pick.round, pick.id), '[]')
  FROM public.draft_picks pick LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    LEFT JOIN public.league_members owner ON owner.id = pick.current_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
  WHERE pick.league_id = p_league_id AND NOT pick.is_used
    AND pick.season_year BETWEEN (p_context->'season'->>'season_year')::int - 1
      AND (p_context->'season'->>'season_year')::int + (p_context->'league'->>'future_pick_years')::int - 1
    AND (p_target IS NULL OR pick.current_owner_id = p_target);
$$;
REVOKE ALL ON FUNCTION public.screen_pick_rows(uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.screen_pick_rows(uuid,jsonb,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.view_claim_rows(p_league_id uuid, p_member_id uuid, p_season_id uuid, p_is_current boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH selected AS (
    (SELECT claim.* FROM public.waiver_claims claim WHERE claim.league_id = p_league_id AND claim.member_id = p_member_id
      AND claim.league_season_id = p_season_id AND claim.status = 'pending'
      ORDER BY claim.claim_order, claim.submitted_at)
    UNION ALL
    (SELECT claim.* FROM public.waiver_claims claim WHERE claim.league_id = p_league_id AND claim.member_id = p_member_id
      AND claim.league_season_id = p_season_id AND claim.status IN ('succeeded', 'failed_priority', 'failed_roster')
      ORDER BY claim.submitted_at DESC LIMIT 20)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assetLocks', COALESCE((SELECT jsonb_agg(jsonb_build_object('assetKind', locked.asset_kind, 'assetId', locked.asset_id, 'sourceKind', locked.source_kind, 'sourceId', locked.source_id, 'reason', locked.reason)) FROM private.locked_assets(p_league_id, p_season_id, p_member_id) locked WHERE locked.source_kind='claim' AND locked.source_id=claim.id), '[]'), 'id', claim.id, 'playerId', claim.player_id,
    'clearsAt', CASE WHEN claim.status = 'pending' THEN (SELECT max(log.clears_at) FROM public.waiver_wire_log log
      WHERE log.player_id = claim.player_id AND log.league_id = p_league_id AND log.league_season_id = claim.league_season_id AND log.cleared_at IS NULL AND log.clears_at > now()) END,
    'playerName', COALESCE(player.display_name, 'Unknown'), 'playerNbaId', player.nba_id,
    'dropPlayerId', claim.drop_player_id, 'dropPlayerName', dropped.display_name, 'dropPlayerNbaId', dropped.nba_id,
    'status', claim.status, 'submittedAt', claim.submitted_at, 'processDate', claim.process_date, 'processedAt', claim.processed_at,
    'priorityAtSubmission', claim.priority_at_submission, 'bidAmount', claim.bid_amount, 'claimOrder', claim.claim_order,
    'toIr', claim.to_ir, 'toTaxi', claim.to_taxi, 'playerTeam', player.nba_team, 'playerPosition', player.position,
    'playerInjuryStatus', player.injury_status, 'playerYearsExp', player.years_exp,
    'playerCareerGames', player.career_regular_season_games, 'failureReason', claim.failure_reason)
    ORDER BY claim.status <> 'pending', CASE WHEN claim.status = 'pending' THEN claim.claim_order END,
      CASE WHEN claim.status = 'pending' THEN claim.submitted_at END, claim.submitted_at DESC, claim.id), '[]')
  FROM selected claim LEFT JOIN public.players player ON player.id = claim.player_id
    LEFT JOIN public.players dropped ON dropped.id = claim.drop_player_id
  WHERE p_is_current;
$$;
REVOKE ALL ON FUNCTION private.view_claim_rows(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.screen_transaction_state(p_league_id uuid, p_member_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('leagueSeasonId', state.league_season_id, 'weekNumber', state.week_number,
    'weeklyAddLimit', state.weekly_add_limit, 'weeklyAddCount', state.weekly_add_count, 'waiverMode', state.waiver_mode,
    'faabStartingBudget', state.faab_starting_budget, 'faabBalance', state.faab_balance, 'addLimitResetsAt', state.add_limit_resets_at,
    'addLimitMessage', state.add_limit_message, 'addLimitResetsLabel', state.add_limit_resets_label)
    FROM public.get_member_transaction_state(p_member_id, p_league_id) state;
$$;
REVOKE ALL ON FUNCTION public.screen_transaction_state(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.screen_transaction_state(uuid,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.view_picks(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  RETURN jsonb_build_object('context', context, 'picks',
    public.screen_pick_rows(p_league_id, context, (p_params->>'targetMemberId')::uuid));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_claims(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  RETURN jsonb_build_object('context', context, 'claims',
    private.view_claim_rows(p_league_id, p_member_id, (context->>'seasonId')::uuid, (context->'season'->>'is_current')::boolean));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_transaction_state(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM public.view_context(p_league_id, p_member_id, p_params);
  RETURN public.screen_transaction_state(p_league_id, p_member_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_roster(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE asset_locks jsonb; context jsonb; roster jsonb; averages jsonb; stats jsonb; slots jsonb; assignments jsonb; picks jsonb;
  target uuid := COALESCE((p_params->>'targetMemberId')::uuid, p_member_id); transaction_state jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  -- The waivers list and the deadline summary read only these four.
  IF p_params->>'section' = 'waivers' THEN
    RETURN jsonb_build_object('context', context,
      'claims', private.view_claim_rows(p_league_id, p_member_id, (context->>'seasonId')::uuid, (context->'season'->>'is_current')::boolean),
      'transactionState', public.screen_transaction_state(p_league_id, p_member_id),
      'waiverPriority', (SELECT count(*)::integer FROM public.waiver_priorities own JOIN public.waiver_priorities ahead ON ahead.league_id = own.league_id AND ahead.league_season_id = own.league_season_id AND ahead.priority <= own.priority WHERE own.league_id = p_league_id AND own.member_id = p_member_id AND own.league_season_id = (context->>'seasonId')::uuid GROUP BY own.priority));
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assetKind',asset_kind,'assetId',asset_id,
    'sourceKind',source_kind,'sourceId',source_id,'reason',reason) ORDER BY source_kind,source_id), '[]'::jsonb)
    INTO asset_locks FROM private.locked_assets(p_league_id,(context->>'seasonId')::uuid,p_member_id)
    WHERE target=p_member_id;
  IF NOT EXISTS (SELECT 1 FROM public.league_members WHERE id = target AND league_id = p_league_id) THEN
    RAISE EXCEPTION 'This roster is not available.' USING ERRCODE = '42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assetLocks', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock WHERE lock->>'assetKind'='player' AND lock->>'assetId'=p.id::text),'[]'), 'id', r.id, 'is_on_ir', r.is_on_ir, 'is_on_taxi', r.is_on_taxi,
    'taxi_start_season_year', r.taxi_start_season_year, 'acquired_via', r.acquired_via, 'players', jsonb_build_object(
      'lineupPin', (SELECT pin FROM public.lineup_player_pins WHERE league_id = p_league_id
        AND league_season_id = (context->>'seasonId')::uuid AND member_id = target AND target = p_member_id
        AND player_id = p.id AND game_date = (context->>'today')::date),
      'id', p.id, 'display_name', p.display_name, 'nba_team', p.nba_team, 'position', p.position,
      'eligible_positions', p.eligible_positions, 'injury_status', p.injury_status, 'nba_id', p.nba_id,
      'nba_draft_number', p.nba_draft_number, 'birthdate', p.birthdate, 'years_exp', p.years_exp, 'career_regular_season_games', p.career_regular_season_games))
      ORDER BY r.is_on_taxi, r.is_on_ir), '[]'),
    COALESCE(jsonb_object_agg(p.id::text, COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points))
      FILTER (WHERE COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points) IS NOT NULL), '{}'),
    COALESCE(jsonb_object_agg(p.id::text, COALESCE(average.averages, to_jsonb(source_average)))
      FILTER (WHERE COALESCE(average.averages, to_jsonb(source_average)) IS NOT NULL), '{}')
  INTO roster, averages, stats FROM public.roster_players r JOIN public.players p ON p.id = r.player_id
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = p.id
      AND average.season_year = COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = p.id
      AND source_average.season_year = COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
    LEFT JOIN LATERAL (
      SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
      WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id
        AND fantasy.player_id=p.id AND fantasy.season_year=COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
      OFFSET 0
    ) source_fantasy ON true
  WHERE r.member_id = target AND r.league_id = p_league_id AND r.league_season_id = (context->>'seasonId')::uuid;
  picks := COALESCE((SELECT jsonb_agg(jsonb_build_object('assetLocks', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock WHERE lock->>'assetKind'='pick' AND lock->>'assetId'=pick->>'id'),'[]'), 'kind', 'pick', 'pickId', pick->'id', 'seasonYear', pick->'seasonYear',
      'round', pick->'round', 'originalTeamName', pick->'originalTeamName', 'projectedSlot', pick->'projectedSlot',
      'draftSlot', pick->'draftSlot')) FROM jsonb_array_elements(
      public.screen_pick_rows(p_league_id, context, target)) pick), '[]');
  IF COALESCE((p_params->>'inventoryOnly')::boolean, false) THEN
    RETURN jsonb_build_object('roster', roster, 'picks', picks, 'avgMap', averages, 'avgStatsMap', stats);
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('slotType', slot_type, 'slotCount', slot_count)), '[]') INTO slots
    FROM public.lineup_slot_templates WHERE league_id = p_league_id;
  SELECT COALESCE(jsonb_object_agg(player_id::text, slot_type), '{}') INTO assignments FROM public.weekly_lineups
    WHERE league_id = p_league_id AND member_id = target AND league_season_id = (context->>'seasonId')::uuid
      AND game_date = COALESCE((p_params->>'date')::date, (context->>'today')::date);
  transaction_state := public.screen_transaction_state(p_league_id, p_member_id);
  RETURN jsonb_build_object('tradeLockedAssets', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock
    WHERE lock->>'sourceKind'<>'trade' OR EXISTS(SELECT 1 FROM public.trades trade
      WHERE trade.id=(lock->>'sourceId')::uuid AND trade.status='accepted')),'[]'::jsonb), 'lockedAssets', asset_locks, 'context', context, 'roster', roster,
    'picks', picks,
    'claims', private.view_claim_rows(p_league_id, p_member_id, (context->>'seasonId')::uuid, (context->'season'->>'is_current')::boolean), 'avgMap', averages, 'avgStatsMap', stats,
    'waiverPriority', (SELECT count(*)::integer FROM public.waiver_priorities own JOIN public.waiver_priorities ahead ON ahead.league_id = own.league_id AND ahead.league_season_id = own.league_season_id AND ahead.priority <= own.priority WHERE own.league_id = p_league_id AND own.member_id = p_member_id AND own.league_season_id = (context->>'seasonId')::uuid GROUP BY own.priority),
    'faabBalance', CASE WHEN context->'league'->>'waiver_mode' = 'faab' THEN transaction_state->'faabBalance' END, 'transactionState', transaction_state,
    'slotPlan', jsonb_build_object('slots', slots, 'assignments', assignments),
    'taxiExitPlayerIds', COALESCE((SELECT jsonb_agg(player_id ORDER BY player_id) FROM public.league_member_taxi_exits
      WHERE member_id = target AND league_id = p_league_id), '[]'));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_claim_editor(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; roster jsonb; ownership jsonb; waivers jsonb; v_player public.players%ROWTYPE; player_json jsonb;
  v_season_id uuid; v_is_current boolean;
BEGIN
  -- view_roster authorizes the reader and returns the context this screen needs.
  roster := public.view_roster(p_league_id, p_member_id, p_params - 'targetMemberId' - 'inventoryOnly' - 'section');
  context := roster->'context';
  IF p_params->>'playerId' IS NULL THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_player FROM public.players WHERE id = (p_params->>'playerId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not found.' USING ERRCODE = 'P0002'; END IF;
  v_season_id := (context->>'seasonId')::uuid;
  v_is_current := (context->'season'->>'is_current')::boolean;
  SELECT jsonb_set(roster, '{roster}', COALESCE(jsonb_agg(row_data || jsonb_build_object('assetLocks',
    COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(row_data->'assetLocks') lock
      WHERE lock->>'sourceKind'<>'claim' OR lock->>'sourceId' IS DISTINCT FROM p_params->>'claimId'), '[]'::jsonb))), '[]'::jsonb))
    INTO roster FROM jsonb_array_elements(roster->'roster') row_data;
  SELECT COALESCE(jsonb_object_agg(r.player_id::text, jsonb_build_object('teamName', COALESCE(m.team_name, 'Team'),
    'memberId', r.member_id, 'isOnIR', r.is_on_ir, 'isOnTaxi', r.is_on_taxi)), '{}') INTO ownership
    FROM public.roster_players r JOIN public.league_members m ON m.id = r.member_id
    WHERE r.league_id = p_league_id AND r.league_season_id = v_season_id;
  SELECT COALESCE(jsonb_object_agg(player_id::text, clears_at), '{}') INTO waivers FROM (
    SELECT player_id, max(clears_at) AS clears_at FROM public.waiver_wire_log WHERE league_id = p_league_id
      AND league_season_id = v_season_id AND cleared_at IS NULL AND clears_at > now()
      AND v_is_current GROUP BY player_id) logs;
  player_json := to_jsonb(v_player) || jsonb_build_object(
    'display_name', COALESCE(v_player.display_name, concat_ws(' ', v_player.first_name, v_player.last_name)),
    'five_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id = v_player.id
      AND ranking.source = 'hashtagbasketball.com' ORDER BY ranking.fetched_at DESC, ranking.source_rank, ranking.id LIMIT 1),
    'three_year_points', (SELECT ranking.points FROM public.dynasty_rankings ranking WHERE ranking.player_id = v_player.id
      AND ranking.source = 'hashtagbasketball.com/points-3' ORDER BY ranking.fetched_at DESC, ranking.source_rank, ranking.id LIMIT 1));
  RETURN jsonb_build_object('context', context, 'player', player_json, 'roster', roster->'roster',
    'claims', roster->'claims', 'transactionState', roster->'transactionState', 'waiverPriority', roster->'waiverPriority',
    'waiverClearsAt', waivers, 'ownedMap', ownership, 'slotPlan', roster->'slotPlan',
    'priority', roster->'waiverPriority', 'clearsAt', waivers->(p_params->>'playerId'),
    'taxiExitIds', roster->'taxiExitPlayerIds', 'members', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id', member.id, 'user_id', member.user_id, 'team_name', member.team_name, 'role', member.role))
      FROM public.league_members member WHERE member.league_id = p_league_id), '[]'));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_trade_details(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; trade public.trades%ROWTYPE; participants jsonb; items jsonb; estimate jsonb; unavailable text; result jsonb; analysis_context jsonb;
  teams integer; inventory jsonb;
BEGIN
  SELECT * INTO trade FROM public.trades WHERE id = (p_params->>'tradeId')::uuid AND league_id = p_league_id;
  -- The full screen needs the reader's roster, whose read authorizes them and carries the context.
  IF trade.id IS NOT NULL AND NOT COALESCE((p_params->>'cardOnly')::boolean, false) THEN
    inventory := public.view_roster(p_league_id, p_member_id, p_params - 'targetMemberId' - 'inventoryOnly' - 'section');
    context := inventory->'context';
  ELSE
    context := public.view_context(p_league_id, p_member_id, p_params);
  END IF;
  IF trade.id IS NULL THEN RETURN jsonb_build_object('context', context, 'trade', NULL, 'analysis', NULL); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId', participant.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'),
    'sortOrder', participant.sort_order, 'isInitiator', participant.is_initiator, 'acceptedAt', participant.accepted_at,
    'dropPlayerIds', participant.drop_player_ids, 'rosterMoves', participant.roster_moves)
    ORDER BY participant.sort_order, member.team_name, participant.member_id), '[]')
  INTO participants FROM public.trade_participants participant LEFT JOIN public.league_members member ON member.id = participant.member_id
    WHERE participant.trade_id = trade.id;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id = p_league_id;
  WITH pick_values AS MATERIALIZED (
    SELECT value.* FROM public.get_dynasty_pick_values(p_league_id) value
    WHERE EXISTS(SELECT 1 FROM public.trade_items item WHERE item.trade_id = trade.id AND item.pick_id IS NOT NULL)
  )
  SELECT COALESCE(jsonb_agg(CASE WHEN item.player_id IS NOT NULL THEN jsonb_build_object('kind', 'player',
      'tradeValue', (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1),
      'playerId', player.id, 'playerName', COALESCE(player.display_name, 'Unknown'), 'position', player.position,
      'eligiblePositions', player.eligible_positions, 'nbaTeam', player.nba_team, 'nbaId', player.nba_id,
      'injuryStatus', player.injury_status, 'yearsExp', player.years_exp, 'nbaDraftNumber', player.nba_draft_number,
      'careerGames', player.career_regular_season_games, 'toTaxi', item.to_taxi, 'toIR', item.to_ir,
      'fromTaxi', EXISTS (SELECT 1 FROM public.roster_players r WHERE r.player_id = player.id AND r.member_id = item.from_member_id
        AND r.league_season_id = trade.league_season_id AND r.is_on_taxi),
      'avgFantasyPoints', COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points),
      'avgMinutesPlayed', COALESCE(average.averages->'avg_minutes_played', to_jsonb(source_average.avg_minutes_played)))
    WHEN item.pick_id IS NOT NULL THEN jsonb_build_object('kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year,
      -- A set draft slot outranks a price made from slot odds before the order was set. Its tier and the bands' year
      -- follow the pricing job (get_pick_prediction_inputs): thirds of the league's teams, the nearest year with bands.
      'tradeValue', COALESCE(CASE WHEN slot.pick_in_round IS NULL THEN pick.predicted_trade_value END,(SELECT value.trade_value FROM pick_values value
        WHERE value.round=pick.round AND value.draft_year=(SELECT band.draft_year FROM pick_values band WHERE band.round=pick.round
          ORDER BY abs(band.draft_year-(pick.season_year)),band.draft_year LIMIT 1) AND value.tier=CASE
          WHEN slot.pick_in_round IS NULL THEN 'mid'
          WHEN slot.pick_in_round<=ceil(teams/3.0) THEN 'early'
          WHEN slot.pick_in_round<=ceil(teams*2/3.0) THEN 'mid'
          ELSE 'late' END)),
      'round', pick.round, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
      'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round)
    ELSE jsonb_build_object('kind', 'faab', 'amount', item.faab_amount) END
    || jsonb_build_object('fromMemberId', item.from_member_id, 'toMemberId', item.to_member_id) ORDER BY item.id), '[]')
  INTO items FROM public.trade_items item LEFT JOIN public.players player ON player.id = item.player_id
    LEFT JOIN public.draft_picks pick ON pick.id = item.pick_id LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = item.player_id
      AND average.season_year = public.current_season_year_et()
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = item.player_id
      AND source_average.season_year = public.current_season_year_et()
    LEFT JOIN public.v_player_avg_fantasy_points source_fantasy ON average.player_id IS NULL AND source_fantasy.league_id = p_league_id
      AND source_fantasy.player_id = item.player_id AND source_fantasy.season_year = public.current_season_year_et()
    WHERE item.trade_id = trade.id;
  SELECT CASE WHEN quote.id IS NOT NULL OR cached.trade_id IS NOT NULL THEN jsonb_build_object('quoteId', quote.id,
    'modelVersion',COALESCE(cached.revaluation->>'modelVersion',quote.model_version),
    'inputVersion',COALESCE(cached.revaluation->>'inputVersion',quote.input_version),
    'createdAt',COALESCE(cached.revaluation->>'createdAt',quote.created_at::text),
    'teams',COALESCE(cached.revaluation->'analysis'->'teams',quote.analysis->'teams'),
    'assets',COALESCE(cached.revaluation->'analysis'->'assets',quote.analysis->'assets')) END,
    recorded.unavailable_reason INTO estimate, unavailable FROM public.trade_estimates recorded
    LEFT JOIN public.trade_estimate_quotes quote ON quote.id = recorded.quote_id
    LEFT JOIN public.trade_value_cache cached ON cached.trade_id=trade.id AND cached.revaluation->>'modelVersion'='onenumber-trade-curve-v6'
    WHERE recorded.trade_id = trade.id;
  result := jsonb_build_object('id', trade.id, 'status', trade.status, 'completionFailureReason', trade.completion_failure_reason,
    'proposedAt', trade.proposed_at, 'acceptedAt', trade.accepted_at, 'vetoWindowExpiresAt', trade.veto_window_expires_at,
    'completedAt', trade.completed_at, 'vetoedAt', trade.vetoed_at, 'expiresAt', trade.expires_at, 'notes', trade.notes,
    'proposerMemberId', trade.proposer_member_id, 'proposerTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.proposer_member_id), 'Unknown'),
    'recipientMemberId', trade.recipient_member_id, 'recipientTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.recipient_member_id), 'Unknown'),
    'isMultiTeam', trade.is_multi_team, 'participants', participants, 'parentTradeId', trade.parent_trade_id,
    'counteredFromTradeId', trade.countered_from_trade_id, 'editedFromTradeId', trade.edited_from_trade_id, 'replacedByTradeId', trade.replaced_by_trade_id,
    'version', trade.version, 'proposerFaabAmount', trade.proposer_faab_amount, 'recipientFaabAmount', trade.recipient_faab_amount,
    'myVetoed', EXISTS (SELECT 1 FROM public.trade_vetos WHERE trade_id = trade.id AND member_id = p_member_id),
    'routedItems', items, 'estimate', estimate, 'estimateUnavailable', unavailable);
  IF COALESCE((p_params->>'cardOnly')::boolean, false) THEN
    RETURN jsonb_build_object('trade', result);
  END IF;
  analysis_context := public.view_context(p_league_id, p_member_id, jsonb_build_object('seasonId', trade.league_season_id,'tradeId',trade.id,'skipShared',true));
  RETURN jsonb_build_object('context', context, 'trade', result,
    'roster', inventory->'roster',
    'savedQuote', (SELECT jsonb_build_object('id', q.id, 'analysis', q.analysis, 'modelVersion', q.model_version, 'inputVersion', q.input_version, 'createdAt', q.created_at, 'expiresAt', q.expires_at, 'seasonYear', q.inputs->'seasonYear') FROM public.trade_estimates e JOIN public.trade_estimate_quotes q ON q.id = e.quote_id WHERE e.trade_id = trade.id),
    'rosterPreview', CASE WHEN COALESCE((p_params->>'includeRosterPreview')::boolean, true)
      THEN public.view_trade_preview(p_league_id, p_member_id, p_params || jsonb_build_object('skipShared', true)) END,
    'analysis', (SELECT revaluation FROM public.trade_value_cache WHERE trade_id = trade.id),
    'analysisStale', COALESCE((analysis_context->>'tradeAnalysisStale')::boolean,true));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_trade_block(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; items jsonb; roster jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', item.id, 'memberId', item.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'),
    'note', item.note, 'updatedAt', item.updated_at, 'rosterLocation', CASE WHEN roster.id IS NOT NULL THEN
      CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END END,
    'asset', CASE WHEN player.id IS NOT NULL THEN jsonb_build_object('kind', 'player', 'playerId', player.id,
      'tradeValue', (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1),
      'playerName', COALESCE(player.display_name, 'Unknown'), 'position', player.position, 'eligiblePositions', player.eligible_positions,
      'nbaTeam', player.nba_team, 'nbaId', player.nba_id, 'injuryStatus', player.injury_status,
      'yearsExp', player.years_exp, 'nbaDraftNumber', player.nba_draft_number, 'careerGames', player.career_regular_season_games,
      'avgFantasyPoints', COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points),
      'avgMinutesPlayed', COALESCE(average.averages->'avg_minutes_played', to_jsonb(source_average.avg_minutes_played)))
    ELSE jsonb_build_object('kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year,
      'round', pick.round, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
      'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) END) ORDER BY item.updated_at DESC, item.id), '[]')
  INTO items FROM public.trade_block_items item JOIN public.league_members member ON member.id = item.member_id
    LEFT JOIN public.players player ON player.id = item.player_id LEFT JOIN public.draft_picks pick ON pick.id = item.pick_id
    LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    LEFT JOIN public.roster_players roster ON roster.player_id = item.player_id AND roster.member_id = item.member_id
      AND roster.league_season_id = (context->>'seasonId')::uuid
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = item.player_id
      AND average.season_year = public.current_season_year_et()
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = item.player_id
      AND source_average.season_year = public.current_season_year_et()
    LEFT JOIN LATERAL (
      SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
      WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id
        AND fantasy.player_id=item.player_id AND fantasy.season_year=public.current_season_year_et()
      OFFSET 0
    ) source_fantasy ON true
  WHERE item.league_id = p_league_id AND (context->'season'->>'is_current')::boolean AND (player.id IS NOT NULL OR pick.id IS NOT NULL);
  IF COALESCE((p_params->>'blockOnly')::boolean, false) THEN
    RETURN jsonb_build_object('block', items);
  END IF;
  roster := public.view_roster(p_league_id, p_member_id, (p_params - 'targetMemberId') || jsonb_build_object('inventoryOnly', true));
  -- Deployed clients recognize this view by its 'block' key; the entries themselves are in 'items'.
  RETURN jsonb_build_object('context', context, 'items', items, 'block', '[]'::jsonb, 'roster', (SELECT COALESCE(jsonb_agg(entry || jsonb_build_object('tradeValue',
      (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=(entry->'players'->>'id')::uuid
        AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1)) ORDER BY ordinal), '[]'::jsonb)
      FROM jsonb_array_elements(roster->'roster') WITH ORDINALITY row(entry,ordinal)), 'picks', roster->'picks',
    'avgMap', roster->'avgMap', 'avgStatsMap', roster->'avgStatsMap');
END;
$$;

CREATE OR REPLACE FUNCTION public.view_league_history(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; seasons jsonb; trades jsonb; trade_counts jsonb; trade_seasons jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  WITH completed AS (
    SELECT season.*, final.winner_member_id AS champion_id,
      CASE WHEN final.winner_member_id = final.home_member_id THEN final.away_member_id ELSE final.home_member_id END AS runner_up_id
    FROM public.league_seasons season
    CROSS JOIN LATERAL (
      SELECT matchup.* FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type = 'playoff_final'
        AND matchup.is_finalized AND NOT matchup.is_voided AND matchup.winner_member_id IS NOT NULL
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) final
    WHERE season.league_id = p_league_id
  ), records AS (
    SELECT season.id AS season_id, participant.member_id, COALESCE(member.team_name, 'Team') AS team_name,
      COALESCE(saved.wins, 0) AS wins, COALESCE(saved.losses, 0) AS losses, COALESCE(saved.ties, 0) AS ties,
      COALESCE(saved.points_for, 0) AS points_for, COALESCE(saved.points_against, 0) AS points_against,
      COALESCE(saved.max_possible_points, 0) AS max_points,
      array_position(COALESCE(season.playoff_bracket_seed_ids, season.playoff_seed_member_ids), participant.member_id) AS seed,
      season.champion_id, season.runner_up_id, cardinality(season.playoff_round_weeks) AS round_count, playoff.matchup_type AS playoff_type, playoff.playoff_round
    FROM completed season
    CROSS JOIN LATERAL (
      SELECT standing.member_id FROM public.standings standing WHERE standing.league_season_id = season.id
      UNION SELECT matchup.home_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
      UNION SELECT matchup.away_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
    ) participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    LEFT JOIN LATERAL (
      SELECT standing.* FROM public.standings standing
      WHERE standing.league_season_id = season.id AND standing.member_id = participant.member_id
      ORDER BY standing.week_number DESC LIMIT 1
    ) saved ON true
    LEFT JOIN LATERAL (
      SELECT matchup.matchup_type, COALESCE(matchup.playoff_round,
        CASE matchup.matchup_type WHEN 'playoff_final' THEN 3 WHEN 'playoff_semifinal' THEN 2 ELSE 1 END) AS playoff_round
      FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type <> 'regular_season'
        AND matchup.is_finalized AND NOT matchup.is_voided AND participant.member_id IN (matchup.home_member_id, matchup.away_member_id)
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) playoff ON true
  ), regular_ranked AS (
    SELECT records.*, row_number() OVER (PARTITION BY season_id ORDER BY
      (wins + 0.5 * ties) / GREATEST(wins + losses + ties, 1) DESC,
      points_for / GREATEST(wins + losses + ties, 1) DESC, max_points DESC, points_against,
      seed NULLS LAST, team_name COLLATE "en-US-x-icu", member_id) AS regular_rank
    FROM records
  ), ranked AS (
    SELECT regular_ranked.*, row_number() OVER (PARTITION BY season_id ORDER BY
      CASE member_id WHEN champion_id THEN 0 WHEN runner_up_id THEN 1 ELSE 2 END,
      playoff_round DESC NULLS LAST, regular_rank) AS final_rank
    FROM regular_ranked
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year,
    'champion', jsonb_build_object('memberId', season.champion_id, 'teamName', COALESCE(champion.team_name, 'Team')),
    'standings', (SELECT jsonb_agg(jsonb_build_object(
      'memberId', team.member_id, 'teamName', team.team_name, 'finalRank', team.final_rank,
      'regularSeasonRank', team.regular_rank, 'wins', team.wins, 'losses', team.losses, 'ties', team.ties,
      'pointsFor', team.points_for, 'pointsAgainst', team.points_against,
      'playoffResult', CASE team.member_id WHEN season.champion_id THEN 'Champion' WHEN season.runner_up_id THEN 'Runner-up'
        ELSE CASE team.playoff_type WHEN 'playoff_semifinal' THEN 'Semifinal' WHEN 'playoff_quarterfinal' THEN
          CASE WHEN team.round_count IS NULL OR team.playoff_round = team.round_count - 2 THEN 'Quarterfinal' ELSE 'Round ' || team.playoff_round END
          ELSE CASE WHEN team.playoff_round IS NULL THEN 'Did not qualify' ELSE 'Round ' || team.playoff_round END END END
    ) ORDER BY team.final_rank) FROM ranked team WHERE team.season_id = season.id),
    'stats', jsonb_build_object('teams', (SELECT count(*) FROM ranked team WHERE team.season_id = season.id),
      'games', (SELECT count(*) FROM public.matchups matchup WHERE matchup.league_season_id = season.id
        AND matchup.matchup_type = 'regular_season' AND matchup.is_finalized AND NOT matchup.is_voided),
      'pointsFor', (SELECT COALESCE(sum(team.points_for), 0) FROM ranked team WHERE team.season_id = season.id))
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  INTO seasons FROM completed season LEFT JOIN public.league_members champion ON champion.id = season.champion_id;

  WITH completed AS (
    -- The newest 200 of each season are listed; the counts below still cover every trade.
    SELECT ranked.id, ranked.completed_at, ranked.league_season_id
    FROM (
      SELECT trade.id, trade.completed_at, trade.league_season_id,
        row_number() OVER (PARTITION BY trade.league_season_id ORDER BY trade.completed_at DESC, trade.id DESC) AS position
      FROM public.trades trade
      WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
    ) ranked
    WHERE ranked.position <= 200
  ), participant_ids AS (
    SELECT participant.trade_id, participant.member_id, COALESCE(participant.sort_order, 100) AS sort_order
    FROM completed trade
    JOIN public.trade_participants participant ON participant.trade_id = trade.id AND participant.league_id = p_league_id
  ), participants AS (
    SELECT participant.trade_id, participant.member_id, min(participant.sort_order) AS sort_order
    FROM participant_ids participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    GROUP BY participant.trade_id, participant.member_id
  ), assets AS (
    SELECT item.trade_id, item.to_member_id, 'player'::text AS kind, COALESCE(min(player.display_name), 'Player') AS label,
      '{}'::jsonb AS pick
    FROM public.trade_items item
    JOIN completed trade ON trade.id = item.trade_id
    JOIN public.players player ON player.id = item.player_id
    WHERE item.league_id = p_league_id AND item.player_id IS NOT NULL
    GROUP BY item.trade_id, item.to_member_id, item.player_id
    UNION ALL
    SELECT item.trade_id, item.to_member_id, 'pick',
      min(pick.season_year || ' Round ' || pick.round || ' (orig. ' || COALESCE(owner.team_name, 'Team') || ')'),
      jsonb_build_object('seasonYear', min(pick.season_year), 'round', min(pick.round),
        'originalTeamName', min(COALESCE(owner.team_name, 'Team')), 'projectedSlot', min(pick.projected_slot),
        'draftSlot', min(slot.pick_in_round))
    FROM public.trade_items item
    JOIN completed trade ON trade.id = item.trade_id
    JOIN public.draft_picks pick ON pick.id = item.pick_id AND pick.league_id = p_league_id
    LEFT JOIN public.league_members owner ON owner.id = pick.original_owner_id AND owner.league_id = p_league_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    WHERE item.league_id = p_league_id AND item.pick_id IS NOT NULL
    GROUP BY item.trade_id, item.to_member_id, item.pick_id
    UNION ALL
    SELECT item.trade_id, item.to_member_id, 'faab', '$' || item.faab_amount || ' FAAB', '{}'::jsonb
    FROM public.trade_items item
    JOIN completed trade ON trade.id = item.trade_id
    WHERE item.league_id = p_league_id AND item.faab_amount > 0
    GROUP BY item.trade_id, item.to_member_id, item.faab_amount
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', trade.id, 'seasonId', trade.league_season_id, 'completedAt', trade.completed_at,
    'participants', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'memberId', roster.member_id, 'teamName', COALESCE(member.team_name, 'Team'),
      'received', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', asset.kind, 'label', asset.label) || asset.pick ORDER BY asset.label)
        FROM assets asset WHERE asset.trade_id = trade.id AND asset.to_member_id = roster.member_id), '[]'::jsonb))
      ORDER BY roster.sort_order, COALESCE(member.team_name, 'Team') COLLATE "en-US-x-icu", roster.member_id)
      FROM participants roster
      JOIN public.league_members member ON member.id = roster.member_id
      WHERE roster.trade_id = trade.id), '[]'::jsonb)
  ) ORDER BY trade.completed_at DESC, trade.id DESC), '[]'::jsonb)
  INTO trades FROM completed trade;

  WITH completed AS (
    SELECT trade.id, trade.league_season_id
    FROM public.trades trade
    WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
  ), counted AS (
    SELECT trade.league_season_id AS season_id, count(*) AS trade_count
    FROM completed trade
    GROUP BY trade.league_season_id
  ), unattributed AS (
    SELECT trade.league_season_id AS season_id, count(*) AS trade_count
    FROM completed trade
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.trade_participants participant
      JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
      WHERE participant.trade_id = trade.id AND participant.league_id = p_league_id
    )
    GROUP BY trade.league_season_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year, 'isCurrent', season.is_current,
    'count', COALESCE(counted.trade_count, 0),
    'withoutManagers', COALESCE(unattributed.trade_count, 0)
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  INTO trade_seasons
  FROM public.league_seasons season
  LEFT JOIN counted ON counted.season_id = season.id
  LEFT JOIN unattributed ON unattributed.season_id = season.id
  WHERE season.league_id = p_league_id;

  WITH completed AS (
    SELECT trade.id, trade.league_season_id
    FROM public.trades trade
    WHERE trade.league_id = p_league_id AND trade.status = 'completed' AND trade.completed_at IS NOT NULL
  ), participant_ids AS (
    SELECT DISTINCT participant.trade_id, participant.member_id
    FROM completed trade
    JOIN public.trade_participants participant ON participant.trade_id = trade.id AND participant.league_id = p_league_id
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
  ), counted AS (
    SELECT participant.member_id, count(*) AS trade_count
    FROM participant_ids participant
    GROUP BY participant.member_id
  ), season_counts AS (
    SELECT participant.member_id, trade.league_season_id AS season_id, count(*) AS trade_count
    FROM participant_ids participant
    JOIN completed trade ON trade.id = participant.trade_id
    GROUP BY participant.member_id, trade.league_season_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'memberId', member.id, 'teamName', COALESCE(member.team_name, 'Team'),
    'count', COALESCE(counted.trade_count, 0),
    'seasonCounts', (SELECT COALESCE(jsonb_object_agg(season.id::text, COALESCE(per_season.trade_count, 0) ORDER BY season.season_year DESC, season.id), '{}'::jsonb)
      FROM public.league_seasons season
      LEFT JOIN season_counts per_season ON per_season.season_id = season.id AND per_season.member_id = member.id
      WHERE season.league_id = p_league_id)
  ) ORDER BY COALESCE(counted.trade_count, 0) DESC, COALESCE(member.team_name, 'Team') COLLATE "en-US-x-icu", member.id), '[]'::jsonb)
  INTO trade_counts
  FROM public.league_members member
  LEFT JOIN counted ON counted.member_id = member.id
  WHERE member.league_id = p_league_id;

  RETURN jsonb_build_object('context', context, 'seasons', seasons, 'tradeSeasons', trade_seasons, 'trades', trades, 'tradeCounts', trade_counts);
END;
$$;

DROP FUNCTION public.get_dynasty_forecast_inputs(uuid,uuid,integer,uuid[],text,integer,integer);
CREATE OR REPLACE FUNCTION public.get_dynasty_forecast_inputs(
  p_league_id uuid,
  p_member_id uuid,
  p_season_year int DEFAULT public.current_season_year_et(),
  p_player_ids uuid[] DEFAULT NULL,
  p_query text DEFAULT '',
  p_limit int DEFAULT 600,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  player_id uuid,
  display_name text,
  nba_team text,
  "position" text,
  eligible_positions text[],
  injury_status text,
  years_exp int,
  headshot_url text,
  nba_id text,
  dynasty_ranking_id uuid,
  five_year_rank int,
  three_year_rank int,
  rookie_rank int,
  rank_change int,
  age numeric,
  ranking_source text,
  ranking_fetched_at timestamptz,
  games_played numeric,
  avg_points numeric,
  avg_rebounds numeric,
  avg_assists numeric,
  avg_steals numeric,
  avg_blocks numeric,
  avg_three_pointers_made numeric,
  avg_turnovers numeric,
  avg_field_goals_made numeric,
  avg_field_goals_attempted numeric,
  avg_free_throws_made numeric,
  avg_free_throws_attempted numeric,
  avg_fantasy_points numeric,
  projection_fantasy_points numeric,
  projection_fetched_at timestamptz,
  projection_source text,
  trade_value numeric,
  career_regular_season_games int
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
WITH authorized AS (
  SELECT 1
    FROM public.league_members AS own_member
   WHERE own_member.id = p_member_id
     AND own_member.league_id = p_league_id
     AND own_member.user_id = (SELECT auth.uid())
),
candidate_ids AS (
  SELECT ranking.player_id, min(ranking.source_rank) AS sort_rank
    FROM authorized
    JOIN public.dynasty_rankings AS ranking
      ON ranking.source IN (
        'hashtagbasketball.com',
        'hashtagbasketball.com/points-3',
        'hashtagbasketball.com/rookie'
      )
     AND ranking.player_id IS NOT NULL
   WHERE p_player_ids IS NULL
   GROUP BY ranking.player_id
  UNION ALL
  SELECT requested.player_id, NULL::int
    FROM authorized
    CROSS JOIN LATERAL (
      SELECT DISTINCT player_id
        FROM unnest(p_player_ids) AS ids(player_id)
    ) AS requested
   WHERE p_player_ids IS NOT NULL
),
candidate_players AS MATERIALIZED (
  SELECT player.id, player.display_name, player.first_name, player.last_name,
    player.nba_team, player.position, player.eligible_positions, player.injury_status,
    player.years_exp, player.headshot_url, player.nba_id, player.career_regular_season_games, candidate.sort_rank
  FROM candidate_ids AS candidate
  JOIN public.players AS player ON player.id = candidate.player_id
  WHERE COALESCE(trim(p_query), '') = ''
     OR player.display_name ILIKE '%' || trim(p_query) || '%'
),
latest_rankings AS MATERIALIZED (
  SELECT DISTINCT ON (ranking.player_id, ranking.source)
    ranking.player_id, ranking.id, ranking.source_rank, ranking.rank_change,
    ranking.age, ranking.source, ranking.fetched_at, ranking.trade_value
  FROM candidate_players AS player
  JOIN public.dynasty_rankings AS ranking ON ranking.player_id = player.id
  WHERE ranking.source IN ('hashtagbasketball.com', 'hashtagbasketball.com/points-3', 'hashtagbasketball.com/rookie')
  ORDER BY ranking.player_id, ranking.source, ranking.fetched_at DESC, ranking.source_rank, ranking.id
),
bounded_players AS (
  SELECT
    player.id,
    COALESCE(player.display_name, concat_ws(' ', player.first_name, player.last_name)) AS display_name,
    player.nba_team,
    player.position::text AS "position",
    ARRAY(SELECT pos::text FROM unnest(player.eligible_positions) AS pos) AS eligible_positions,
    player.injury_status,
    player.years_exp,
    player.headshot_url,
    player.nba_id,
    five_year.id AS dynasty_ranking_id,
    five_year.source_rank AS five_year_rank,
    three_year.source_rank AS three_year_rank,
    rookie.source_rank AS rookie_rank,
    five_year.rank_change,
    five_year.age,
    five_year.source AS ranking_source,
    five_year.fetched_at AS ranking_fetched_at,
    five_year.trade_value,
    player.career_regular_season_games
  FROM candidate_players AS player
  LEFT JOIN latest_rankings AS five_year
    ON five_year.player_id = player.id AND five_year.source = 'hashtagbasketball.com'
  LEFT JOIN latest_rankings AS three_year
    ON three_year.player_id = player.id AND three_year.source = 'hashtagbasketball.com/points-3'
  LEFT JOIN latest_rankings AS rookie
    ON rookie.player_id = player.id AND rookie.source = 'hashtagbasketball.com/rookie'
  ORDER BY player.sort_rank NULLS LAST, player.display_name, player.id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 600), 1), 1000)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0)
),
bounded_ids AS (
  SELECT array_agg(id ORDER BY id) AS player_ids
    FROM bounded_players
),
projections AS (
  SELECT projection.*
    FROM bounded_ids AS ids
    CROSS JOIN LATERAL public.get_league_projection_rows(
      p_league_id,
      p_season_year,
      (timezone('America/New_York', now()))::date,
      'today',
      ids.player_ids,
      1000,
      0
    ) AS projection
   WHERE ids.player_ids IS NOT NULL
),
fantasy_averages AS MATERIALIZED (
  SELECT player_id, avg_fantasy_points
    FROM public.v_player_avg_fantasy_points
   WHERE league_id = p_league_id
     AND season_year = p_season_year
)
SELECT
  player.id,
  player.display_name,
  player.nba_team,
  player.position,
  player.eligible_positions,
  player.injury_status,
  player.years_exp,
  player.headshot_url,
  player.nba_id,
  player.dynasty_ranking_id,
  player.five_year_rank,
  player.three_year_rank,
  player.rookie_rank,
  player.rank_change,
  player.age,
  player.ranking_source,
  player.ranking_fetched_at,
  average.games_played,
  average.avg_points,
  average.avg_rebounds,
  average.avg_assists,
  average.avg_steals,
  average.avg_blocks,
  average.avg_three_pointers_made,
  average.avg_turnovers,
  average.avg_field_goals_made,
  average.avg_field_goals_attempted,
  average.avg_free_throws_made,
  average.avg_free_throws_attempted,
  fantasy.avg_fantasy_points,
  projection.projection_fantasy_points,
  projection.projection_fetched_at,
  projection.projection_source,
  player.trade_value,
  player.career_regular_season_games
FROM bounded_players AS player
LEFT JOIN public.mv_player_season_averages AS average
  ON average.player_id = player.id
 AND average.season_year = p_season_year
LEFT JOIN fantasy_averages AS fantasy
  ON fantasy.player_id = player.id
LEFT JOIN projections AS projection ON projection.player_id = player.id
ORDER BY player.five_year_rank NULLS LAST, player.display_name, player.id;
$$;
REVOKE ALL ON FUNCTION public.get_dynasty_forecast_inputs(uuid,uuid,integer,uuid[],text,integer,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_dynasty_forecast_inputs(uuid,uuid,integer,uuid[],text,integer,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_player_compare_coverage(p_season_years int[])
RETURNS TABLE (season_year int, first_recorded date, last_recorded date, recorded_games int, scheduled_games int)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT game.season_year,
    min(game.game_date) FILTER (WHERE game.status = 'Final'),
    max(game.game_date) FILTER (WHERE game.status = 'Final'),
    (count(*) FILTER (WHERE game.status = 'Final'))::int,
    count(*)::int
  FROM public.nba_games game
  WHERE game.season_year = ANY(p_season_years) AND game.nba_game_id LIKE '002%'
  GROUP BY game.season_year;
$$;
REVOKE ALL ON FUNCTION public.get_player_compare_coverage(integer[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_player_compare_coverage(integer[]) TO authenticated, service_role;

COMMIT;
