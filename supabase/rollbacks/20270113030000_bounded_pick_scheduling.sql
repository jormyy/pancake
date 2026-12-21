BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';

-- Consolidate only unfinished current-publication work into one resumable legacy publication. Completed, dead
-- and superseded records and unrelated historical rows are left untouched.
CREATE TEMP TABLE pick_rollback_state ON COMMIT DROP AS
SELECT state.content_sha256 AS source_version,
  COALESCE(to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),'') AS generation,
  (EXISTS(SELECT 1 FROM private.work_items item
      WHERE item.kind='pick-predictions'
        AND item.status IN ('pending','running','failed')
        AND item.payload->>'sourceVersion'=state.content_sha256
        AND COALESCE(item.payload->>'generation','')=
          COALESCE(to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),'')
        AND COALESCE(item.payload->>'generation','')<>'')
    OR EXISTS(SELECT 1 FROM private.pick_refresh_runs run
      WHERE run.path='source' AND run.revision=state.content_sha256
        AND run.generation=COALESCE(to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),'')
        AND run.completed_at IS NULL AND run.rearmed_at IS NULL)) AS needs_root
FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256 IS NOT NULL;
-- Retire only active current-generation new-path units; historical/superseded rows stay as records.
UPDATE private.work_items item SET status='dead',completed_at=COALESCE(item.completed_at,now()),
  lease_token=NULL,lease_until=NULL,invocation_key=NULL,
  last_error='Current-generation source unit consolidated during scheduler rollback'
FROM pick_rollback_state state
WHERE item.status IN ('pending','running','failed')
  AND ((item.kind IN ('pick-predictions','pick-source-completion')
      AND item.payload->>'sourceVersion'=state.source_version
      AND COALESCE(item.payload->>'generation','')=state.generation
      AND (item.kind='pick-source-completion' OR COALESCE(item.payload->>'generation','')<>''))
    OR (state.needs_root AND item.kind='trade-revaluation-scan'
      AND item.payload->>'sourcePublication'='true'
      AND item.payload->>'sourceVersion'=state.source_version
      AND COALESCE(item.payload->>'generation','')=state.generation));
UPDATE private.work_kinds SET retired_at=now() WHERE kind='pick-source-completion' AND retired_at IS NULL;
-- Reuse any active legacy root or revive the rollback root instead of inserting a conflicting duplicate.
UPDATE private.work_items existing SET status='pending',completed_at=NULL,due_at=now(),lease_token=NULL,lease_until=NULL,
  invocation_key=NULL,attempts=0,last_error=NULL,payload=jsonb_build_object('sourceVersion',state.source_version)
FROM pick_rollback_state state
WHERE state.needs_root AND existing.kind='pick-predictions' AND existing.league_id IS NULL
  AND existing.key='rollback-source:'||state.source_version||':'||state.generation
  AND existing.status='dead'
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='pick-predictions' AND active.league_id IS NULL
    AND active.status IN ('pending','running','failed') AND active.payload->>'sourceVersion'=state.source_version
    AND COALESCE(active.payload->>'generation','')='');
INSERT INTO private.work_items(kind,key,payload,league_id,due_at)
SELECT 'pick-predictions','rollback-source:'||state.source_version||':'||state.generation,
  jsonb_build_object('sourceVersion',state.source_version),NULL,now()
FROM pick_rollback_state state
WHERE state.needs_root
  AND NOT EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind='pick-predictions' AND existing.league_id IS NULL
    AND existing.status IN ('pending','running','failed')
    AND existing.payload->>'sourceVersion'=state.source_version
    AND COALESCE(existing.payload->>'generation','')='')
  AND NOT EXISTS(SELECT 1 FROM private.work_items same WHERE same.kind='pick-predictions'
    AND same.key='rollback-source:'||state.source_version||':'||state.generation)
ON CONFLICT DO NOTHING;
-- When picks already released (rearmed) but downstream scan pages remain, consolidate every ordinary and
-- publication tail for each affected season into one legacy scan.
CREATE TEMP TABLE pick_rollback_scans ON COMMIT DROP AS
WITH publication_seasons AS (
  SELECT DISTINCT item.payload->>'seasonId' AS season_id
  FROM private.work_items item CROSS JOIN pick_rollback_state state
  WHERE NOT state.needs_root AND item.kind='trade-revaluation-scan'
    AND item.status IN ('pending','running','failed')
    AND item.payload->>'sourcePublication'='true'
    AND item.payload->>'sourceVersion'=state.source_version
    AND COALESCE(item.payload->>'generation','')=state.generation
)
SELECT item.id,item.payload->>'seasonId' AS season_id,
  row_number() OVER (PARTITION BY item.payload->>'seasonId' ORDER BY item.id) AS rn
FROM private.work_items item JOIN publication_seasons pub ON pub.season_id=item.payload->>'seasonId'
WHERE item.kind='trade-revaluation-scan' AND item.status IN ('pending','running','failed')
  AND (item.payload->>'sourcePublication'='true' OR item.status='running' OR item.due_at<=now());
UPDATE private.work_items item SET
  payload=item.payload-'sourcePublication'-'sourceVersion'-'generation'-'after',
  status='pending',due_at=now(),attempts=0,lease_token=NULL,lease_until=NULL,invocation_key=NULL,completed_at=NULL,last_error=NULL
FROM pick_rollback_scans scans WHERE item.id=scans.id AND scans.rn=1;
UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,lease_until=NULL,
  invocation_key=NULL,last_error='Consolidated into legacy trade scan during scheduler rollback'
WHERE id IN (SELECT id FROM pick_rollback_scans WHERE rn>1);
-- Reconstruct every still-owed released season beyond the modern cursor and without consumption, including older
-- seasons with surviving accepted offers, as one runnable legacy scan even when its base key is retained.
CREATE TEMP TABLE pick_rollback_owed_scans ON COMMIT DROP AS
SELECT DISTINCT ON (season.id) season.id AS season_id,season.league_id,queued.version
FROM pick_rollback_state state
JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=state.source_version
  AND run.generation=state.generation AND run.rearmed_at IS NOT NULL
JOIN private.screen_refresh_queue queued ON true
JOIN public.league_seasons season ON season.id=queued.league_season_id
JOIN public.leagues league ON league.id=season.league_id AND league.deleted_at IS NULL
WHERE NOT state.needs_root
  AND EXISTS(SELECT 1 FROM public.league_seasons current_season
    WHERE current_season.league_id=season.league_id AND current_season.is_current)
  AND (run.downstream_cursor IS NULL OR season.id>run.downstream_cursor)
  AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
    WHERE scans.league_season_id=season.id
      AND scans.source_version=private.trade_revaluation_source_version(season.id)
      AND scans.next_change_at>now())
  AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=season.id AND trade.status IN ('pending','accepted'))
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status IN ('pending','running','failed')
    AND (active.status='running' OR active.due_at<=now())
    AND active.payload->>'seasonId'=season.id::text)
ORDER BY season.id,queued.version;
UPDATE private.work_items item SET status='pending',due_at=now(),attempts=0,completed_at=NULL,
  lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error=NULL,
  payload=jsonb_build_object('revaluationScan',true,'leagueId',owed.league_id,'seasonId',owed.season_id,'version',owed.version)
FROM pick_rollback_owed_scans owed
WHERE item.kind='trade-revaluation-scan' AND item.key=owed.season_id::text||':source:'||
    (now() AT TIME ZONE 'America/New_York')::date::text
  AND item.status='dead';
INSERT INTO private.work_items(kind,key,payload,league_id,due_at)
SELECT 'trade-revaluation-scan',owed.season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text,
  jsonb_build_object('revaluationScan',true,'leagueId',owed.league_id,'seasonId',owed.season_id,'version',owed.version),
  owed.league_id,now()
FROM pick_rollback_owed_scans owed
WHERE NOT EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind='trade-revaluation-scan'
  AND existing.key=owed.season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text)
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status IN ('pending','running','failed')
    AND (active.status='running' OR active.due_at<=now())
    AND active.payload->>'seasonId'=owed.season_id::text)
ON CONFLICT DO NOTHING;
INSERT INTO private.work_items(kind,key,payload,league_id,due_at)
SELECT 'trade-revaluation-scan',owed.season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text||
    ':rollback:'||txid_current()::text,
  jsonb_build_object('revaluationScan',true,'leagueId',owed.league_id,'seasonId',owed.season_id,'version',owed.version),
  owed.league_id,now()
FROM pick_rollback_owed_scans owed
WHERE EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind='trade-revaluation-scan'
    AND existing.key=owed.season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text)
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status IN ('pending','running','failed')
    AND (active.status='running' OR active.due_at<=now())
    AND active.payload->>'seasonId'=owed.season_id::text)
ON CONFLICT DO NOTHING;
-- Reconstruct each open daily day, including its originally scheduled day, only for leagues whose durable progress
-- is incomplete or absent; completed leagues stay done, and retained terminal keys receive one runnable attempt.
CREATE TEMP TABLE pick_rollback_days ON COMMIT DROP AS
SELECT DISTINCT run.revision AS day,league.id AS league_id
FROM private.pick_refresh_runs run
JOIN public.leagues league ON league.deleted_at IS NULL
LEFT JOIN private.pick_refresh_league_progress progress ON progress.path='daily'
  AND progress.revision=run.revision AND progress.generation='' AND progress.league_id=league.id
WHERE run.path='daily' AND run.completed_at IS NULL AND run.revision ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  AND run.revision<=(now() AT TIME ZONE 'America/New_York')::date::text
  AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
  AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
  AND (
    (progress.league_id IS NOT NULL
      AND COALESCE((private.pick_league_state('daily',run.revision,'',league.id)->>'state'),'missing')<>'done')
    OR (progress.league_id IS NULL AND NOT run.scan_complete
      AND ((NOT run.scan_started)
        OR (NOT run.scan_wrapped AND ((run.cursor IS NULL OR league.id>COALESCE(run.cursor,run.scan_after))
          OR league.id<=run.scan_after))
        OR (run.scan_wrapped AND (run.cursor IS NULL OR league.id>run.cursor)
          AND (run.scan_after IS NULL OR league.id<=run.scan_after)))
      AND COALESCE((private.pick_league_state('daily',run.revision,'',league.id)->>'state'),'missing')<>'done')
  );
UPDATE private.work_items item SET status='pending',due_at=now(),attempts=0,completed_at=NULL,
  lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error=NULL,
  payload=jsonb_build_object('leagueId',owed.league_id,'day',owed.day)
FROM pick_rollback_days owed
WHERE item.kind='pick-slot-projections' AND item.key=owed.league_id::text||':'||owed.day AND item.status='dead'
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='pick-slot-projections'
    AND active.league_id=owed.league_id AND active.payload->>'day'=owed.day
    AND active.status IN ('pending','running','failed'));
INSERT INTO private.work_items(kind,key,payload,league_id,due_at)
SELECT 'pick-slot-projections',owed.league_id::text||':'||owed.day,
  jsonb_build_object('leagueId',owed.league_id,'day',owed.day),owed.league_id,now()
FROM pick_rollback_days owed
WHERE NOT EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind='pick-slot-projections'
    AND existing.key=owed.league_id::text||':'||owed.day)
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='pick-slot-projections'
    AND active.league_id=owed.league_id AND active.payload->>'day'=owed.day
    AND active.status IN ('pending','running','failed'))
ON CONFLICT DO NOTHING;
INSERT INTO private.work_items(kind,key,payload,league_id,due_at)
SELECT 'pick-slot-projections',owed.league_id::text||':'||owed.day||':rollback:'||txid_current()::text,
  jsonb_build_object('leagueId',owed.league_id,'day',owed.day),owed.league_id,now()
FROM pick_rollback_days owed
WHERE EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind='pick-slot-projections'
    AND existing.key=owed.league_id::text||':'||owed.day)
  AND NOT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='pick-slot-projections'
    AND active.league_id=owed.league_id AND active.payload->>'day'=owed.day
    AND active.status IN ('pending','running','failed'))
ON CONFLICT DO NOTHING;
-- Old coordinators use today only, so retire modern league-null roots after preserving their owed leaves.
UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,lease_until=NULL,
  invocation_key=NULL,last_error='Retired bounded pick coordinator during scheduler rollback'
WHERE kind='pick-slot-projections' AND league_id IS NULL AND status IN ('pending','running','failed');
DELETE FROM private.retention_status WHERE relation_name IN
  ('private.pick_refresh_runs','private.pick_refresh_league_progress','private.pick_refresh_league_revisions',
   'private.pick_refresh_scan_cursors');
DELETE FROM private.retention_rules WHERE relation_name IN
  ('private.pick_refresh_runs','private.pick_refresh_league_progress','private.pick_refresh_league_revisions',
   'private.pick_refresh_scan_cursors');
DROP TRIGGER pick_coverage_invalidate_picks_insert ON public.draft_picks;
DROP TRIGGER pick_coverage_invalidate_picks_update ON public.draft_picks;
DROP TRIGGER pick_coverage_invalidate_picks_delete ON public.draft_picks;
DROP TRIGGER pick_coverage_invalidate_members_insert ON public.league_members;
DROP TRIGGER pick_coverage_invalidate_members_update ON public.league_members;
DROP TRIGGER pick_coverage_invalidate_members_delete ON public.league_members;
DROP TRIGGER pick_coverage_invalidate_seasons_insert ON public.league_seasons;
DROP TRIGGER pick_coverage_invalidate_seasons_update ON public.league_seasons;
DROP TRIGGER pick_coverage_invalidate_seasons_delete ON public.league_seasons;
DROP TRIGGER pick_coverage_invalidate_slots_insert ON public.snake_draft_picks;
DROP TRIGGER pick_coverage_invalidate_slots_update ON public.snake_draft_picks;
DROP TRIGGER pick_coverage_invalidate_slots_delete ON public.snake_draft_picks;
DROP TRIGGER pick_coverage_invalidate_drafts_insert ON public.drafts;
DROP TRIGGER pick_coverage_invalidate_drafts_update ON public.drafts;
DROP TRIGGER pick_coverage_invalidate_drafts_delete ON public.drafts;
DROP TRIGGER pick_coverage_invalidate_roster_insert ON public.roster_players;
DROP TRIGGER pick_coverage_invalidate_roster_update ON public.roster_players;
DROP TRIGGER pick_coverage_invalidate_roster_delete ON public.roster_players;
DROP TRIGGER pick_coverage_invalidate_leagues_insert ON public.leagues;
DROP TRIGGER pick_coverage_invalidate_leagues_update ON public.leagues;
DROP TRIGGER pick_coverage_invalidate_leagues_delete ON public.leagues;
DROP TRIGGER pick_coverage_wake_totals_insert ON analytics.player_season_totals;
DROP TRIGGER pick_coverage_wake_totals_update ON analytics.player_season_totals;
DROP TRIGGER pick_coverage_wake_totals_delete ON analytics.player_season_totals;
DROP TRIGGER trade_input_insert ON public.trades;
DROP TRIGGER trade_input_update ON public.trades;
DROP TRIGGER trade_input_delete ON public.trades;
DROP TRIGGER trade_input_truncate ON public.trades;
DROP TRIGGER trade_input_insert ON public.trade_items;
DROP TRIGGER trade_input_update ON public.trade_items;
DROP TRIGGER trade_input_delete ON public.trade_items;
DROP TRIGGER trade_input_truncate ON public.trade_items;
DROP TRIGGER trade_input_insert ON public.draft_picks;
DROP TRIGGER trade_input_update ON public.draft_picks;
DROP TRIGGER trade_input_delete ON public.draft_picks;
DROP TRIGGER trade_input_truncate ON public.draft_picks;
DROP TRIGGER trade_input_insert ON public.snake_draft_picks;
DROP TRIGGER trade_input_update ON public.snake_draft_picks;
DROP TRIGGER trade_input_delete ON public.snake_draft_picks;
DROP TRIGGER trade_input_truncate ON public.snake_draft_picks;
DROP TRIGGER trade_input_insert ON public.league_members;
DROP TRIGGER trade_input_update ON public.league_members;
DROP TRIGGER trade_input_delete ON public.league_members;
DROP TRIGGER trade_input_truncate ON public.league_members;
DROP TRIGGER trade_input_insert ON public.faab_balances;
DROP TRIGGER trade_input_update ON public.faab_balances;
DROP TRIGGER trade_input_delete ON public.faab_balances;
DROP TRIGGER trade_input_truncate ON public.faab_balances;
DROP TRIGGER trade_input_insert ON public.leagues;
DROP TRIGGER trade_input_update ON public.leagues;
DROP TRIGGER trade_input_delete ON public.leagues;
DROP TRIGGER trade_input_truncate ON public.leagues;
DROP TRIGGER trade_input_insert ON public.league_seasons;
DROP TRIGGER trade_input_update ON public.league_seasons;
DROP TRIGGER trade_input_delete ON public.league_seasons;
DROP TRIGGER trade_input_truncate ON public.league_seasons;
DROP TRIGGER trade_input_insert ON private.screen_refresh_queue;
DROP TRIGGER trade_input_update ON private.screen_refresh_queue;
DROP TRIGGER trade_input_delete ON private.screen_refresh_queue;
DROP TRIGGER trade_input_truncate ON private.screen_refresh_queue;
DELETE FROM private.trade_input_revisions WHERE scope LIKE 'scan:%';
-- Restore the original dispatcher before dropping the monitoring function it used in the new version.
-- Canonical SQL source for public.dispatch_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.dispatch_work()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_count integer:=0;
  v_started timestamptz:=clock_timestamp(); v_level text; v_kinds text[]; v_waiver record; v_floor record; v_day date;
BEGIN
  IF (SELECT paused FROM private.worker_controls WHERE id) THEN RETURN 0; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('public.dispatch_work',0)) THEN RETURN 0; END IF;
  BEGIN
    PERFORM private.flush_player_stats_hints();
    PERFORM private.flush_league_inventory_hints(1000);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Hint publication will retry: %',SQLERRM;
  END;
  PERFORM private.release_stalled_live_poll();
  v_count:=private.dispatch_live_matchup_refresh();
  v_level:=private.apply_scheduler_health(private.scheduler_health());
  IF clock_timestamp()-v_started>=interval '2 seconds' THEN RETURN v_count; END IF;
  IF v_level='normal' THEN
    PERFORM private.enqueue_scheduled_work(now());
  ELSE
    IF v_level='paused' THEN
      UPDATE private.worker_controls SET scheduler_last_dispatch_at=clock_timestamp()
      WHERE id AND (scheduler_last_dispatch_at IS NULL OR scheduler_last_dispatch_at<=clock_timestamp()-interval '5 minutes');
      IF NOT FOUND THEN RETURN v_count; END IF;
    ELSE
      PERFORM private.enqueue_stats_sync_dispatch(now());
      PERFORM private.enqueue_edge_invocation_reconcile(now());
    END IF;
    v_kinds:=ARRAY(SELECT kind FROM private.work_kinds WHERE essential_level='paused' OR v_level='shed' AND essential_level='shed');
    PERFORM private.enqueue_process_trades(now());
    IF v_level='paused' OR private.claim_cron_dispatch('live-poll',interval '2 minutes',now()) THEN PERFORM private.enqueue_live_poll(now()); END IF;
    IF v_level='paused' OR private.claim_cron_dispatch('degraded-waivers',interval '15 minutes',now()) THEN
      FOR v_waiver IN SELECT DISTINCT coalesce(timezone,'America/Los_Angeles') AS timezone
        FROM public.leagues WHERE status IN ('active','playoffs','offseason') LOOP
        v_day:=(now() AT TIME ZONE v_waiver.timezone)::date;
        PERFORM private.work_enqueue('process-waivers',v_waiver.timezone||':'||v_day::text,
          v_day::timestamp AT TIME ZONE v_waiver.timezone,jsonb_build_object('timezone',v_waiver.timezone,'date',v_day));
      END LOOP;
    END IF;
    FOR v_floor IN
      SELECT policy.league_id, season.id AS season_id, weeks.week_end
        FROM private.league_roster_policies policy
        JOIN public.leagues league ON league.id = policy.league_id
          AND league.status IN ('active', 'playoffs')
        JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
        JOIN public.season_weeks weeks ON weeks.season_year = season.season_year
          AND weeks.week_end <= (now() AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles'))::date
       WHERE policy.weekly_roster_floor IS NOT NULL
         AND policy.floor_activated_at IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM public.matchups matchup
            WHERE matchup.league_id = league.id
              AND matchup.league_season_id = season.id
              AND matchup.week_number = weeks.week_number
         )
         AND (weeks.week_end + time '00:00') AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles') <= now()
         AND NOT EXISTS (
           SELECT 1 FROM private.roster_floor_weeks week_row
            WHERE week_row.league_id = policy.league_id
              AND week_row.league_season_id = season.id
              AND week_row.week_number = weeks.week_number
              AND week_row.status IN ('completed', 'expired')
         )
         AND (
           weeks.week_end = (
             SELECT max(latest.week_end)
               FROM public.season_weeks latest
              WHERE latest.season_year = season.season_year
                AND latest.week_end <= (now() AT TIME ZONE COALESCE(league.timezone, 'America/Los_Angeles'))::date
                AND EXISTS (
                  SELECT 1 FROM public.matchups matchup
                   WHERE matchup.league_id = league.id
                     AND matchup.league_season_id = season.id
                     AND matchup.week_number = latest.week_number
                )
           )
           OR EXISTS (
             SELECT 1 FROM private.roster_floor_weeks pending
              WHERE pending.league_id = policy.league_id
                AND pending.league_season_id = season.id
                AND pending.week_number = weeks.week_number
                AND pending.status = 'pending'
           )
         )
    LOOP
      PERFORM private.work_enqueue(
        'roster-floor',
        v_floor.league_id::text || ':' || v_floor.week_end::text || ':' || (extract(epoch FROM now()) / 900)::bigint::text,
        now(),
        jsonb_build_object('leagueId', v_floor.league_id, 'leagueSeasonId', v_floor.season_id,
          'weekEnd', v_floor.week_end, 'bucket', (extract(epoch FROM now()) / 900)::bigint),
        v_floor.league_id
      );
    END LOOP;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM private.work_items
    WHERE status IN ('pending','failed') AND due_at<=now()
      OR status='running' AND lease_until<=now()) THEN RETURN v_count; END IF;
  LOOP
    -- Once a person's write waits on this turn's locks, the turn starts no more items.
    -- Its first item always runs, so every turn makes progress.
    EXIT WHEN v_count>=32 OR clock_timestamp()-v_started>=interval '2 seconds'
      OR v_item.id IS NOT NULL AND private.turn_blocks_a_request();
    IF v_level='normal' THEN
      SELECT * INTO v_item FROM private.work_claim(1);
    ELSE
      PERFORM private.work_claim(0);
      WITH due AS (
        SELECT id FROM private.work_items WHERE status IN ('pending','failed') AND due_at<=now()
          AND kind=ANY(v_kinds)
          AND (SELECT count(*) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
        ORDER BY CASE WHEN kind='live-poll' THEN 0 ELSE 1 END,due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE private.work_items item SET status='running',attempts=attempts+1,
        lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes',invocation_key=NULL
      FROM due WHERE item.id=due.id RETURNING item.* INTO v_item;
    END IF;
    EXIT WHEN NOT FOUND;
    BEGIN
      PERFORM private.work_execute(v_item.id,v_item.lease_token);
    EXCEPTION WHEN OTHERS THEN
      PERFORM private.work_finish(v_item.id,v_item.lease_token,SQLERRM);
    END;
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$$;

DROP FUNCTION public.get_pick_prediction_page(uuid,uuid,integer);
DROP FUNCTION public.queue_trade_estimate_reanalysis(text,bigint,uuid);
DROP FUNCTION public.get_trade_estimate_reanalysis_batch(text,uuid);
DROP FUNCTION public.save_pick_price_page(uuid,jsonb,timestamptz,text,text,bigint,bigint);
DROP FUNCTION public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint,bigint);
DROP FUNCTION public.enqueue_pick_prediction_refresh(text);
DROP FUNCTION public.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint);
DROP FUNCTION public.claim_pick_work_batch(bigint);
DROP FUNCTION public.continue_pick_history(bigint,uuid,text,text,integer);
DROP FUNCTION public.finish_pick_batch_item(bigint,bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint);
DROP FUNCTION public.defer_pick_batch_item(bigint,bigint);
DROP FUNCTION public.pick_refresh_dashboard();
DROP FUNCTION public.record_pick_coverage_alerts(timestamptz);
DROP FUNCTION private.pick_work_lease_current(bigint,uuid,boolean,boolean);
DROP FUNCTION private.ensure_pick_refresh_run(text,text);
DROP FUNCTION private.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint,uuid);
DROP FUNCTION private.continue_pick_source_completion(text,bigint);
DROP FUNCTION private.retain_pick_refresh_runs(timestamptz);
DROP FUNCTION private.pick_source_generation();
DROP FUNCTION private.pick_pricing_page_membership(uuid,uuid[]);
DROP FUNCTION private.start_pick_source_run(text);
DROP FUNCTION private.pick_source_coverage(uuid,text);
DROP FUNCTION private.release_pick_prediction_refresh(text,boolean,bigint);
DROP FUNCTION private.invalidate_pick_refresh_coverage();
DROP FUNCTION private.pick_refresh_next_page(text,text,text,integer);
DROP FUNCTION private.note_pick_save(bigint,uuid,bigint,integer,integer,integer,uuid[],text,text,text,uuid,integer,text);
DROP FUNCTION public.get_pick_prediction_inputs(uuid,text);
DROP FUNCTION public.get_pick_slot_inputs(uuid,boolean);
DROP FUNCTION public.complete_pick_prediction_refresh(text,bigint);
DROP FUNCTION private.pick_pricing_inputs(uuid,uuid,integer,text);
DROP FUNCTION private.pick_dynasty_values(uuid);
DROP FUNCTION private.pick_band_digest(uuid);
DROP FUNCTION private.pick_cleanup_gap(uuid);
DROP FUNCTION private.pick_league_state(text,text,text,uuid);
DROP FUNCTION private.pick_recovery_allowance(text,text,text,uuid);
DROP FUNCTION private.pick_schedule_recheck(text,text,text,uuid);
DROP FUNCTION private.pick_reconcile_page(text,text,text,integer);
DROP FUNCTION private.pick_work_enqueue(text,text,timestamptz,jsonb,uuid,bigint);
DROP FUNCTION private.flush_pick_refresh_recheck(text,text,text);
DROP FUNCTION private.wake_pick_refresh_recheck();
DROP FUNCTION private.drain_pick_refresh_recheck(integer);
DROP FUNCTION private.wake_pick_refresh_from_totals();
DROP INDEX public.leagues_pick_refresh_scan;
DROP INDEX public.draft_picks_pick_refresh_eligible;
DROP INDEX public.draft_picks_pick_refresh_history;
DROP INDEX private.pick_refresh_league_progress_reconcile;
DROP INDEX private.pick_refresh_league_progress_generation;
DROP INDEX private.pick_refresh_runs_pending_recheck;
DROP INDEX private.work_items_pick_active;
DROP INDEX private.work_items_pick_source_open;
DROP INDEX private.work_items_pick_daily_open;
DROP INDEX private.work_items_trade_estimate_target;
DROP INDEX public.trades_trade_estimate_reanalysis;
DROP INDEX public.trades_trade_revaluation_open;
DROP INDEX private.work_items_trade_scan_pass;
DROP INDEX public.league_seasons_pick_refresh_current;
ALTER TABLE private.pick_slot_refresh_marks DROP COLUMN IF EXISTS history_basis;
ALTER TABLE private.pick_slot_refresh_marks DROP COLUMN IF EXISTS history_count;
DROP TABLE private.pick_refresh_scan_cursors;
DROP TABLE private.pick_refresh_league_revisions;
DROP TABLE private.pick_refresh_league_progress;
DROP TABLE private.pick_refresh_runs;
ALTER TABLE private.work_items DROP COLUMN IF EXISTS pick_metrics_attempt;
ALTER TABLE private.work_items DROP COLUMN IF EXISTS pick_unsupported;
ALTER TABLE private.work_items DROP COLUMN IF EXISTS pick_continued;
ALTER TABLE private.work_items DROP COLUMN IF EXISTS pick_saved;
-- Restore each owed season's daily analysis allowance before the tracking column is removed.
UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
FROM public.trades trade
WHERE trade.id=schedule.trade_id AND trade.status IN ('pending','accepted')
  AND trade.league_season_id IN (SELECT season_id FROM pick_rollback_owed_scans);
DROP FUNCTION IF EXISTS private.reserve_trade_reanalysis_day(uuid);
ALTER TABLE private.screen_refresh_queue DROP COLUMN IF EXISTS source_analysis_date;
DROP TRIGGER IF EXISTS trade_input_insert ON public.trades;
DROP TRIGGER IF EXISTS trade_input_update ON public.trades;
DROP TRIGGER IF EXISTS trade_input_delete ON public.trades;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.trades;
DROP TRIGGER IF EXISTS trade_input_insert ON public.trade_items;
DROP TRIGGER IF EXISTS trade_input_update ON public.trade_items;
DROP TRIGGER IF EXISTS trade_input_delete ON public.trade_items;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.trade_items;
DROP TRIGGER IF EXISTS trade_input_insert ON public.draft_picks;
DROP TRIGGER IF EXISTS trade_input_update ON public.draft_picks;
DROP TRIGGER IF EXISTS trade_input_delete ON public.draft_picks;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.draft_picks;
DROP TRIGGER IF EXISTS trade_input_insert ON public.snake_draft_picks;
DROP TRIGGER IF EXISTS trade_input_update ON public.snake_draft_picks;
DROP TRIGGER IF EXISTS trade_input_delete ON public.snake_draft_picks;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.snake_draft_picks;
DROP TRIGGER IF EXISTS trade_input_insert ON public.league_members;
DROP TRIGGER IF EXISTS trade_input_update ON public.league_members;
DROP TRIGGER IF EXISTS trade_input_delete ON public.league_members;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.league_members;
DROP TRIGGER IF EXISTS trade_input_insert ON public.faab_balances;
DROP TRIGGER IF EXISTS trade_input_update ON public.faab_balances;
DROP TRIGGER IF EXISTS trade_input_delete ON public.faab_balances;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.faab_balances;
DROP TRIGGER IF EXISTS trade_input_insert ON public.leagues;
DROP TRIGGER IF EXISTS trade_input_update ON public.leagues;
DROP TRIGGER IF EXISTS trade_input_delete ON public.leagues;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.leagues;
DROP TRIGGER IF EXISTS trade_input_insert ON public.league_seasons;
DROP TRIGGER IF EXISTS trade_input_update ON public.league_seasons;
DROP TRIGGER IF EXISTS trade_input_delete ON public.league_seasons;
DROP TRIGGER IF EXISTS trade_input_truncate ON public.league_seasons;
DROP TRIGGER IF EXISTS trade_input_insert ON private.screen_refresh_queue;
DROP TRIGGER IF EXISTS trade_input_update ON private.screen_refresh_queue;
DROP TRIGGER IF EXISTS trade_input_delete ON private.screen_refresh_queue;
DROP TRIGGER IF EXISTS trade_input_truncate ON private.screen_refresh_queue;
DROP FUNCTION IF EXISTS private.refresh_queue_trade_revaluations(uuid,bigint,text,uuid,jsonb);
DROP FUNCTION IF EXISTS private.trade_revaluation_input_versions(uuid,uuid,uuid,integer);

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


-- Canonical SQL source for public.get_pick_prediction_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_prediction_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id);
$$;


-- Canonical SQL source for public.get_pick_slot_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_slot_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE; previous_id uuid; player_ids uuid[];
  free_agent_ids uuid[]; projection_ids uuid[]; projections jsonb:='{}'; projection_page jsonb; page_offset integer; pricing jsonb;
  today date := (now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT * INTO league FROM public.leagues WHERE id=p_league_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO season FROM public.league_seasons WHERE league_id=p_league_id ORDER BY is_current DESC,season_year DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO previous_id FROM public.league_seasons
    WHERE league_id=p_league_id AND season_year<season.season_year ORDER BY season_year DESC LIMIT 1;
  SELECT COALESCE(array_agg(player_id),'{}') INTO player_ids FROM public.roster_players
    WHERE league_id=p_league_id AND league_season_id=season.id;
  -- Every healthy free agent with three games or more this season; the Edge job values them as it values rostered
  -- players, and the tenth best by that value sets the waiver floor.
  SELECT COALESCE(array_agg(candidate.player_id ORDER BY candidate.avg_fantasy_points DESC,candidate.player_id),'{}')
    INTO free_agent_ids
    FROM (SELECT average.player_id,average.avg_fantasy_points FROM public.player_season_averages average
        JOIN public.players player ON player.id=average.player_id
      WHERE average.league_id=p_league_id AND average.season_year=season.season_year
        AND average.avg_fantasy_points IS NOT NULL AND COALESCE((average.averages->>'games_played')::integer,0)>=3
        AND player.nba_team IS NOT NULL AND player.injury_status IS NULL AND NOT average.player_id=ANY(player_ids)) candidate;
  SELECT array_agg(DISTINCT player_id) INTO projection_ids FROM unnest(player_ids||free_agent_ids) player_id;
  -- One weekly-projection lookup per distinct rostered or free player. Pages stay bounded without dropping players
  -- beyond the public reader's 1,000-row page size.
  IF projection_ids IS NOT NULL THEN
    FOR page_offset IN 0..array_length(projection_ids,1)-1 BY 1000 LOOP
      SELECT COALESCE(jsonb_object_agg(player_id,projection_fantasy_points),'{}') INTO projection_page
        FROM public.get_league_projection_rows(p_league_id,season.season_year,today,'week_avg',
          projection_ids[page_offset+1:LEAST(page_offset+1000,array_length(projection_ids,1))],1000,0);
      projections:=projections||projection_page;
    END LOOP;
  END IF;
  pricing:=private.pick_pricing_inputs(p_league_id);
  -- readAt orders projections: save_pick_slot_projections keeps one only while no projection read later is saved.
  RETURN jsonb_build_object('leagueId',p_league_id,'seasonYear',season.season_year,'today',today,'readAt',now(),
    'pricing',pricing,
    'futurePickYears',league.future_pick_years,'snake',league.rookie_draft_order='snake',
    'rosterSize',league.roster_size,'taxiSlots',league.taxi_slots,'taxiMaxSeasons',league.taxi_max_seasons,
    'starters',COALESCE((SELECT sum(slot_count) FROM public.lineup_slot_templates
      WHERE league_id=p_league_id AND slot_type NOT IN ('BE','IR')),10),
    -- This season's records count finalized regular-season matchups, as the standings screen does, so they
    -- meet the unfinalized matchups below without a gap or an overlap.
    'teams',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',record.id,'wins',record.wins,'losses',record.losses,
      'ties',record.ties,'pointsFor',record.points_for) ORDER BY record.id),'[]'::jsonb)
      FROM (SELECT member.id,count(matchup.id) FILTER (WHERE matchup.winner_member_id=member.id) AS wins,
          count(matchup.id) FILTER (WHERE matchup.winner_member_id IS NOT NULL AND matchup.winner_member_id<>member.id) AS losses,
          count(matchup.id) FILTER (WHERE matchup.winner_member_id IS NULL) AS ties,
          COALESCE(sum(CASE WHEN matchup.home_member_id=member.id THEN matchup.home_points ELSE matchup.away_points END),0) AS points_for
        FROM public.league_members member LEFT JOIN public.matchups matchup ON matchup.league_season_id=season.id
          AND member.id IN (matchup.home_member_id,matchup.away_member_id) AND matchup.is_finalized AND NOT matchup.is_voided
          AND matchup.matchup_type='regular_season'
        WHERE member.league_id=p_league_id GROUP BY member.id) record),
    -- Last season's picks are drafted in the order public.generate_linear_draft_order builds from these rows,
    -- so they are left out when any team has none.
    'previousTeams',(SELECT CASE WHEN count(*)=count(record.member_id) THEN jsonb_agg(jsonb_build_object('id',member.id,
      'wins',record.wins,'losses',record.losses,'ties',record.ties,'pointsFor',record.points_for) ORDER BY member.id) END
      FROM public.league_members member LEFT JOIN LATERAL (SELECT standing.member_id,standing.wins,standing.losses,standing.ties,standing.points_for
        FROM public.standings standing WHERE previous_id IS NOT NULL AND standing.league_id=p_league_id
          AND standing.league_season_id=previous_id AND standing.member_id=member.id ORDER BY standing.week_number DESC LIMIT 1) record ON true
      WHERE member.league_id=p_league_id),
    'matchups',(SELECT COALESCE(jsonb_agg(jsonb_build_object('week',matchup.week_number,'weekStart',first_week.week_start,
      'weekEnd',last_week.week_end,'home',matchup.home_member_id,'away',matchup.away_member_id,
      'homePoints',COALESCE(matchup.home_points,0),'awayPoints',COALESCE(matchup.away_points,0),
      'homeFinal',(SELECT (team->>'projectedFinal')::numeric FROM jsonb_array_elements(forecast.forecast->'teams') team
        WHERE team->>'memberId'=matchup.home_member_id::text AND jsonb_typeof(team->'projectedFinal')='number' LIMIT 1),
      'awayFinal',(SELECT (team->>'projectedFinal')::numeric FROM jsonb_array_elements(forecast.forecast->'teams') team
        WHERE team->>'memberId'=matchup.away_member_id::text AND jsonb_typeof(team->'projectedFinal')='number' LIMIT 1))
      ORDER BY matchup.week_number,matchup.id),'[]'::jsonb)
      FROM public.matchups matchup
      JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=matchup.week_number
      JOIN public.season_weeks last_week ON last_week.season_year=season.season_year
        AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
      LEFT JOIN public.matchup_forecasts forecast ON forecast.matchup_id=matchup.id AND forecast.valid_until>now()
      WHERE matchup.league_season_id=season.id AND matchup.matchup_type='regular_season'
        AND NOT matchup.is_finalized AND NOT matchup.is_voided),
    -- The league's last regular-season matchup week ends the games, since a new or advanced season leaves
    -- regular_season_end unset.
    'games',(SELECT COALESCE(jsonb_agg(jsonb_build_array(game.game_date,game.home_team,game.away_team) ORDER BY game.game_date,game.id),'[]'::jsonb)
      FROM public.nba_games game WHERE game.season_year=season.season_year AND public.is_regular_season_game_id(game.nba_game_id)
        AND game.status<>'Final' AND game.game_date BETWEEN today AND (SELECT max(last_week.week_end) FROM public.matchups matchup
          JOIN public.season_weeks last_week ON last_week.season_year=season.season_year
            AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
          WHERE matchup.league_season_id=season.id AND matchup.matchup_type='regular_season' AND NOT matchup.is_voided)),
    'players',(SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId',roster.member_id,
      'location',CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END,
      'projection',(projections->>player.id::text)::numeric,
      'perGame',COALESCE(average.avg_fantasy_points,source_fantasy.avg_fantasy_points),
      'games',COALESCE((average.averages->>'games_played')::integer,source_average.games_played,0),
      'birthdate',player.birthdate,'nbaTeam',player.nba_team,'injuryStatus',player.injury_status,
      'returnDate',CASE WHEN pg_input_is_valid(player.injury_expected_return,'date') THEN player.injury_expected_return::date END,
      'nbaDraftNumber',player.nba_draft_number,'careerGames',player.career_regular_season_games,
      'taxiStart',CASE WHEN roster.is_on_taxi THEN COALESCE(roster.taxi_start_season_year,season.season_year) END)
      ORDER BY roster.member_id,player.id),'[]'::jsonb)
      FROM public.roster_players roster JOIN public.players player ON player.id=roster.player_id
      LEFT JOIN public.player_season_averages average ON average.league_id=p_league_id AND average.player_id=player.id
        AND average.season_year=season.season_year
      LEFT JOIN public.mv_player_season_averages source_average ON source_average.player_id=player.id
        AND source_average.season_year=season.season_year
      LEFT JOIN LATERAL (SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
        WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id AND fantasy.player_id=player.id
          AND fantasy.season_year=season.season_year OFFSET 0) source_fantasy ON true
      WHERE roster.league_id=p_league_id AND roster.league_season_id=season.id),
    'freeAgents',(SELECT COALESCE(jsonb_agg(jsonb_build_object('projection',(projections->>candidate.player_id::text)::numeric,
      'perGame',average.avg_fantasy_points,'games',COALESCE((average.averages->>'games_played')::integer,0))
      ORDER BY candidate.position),'[]'::jsonb)
      FROM unnest(free_agent_ids) WITH ORDINALITY candidate(player_id,position)
      JOIN public.player_season_averages average ON average.league_id=p_league_id
        AND average.season_year=season.season_year AND average.player_id=candidate.player_id
      ),
    -- Every NBA team's regular-season games played and left, over the whole NBA season, for the taxi games rule.
    'nbaTeamGames',(SELECT COALESCE(jsonb_object_agg(counts.team,jsonb_build_object('played',counts.played,'left',counts.remaining)),'{}'::jsonb)
      FROM (SELECT side.team,count(*) FILTER (WHERE game.status='Final') AS played,count(*) FILTER (WHERE game.status<>'Final') AS remaining
        FROM public.nba_games game CROSS JOIN LATERAL (VALUES (game.home_team),(game.away_team)) side(team)
        WHERE game.season_year=season.season_year AND public.is_regular_season_game_id(game.nba_game_id) AND side.team IS NOT NULL
        GROUP BY side.team) counts),
    -- slot is the pick's place in its round once the league's draft order sets it, as get_pick_prediction_inputs reads it.
    'picks',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'year',pick.season_year,'round',pick.round,
      'originalOwnerId',pick.original_owner_id,'currentOwnerId',pick.current_owner_id,'slot',slot.pick_in_round)
      ORDER BY pick.season_year,pick.round,pick.id),'[]'::jsonb)
      FROM public.draft_picks pick
      -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
      LEFT JOIN LATERAL (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND NOT pick.is_used
        AND pick.season_year>=private.draft_year_for_season(season.season_year)
        AND pick.season_year<=season.season_year+GREATEST(1,league.future_pick_years)-1),
    -- Open swaps for last season's unused picks, this season's and later ones, which the projection runs as the draft would.
    'swaps',(SELECT COALESCE(jsonb_agg(jsonb_build_object('year',swap.season_year,'round',swap.round,
      'holderId',swap.holder_member_id,'counterpartyId',swap.counterparty_member_id) ORDER BY swap.season_year,swap.round,swap.created_at,swap.id),'[]'::jsonb)
      FROM public.draft_pick_swaps swap WHERE swap.league_id=p_league_id AND swap.status='open'
        AND swap.season_year>=private.draft_year_for_season(season.season_year)
        AND swap.season_year<=season.season_year+GREATEST(1,league.future_pick_years)-1));
END;
$$;


-- Canonical SQL source for public.enqueue_pick_slot_projections.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date := (now() AT TIME ZONE 'America/New_York')::date; target uuid; queued integer := 0;
BEGIN
  FOR target IN SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
    AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
    AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
    ORDER BY league.id LOOP
    IF private.work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
      jsonb_build_object('leagueId',target,'day',run_day),target) IS NOT NULL THEN
      queued := queued+1;
    END IF;
  END LOOP;
  RETURN queued;
END;
$$;


-- Canonical SQL source for public.queue_trade_estimate_reanalysis.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE remaining bigint; completed bigint;
BEGIN
  SELECT count(*) INTO remaining FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run);
  IF remaining=0 THEN RETURN 0; END IF;
  SELECT count(*) INTO completed FROM public.trade_estimate_history WHERE formula_version=p_run;
  PERFORM private.work_enqueue('trade-estimate','reanalysis:'||p_run||':'||completed::text,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','completed',completed,'runVersion',p_run));
  RETURN remaining;
END;
$$;


-- Canonical SQL source for public.get_trade_estimate_reanalysis_batch.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_trade_estimate_reanalysis_batch(p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id FROM public.trades t
  WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
  ORDER BY t.id LIMIT 25;
$$;


-- Canonical SQL source for public.complete_pick_prediction_refresh.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_scope record; v_scan bigint;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- The picks get_pick_prediction_inputs can price: a set draft slot, or an unused pick's slot odds for its team count.
  IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
    AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
    AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
      OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
        AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
    RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
  END IF;
  PERFORM public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  FOR v_scope IN SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
    FROM private.screen_refresh_queue queued JOIN public.trades trade ON trade.league_season_id=queued.league_season_id
    WHERE trade.status IN ('pending','accepted') LOOP
    v_scan:=private.work_enqueue('trade-revaluation-scan',v_scope.league_season_id::text||':source:'||
      (now() AT TIME ZONE 'America/New_York')::date::text,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',v_scope.league_id,'seasonId',v_scope.league_season_id,
        'version',v_scope.version,'sourcePublication',true),v_scope.league_id);
    IF v_scan IS NOT NULL THEN
      UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=v_scope.league_season_id
        AND trade.status IN ('pending','accepted');
    END IF;
  END LOOP;
  RETURN true;
END;
$$;


-- Canonical SQL source for public.get_trade_estimate_reanalysis_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_trade_estimate_reanalysis_inputs(p_trade_id uuid,p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  trade public.trades%ROWTYPE; league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE;
  terms jsonb; player_ids uuid[]; replacement_ids uuid[]; players jsonb; replacements jsonb; picks jsonb; pick_values jsonb:='[]'::jsonb;
  rosters jsonb; best_free_agent numeric;
  actor uuid; teams integer; inputs jsonb;
  previous_user text:=current_setting('request.jwt.claim.sub',true);
BEGIN
  SELECT * INTO STRICT trade FROM public.trades WHERE id=p_trade_id;
  IF EXISTS(SELECT 1 FROM public.trade_estimate_history WHERE trade_id=p_trade_id AND formula_version=p_run) THEN RETURN NULL; END IF;
  SELECT * INTO STRICT league FROM public.leagues WHERE id=trade.league_id;
  SELECT * INTO STRICT season FROM public.league_seasons WHERE id=trade.league_season_id;
  SELECT user_id INTO actor FROM public.league_members WHERE id=trade.proposer_member_id;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id=league.id;
  SELECT private.canonical_trade_estimate_terms(COALESCE(jsonb_agg(jsonb_build_object(
    'fromMemberId',i.from_member_id,'toMemberId',i.to_member_id,'playerId',i.player_id,'pickId',i.pick_id,'faabAmount',i.faab_amount)),'[]'::jsonb))
    INTO terms FROM public.trade_items i WHERE i.trade_id=trade.id;
  SELECT COALESCE(array_agg((item->>'playerId')::uuid),'{}') INTO player_ids
    FROM jsonb_array_elements(terms) item WHERE item->>'playerId' IS NOT NULL;
  SELECT COALESCE(array_agg(candidate.player_id),'{}') INTO replacement_ids FROM (
    SELECT average.player_id FROM private.trade_value_fantasy_averages(league.id,season.season_year) average
    JOIN public.players player ON player.id=average.player_id AND player.nba_team IS NOT NULL
    WHERE NOT EXISTS(SELECT 1 FROM public.roster_players r WHERE r.league_id=league.id AND r.league_season_id=season.id AND r.player_id=average.player_id)
    ORDER BY average.avg_fantasy_points DESC,average.player_id LIMIT 5
  ) candidate;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  players:=private.trade_value_player_inputs(league.id,trade.proposer_member_id,season.season_year,player_ids,100);
  replacements:=private.trade_value_player_inputs(league.id,trade.proposer_member_id,season.season_year,replacement_ids,5);
  -- Picks take the bands quotes and trade cards read (get_dynasty_pick_values), which carry the third-round floor
  -- and extend the source's last year across the league's future pick years.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(terms) item WHERE item->>'pickId' IS NOT NULL) THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(value)),'[]'::jsonb) INTO pick_values FROM public.get_dynasty_pick_values(league.id) value;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'seasonYear',pick.season_year,'round',pick.round,
    'ownerId',pick.current_owner_id,'originalOwnerId',pick.original_owner_id,'originalTeamName',member.team_name,'slot',slot.pick_in_round,
    'valueBands',COALESCE((SELECT jsonb_object_agg(value.tier,CASE WHEN value.tier='mid' AND slot.pick_in_round IS NULL THEN COALESCE(pick.predicted_trade_value,value.trade_value) ELSE value.trade_value END)
      FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round),CASE WHEN slot.pick_in_round IS NULL AND pick.predicted_trade_value IS NOT NULL THEN jsonb_set(pick.predicted_value_bands,'{mid}',to_jsonb(pick.predicted_trade_value)) ELSE pick.predicted_value_bands END),
    'valueFetchedAt',(SELECT max(value.fetched_at) FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round)) ORDER BY pick.id),'[]'::jsonb)
    INTO picks FROM public.draft_picks pick JOIN public.league_members member ON member.id=pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    -- The round's bands come from the nearest draft year that has them, as the pricing job reads them
    -- (get_pick_prediction_inputs), so a pick whose stored price was cleared is still valued.
    LEFT JOIN LATERAL (SELECT nearest.draft_year FROM jsonb_to_recordset(pick_values) AS nearest(draft_year integer,round integer)
      WHERE nearest.round=pick.round ORDER BY abs(nearest.draft_year-pick.season_year),nearest.draft_year LIMIT 1) band ON true
    WHERE pick.id IN(SELECT (item->>'pickId')::uuid FROM jsonb_array_elements(terms) item WHERE item->>'pickId' IS NOT NULL);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId',member.id,
    'limits',jsonb_build_object('active',league.roster_size,'ir',league.ir_slots,'taxi',league.taxi_slots),
    'players',COALESCE((SELECT jsonb_agg(jsonb_build_object('playerId',roster.player_id,'location',
      CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END,
      'tradeValue',(SELECT ranking.trade_value FROM public.dynasty_rankings ranking
        WHERE ranking.player_id=roster.player_id AND ranking.source='onenumberhoops.com'
        ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1)) ORDER BY roster.player_id)
      FROM (
        SELECT roster.player_id,roster.is_on_ir,roster.is_on_taxi,CASE WHEN trade.status='completed' AND item.player_id IS NOT NULL
          THEN item.from_member_id ELSE roster.member_id END AS member_id
        FROM public.roster_players roster LEFT JOIN public.trade_items item ON item.trade_id=trade.id AND item.player_id=roster.player_id
        WHERE roster.league_season_id=season.id
        UNION ALL SELECT item.player_id,false,false,item.from_member_id FROM public.trade_items item
        WHERE item.trade_id=trade.id AND item.player_id IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id AND roster.player_id=item.player_id)
      ) roster WHERE roster.member_id=member.id),'[]'::jsonb))
    ORDER BY member.id),'[]'::jsonb) INTO rosters FROM public.league_members member WHERE member.league_id=league.id
    AND member.id IN(SELECT (item->>'fromMemberId')::uuid FROM jsonb_array_elements(terms) item
      UNION SELECT (item->>'toMemberId')::uuid FROM jsonb_array_elements(terms) item);
  SELECT COALESCE(max(candidate.trade_value),0) INTO best_free_agent FROM (
    SELECT DISTINCT ON (ranking.player_id) ranking.player_id,ranking.trade_value
    FROM public.dynasty_rankings ranking JOIN public.players player ON player.id=ranking.player_id
    WHERE ranking.source='onenumberhoops.com' AND player.nba_team IS NOT NULL
      AND NOT ranking.player_id=ANY(player_ids)
      AND NOT EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id
        AND roster.player_id=ranking.player_id)
    ORDER BY ranking.player_id,ranking.fetched_at DESC,ranking.source_rank,ranking.id
  ) candidate WHERE candidate.trade_value BETWEEN 0 AND 1000;
  PERFORM set_config('request.jwt.claim.sub',COALESCE(previous_user,''),true);
  inputs:=jsonb_build_object('pickYearConvention','calendar','leagueId',league.id,'seasonId',season.id,'seasonYear',season.season_year,'teams',teams,
    'rosterSize',league.roster_size,'scoringSettings',league.scoring_settings,'faabBudget',league.faab_starting_budget,
    'rosters',rosters,'bestFreeAgentValue',best_free_agent,'terms',terms,'players',players,'replacementPlayers',replacements,'picks',picks,'revaluationTradeId',trade.id);
  inputs:=inputs||jsonb_build_object('playerDestinations',(
    SELECT COALESCE(jsonb_object_agg(item.player_id::text,CASE WHEN item.to_taxi THEN 'taxi' WHEN item.to_ir THEN 'ir' ELSE
      CASE WHEN EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id
        AND roster.player_id=item.player_id AND roster.is_on_taxi) THEN 'taxi' ELSE 'active' END END),'{}'::jsonb)
    FROM public.trade_items item WHERE item.trade_id=p_trade_id AND item.player_id IS NOT NULL));
  RETURN inputs||jsonb_build_object('inputVersion',md5(inputs::text),'observedAt',now());
END;
$$;


-- Canonical SQL source for public.save_trade_estimate_reanalysis.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.save_trade_estimate_reanalysis(p_trade_id uuid,p_inputs jsonb,p_analysis jsonb,p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE trade public.trades%ROWTYPE; quote uuid; original jsonb; terms jsonb;
BEGIN
  SELECT * INTO STRICT trade FROM public.trades WHERE id=p_trade_id FOR UPDATE;
  SELECT quote_id INTO quote FROM public.trade_estimate_history WHERE trade_id=p_trade_id AND formula_version=p_run;
  IF FOUND THEN RETURN quote; END IF;
  SELECT private.canonical_trade_estimate_terms(COALESCE(jsonb_agg(jsonb_build_object(
    'fromMemberId',i.from_member_id,'toMemberId',i.to_member_id,'playerId',i.player_id,'pickId',i.pick_id,'faabAmount',i.faab_amount)),'[]'::jsonb))
    INTO terms FROM public.trade_items i WHERE i.trade_id=p_trade_id;
  IF p_inputs->>'revaluationTradeId' IS DISTINCT FROM p_trade_id::text
    OR p_inputs->>'leagueId' IS DISTINCT FROM trade.league_id::text OR p_inputs->'terms' IS DISTINCT FROM terms
    OR jsonb_typeof(p_analysis->'teams') IS DISTINCT FROM 'array' OR jsonb_typeof(p_analysis->'assets') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Re-analysis must match the saved trade terms.' USING ERRCODE='22023';
  END IF;
  SELECT jsonb_build_object('estimate',to_jsonb(e),'quote',to_jsonb(q)) INTO original
    FROM public.trade_estimates e LEFT JOIN public.trade_estimate_quotes q ON q.id=e.quote_id WHERE e.trade_id=p_trade_id;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,quote_id,snapshot)
    SELECT p_trade_id,'original',e.quote_id,original FROM public.trade_estimates e WHERE e.trade_id=p_trade_id
    ON CONFLICT DO NOTHING;
  IF original IS NULL THEN
    INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(p_trade_id,'original',jsonb_build_object('estimate',NULL,'quote',NULL)) ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO public.trade_estimate_quotes(league_id,league_season_id,member_id,terms,inputs,analysis,model_version,input_version,expires_at)
    VALUES(trade.league_id,trade.league_season_id,trade.proposer_member_id,terms,p_inputs,p_analysis,'onenumber-trade-curve-v6',p_inputs->>'inputVersion',now()) RETURNING id INTO quote;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,quote_id,snapshot)
    SELECT p_trade_id,p_run,q.id,to_jsonb(q) FROM public.trade_estimate_quotes q WHERE q.id=quote;
  INSERT INTO public.trade_estimates(trade_id,quote_id) VALUES(p_trade_id,quote)
    ON CONFLICT(trade_id) DO UPDATE SET quote_id=EXCLUDED.quote_id,unavailable_reason=NULL,recorded_at=now();
  RETURN quote;
END;
$$;


-- Canonical SQL source for private.work_claim.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_claim(p_limit integer DEFAULT 64)
RETURNS SETOF private.work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_budget integer; v_count integer:=0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  FOR v_item IN SELECT * FROM private.work_items WHERE status='running' AND lease_until<=now()
    ORDER BY lease_until,id LIMIT 500 FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE private.work_items SET lease_until=now()+interval '1 second' WHERE id=v_item.id;
    PERFORM private.work_finish(v_item.id,v_item.lease_token,'Worker lease expired');
  END LOOP;
  v_budget:=greatest(0,least(p_limit,4-(SELECT count(*)::integer FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())));
  IF v_budget=0 THEN RETURN; END IF;
  WHILE v_count<v_budget LOOP
    SELECT item.* INTO v_item FROM private.work_items item
      JOIN private.work_kinds kind ON kind.kind=item.kind AND kind.retired_at IS NULL
      CROSS JOIN LATERAL (
        SELECT CASE WHEN item.kind='matchup-forecasts' THEN
          (EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=now())
            OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=now()))
          AND NOT EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=now()
            AND NOT private.matchup_forecast_refresh_pending(matchup_id)
            AND (claimed_at IS NULL OR claimed_at<now()-interval '3 minutes'))
          ELSE item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan') END AS background
      ) priority
    WHERE item.status IN ('pending','failed') AND item.due_at<=now()
      AND (item.kind NOT IN('forecast-inputs','notification-scan') OR
        (SELECT count(*) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<3)
      AND (item.kind<>'trade-revaluation' OR
        (NOT EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation'
          AND running.status='running' AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM item.league_id)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_leagues pace WHERE pace.league_id=item.league_id AND pace.next_allowed_at>now())))
    ORDER BY CASE WHEN item.kind='live-poll' THEN 0 ELSE 1 END,priority.background,CASE WHEN priority.background THEN kind.last_claimed_at END NULLS FIRST,item.due_at,item.id
    LIMIT 1 FOR UPDATE OF item SKIP LOCKED;
    EXIT WHEN NOT FOUND;
    IF v_item.kind='trade-revaluation' THEN
      IF EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation' AND running.status='running'
        AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM v_item.league_id) THEN CONTINUE; END IF;
      IF v_item.league_id IS NOT NULL THEN
        INSERT INTO private.trade_revaluation_leagues AS pace(league_id,next_allowed_at)
          VALUES(v_item.league_id,clock_timestamp()+interval '1 minute')
          ON CONFLICT(league_id) DO UPDATE SET next_allowed_at=EXCLUDED.next_allowed_at
          WHERE pace.next_allowed_at<=clock_timestamp();
        IF NOT FOUND THEN CONTINUE; END IF;
      END IF;
    END IF;
    UPDATE private.work_items item SET status='running',attempts=attempts+1,
      lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+CASE WHEN item.kind='pre-tipoff-policy' THEN interval '45 seconds' ELSE interval '5 minutes' END,
      invocation_key=NULL
      WHERE item.id=v_item.id RETURNING item.* INTO v_item;
    IF FOUND THEN
      IF v_item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan','matchup-forecasts') THEN
        UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=v_item.kind;
      END IF;
      RETURN NEXT v_item;
      v_count:=v_count+1;
    END IF;
  END LOOP;
END;
$$;


-- Canonical SQL source for private.work_execute.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_execute(p_id bigint,p_token uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_function text; v_payload jsonb; v_tipoff timestamptz; v_scope text; v_chunk jsonb; v_claim jsonb; v_started timestamptz;
  v_previous text:=coalesce(current_setting('pancake.work_id',true),'');
BEGIN
  SELECT * INTO v_item FROM private.work_items WHERE id=p_id AND lease_token=p_token AND status='running' AND lease_until>now();
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=v_item.kind AND retired_at IS NOT NULL) THEN
    UPDATE private.work_items SET status='dead',completed_at=clock_timestamp(),lease_token=NULL,lease_until=NULL,
      invocation_key=NULL,last_error='Work kind is retired' WHERE id=p_id AND lease_token=p_token;
    RETURN;
  END IF;
  SELECT function_name INTO v_function FROM private.work_kinds WHERE kind=v_item.kind;
  v_payload:=v_item.payload;
  IF v_item.kind='trade-revaluation' THEN
    v_payload:=(v_payload-'inputs')||'{"latestInputs":true}'::jsonb;
  END IF;
  IF v_item.kind IN ('forecast-inputs','refresh-views') THEN v_function:=NULL; END IF;
  IF v_item.kind='forecast-inputs' THEN
    v_started:=clock_timestamp();
    LOOP
      v_chunk:=private.complete_forecast_input_chunk();
      EXIT WHEN NOT (v_chunk->>'remaining')::boolean OR clock_timestamp()-v_started>=interval '1 second'
        OR private.turn_blocks_a_request();
    END LOOP;
    PERFORM private.work_finish(p_id,p_token);
    IF (v_chunk->>'remaining')::boolean THEN
      PERFORM private.work_enqueue('forecast-inputs',gen_random_uuid()::text,now(),'{"schedulerChunk":"forecasts"}');
    END IF;
    RETURN;
  END IF;
  IF v_item.kind='league-inventory-hint-drain' AND (v_payload->>'delay')::int=0 THEN v_function:=NULL; END IF;
  IF v_item.kind IN ('pre-tipoff','pre-tipoff-policy') THEN
    v_tipoff:=(v_payload->>'tipoffAt')::timestamptz;
    v_scope:=COALESCE(v_payload->>'leagueId','');
    IF v_tipoff<=now()-interval '1 minute' THEN RAISE EXCEPTION 'Tipoff window has closed'; END IF;
    INSERT INTO public.lineup_tipoff_dispatches(tipoff_at,scope,game_date) VALUES(v_tipoff,v_scope,(v_tipoff AT TIME ZONE 'America/New_York')::date) ON CONFLICT DO NOTHING;
    UPDATE public.lineup_tipoff_dispatches SET status='queued',token=p_token,attempts=attempts+1,
      lease_until=v_item.lease_until,error=NULL,input_revision=input_revision+(input_fingerprint IS DISTINCT FROM v_payload->>'fingerprint')::int,
      input_fingerprint=v_payload->>'fingerprint' WHERE tipoff_at=v_tipoff AND scope=v_scope;
    v_payload:=(v_payload-'fingerprint')||jsonb_build_object('token',p_token);
  END IF;
  IF v_function IS NOT NULL THEN
    PERFORM set_config('pancake.work_id',p_id::text,true);
    PERFORM public.invoke_edge_function(v_function,v_payload);
    PERFORM set_config('pancake.work_id',v_previous,true);
    RETURN;
  END IF;
  CASE v_item.kind
    WHEN 'refresh-views' THEN
      FOR v_claim IN SELECT value FROM jsonb_array_elements(public.view_refresh_work(p_params:='{"operation":"claim"}')) LOOP
        PERFORM public.view_refresh_work(p_league_id:=(v_claim->>'leagueId')::uuid,
          p_params:=v_claim||jsonb_build_object('operation','complete'));
      END LOOP;
    WHEN 'refresh-live-matchups' THEN PERFORM private.refresh_live_matchup_totals();
    WHEN 'trade-publication' THEN PERFORM private.publish_trade_changes((v_payload->>'publicationId')::uuid);
    WHEN 'setup-season-rollover' THEN PERFORM private.roll_setup_league_seasons(now());
    WHEN 'daily-stat-corrections' THEN PERFORM public.queue_daily_stat_corrections();
    WHEN 'missing-final-stats' THEN PERFORM private.reconcile_missing_final_stats(now(),(v_payload->>'beforeDate')::date);
    WHEN 'edge-invocation-reconcile' THEN PERFORM private.reconcile_edge_invocations();
    WHEN 'player-stats-hints' THEN PERFORM private.flush_player_stats_hints();
    WHEN 'league-inventory-hint-drain' THEN PERFORM private.flush_league_inventory_hints(1000);
    WHEN 'cleanup-trade-estimates' THEN PERFORM public.cleanup_trade_estimate_quotes();
    WHEN 'mock-room-expiry' THEN PERFORM public.expire_mock_draft_rooms();
    WHEN 'public-read-retention' THEN PERFORM public.public_prune_read_log();
    WHEN 'retention-prune' THEN PERFORM private.run_retention();
    ELSE RAISE EXCEPTION 'Unknown SQL work kind: %',v_item.kind;
  END CASE;
  PERFORM private.work_finish(p_id,p_token);
END;
$$;


-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE;
BEGIN
  UPDATE private.work_items SET
    status=CASE WHEN p_error IS NULL THEN 'succeeded'
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN 'failed'
      WHEN attempts>=3 THEN 'dead' ELSE 'failed' END,
    due_at=CASE WHEN p_error IS NULL THEN due_at
      WHEN kind='pre-tipoff-policy' THEN now()+interval '5 seconds'
      ELSE now()+make_interval(secs=>least(900,60*power(2,greatest(attempts-1,0))::int)) END,
    completed_at=CASE WHEN p_error IS NULL THEN now()
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN NULL
      WHEN attempts>=3 THEN now() ELSE NULL END,
    last_error=left(p_error,4000),lease_until=NULL,lease_token=NULL
  WHERE id=p_id AND status='running' AND lease_token=p_token AND lease_until>now()
  RETURNING * INTO v_item;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_item.status IN ('succeeded','dead') THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.'||v_item.status,
      v_item.kind||CASE WHEN p_error IS NULL THEN ' completed' ELSE ' failed after three attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,'error',p_error));
  END IF;
  RETURN true;
END;
$$;


-- Canonical SQL source for public.save_pick_slot_refresh.
-- One accepted call atomically publishes changed slot odds and the prices based on them, then records a no-op-safe
-- league watermark. The legacy two-save RPCs remain for the previous Edge worker during release and rollback.
CREATE OR REPLACE FUNCTION public.save_pick_slot_refresh(
  p_league_id uuid,
  p_project boolean,
  p_projection_rows jsonb,
  p_price_rows jsonb,
  p_version text,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE team_count integer; updated integer; projected integer; priced integer; current_membership text;
BEGIN
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  IF p_work_id IS NULL OR NOT EXISTS(
    SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.status='running' AND item.lease_until>now()
      AND ((item.kind='pick-slot-projections' AND item.league_id=p_league_id) OR item.kind='pick-predictions')) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'projected',0,'priced',0); END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'projected',0,'priced',0);
  END IF;
  -- League-before-picks follows member joins, drafts and trades. FOR KEY SHARE fences joins and season advances
  -- without rejecting a FAAB-only trade's FOR NO KEY UPDATE; its membership and slots still gate the publication.
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  PERFORM pick.id FROM public.draft_picks pick WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE;
  SELECT count(*),private.pick_refresh_membership(p_league_id) INTO team_count,current_membership
    FROM public.league_members member WHERE member.league_id=p_league_id;
  IF current_membership IS DISTINCT FROM p_membership THEN
    RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0);
  END IF;
  IF jsonb_typeof(p_projection_rows) IS DISTINCT FROM 'array' OR jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
      WHERE jsonb_typeof(row->'slot') IS DISTINCT FROM 'number' OR (row->>'slot')::numeric NOT BETWEEN 1 AND team_count
        OR (row->>'slot')::numeric<>trunc((row->>'slot')::numeric)
        OR jsonb_typeof(row->'odds') IS DISTINCT FROM 'array' OR jsonb_array_length(row->'odds')<>team_count
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(row->'odds') odds WHERE jsonb_typeof(odds) IS DISTINCT FROM 'number'
          OR (odds#>>'{}')::numeric NOT BETWEEN 0 AND 1)
        OR abs((SELECT sum((odds#>>'{}')::numeric) FROM jsonb_array_elements(row->'odds') odds)-1)>0.000001)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
      WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
        OR (row->>'priced')::boolean AND (
          jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
          OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
          OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
          OR abs((row->'odds'->>'early')::numeric+(row->'odds'->>'mid')::numeric+(row->'odds'->>'late')::numeric-1)>0.000001
          OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
          OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
          OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_projection_rows) row) ids
      GROUP BY id HAVING count(*)>1)
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid pick slot refresh rows.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    LEFT JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id AND NOT pick.is_used
    WHERE pick.id IS NULL) THEN
    RAISE EXCEPTION 'Projected slots name a pick this league cannot project.' USING ERRCODE='22023';
  END IF;
  IF p_project AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid
    GROUP BY pick.season_year,pick.round,(row->>'slot')::integer HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Two picks of one draft round share a projected slot.' USING ERRCODE='22023';
  END IF;
  -- Reject the whole publication if a real draft slot or projection basis moved after the compact read. A selected
  -- pick retains its historical projection basis; its real slot, rather than a fresh simulation, determines its price.
  IF EXISTS(
    WITH projection_input AS (
      SELECT (row->>'id')::uuid AS id FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
    ), price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=input.id
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR (CASE WHEN p_project AND NOT pick.is_used THEN CASE WHEN projection.id IS NOT NULL THEN p_read_at END
        ELSE pick.slot_projected_at END) IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'projected',0,'priced',0);
  END IF;

  -- A successful legacy price save has no compact-read timestamp to advance this watermark. Revalidate bands under
  -- the same lock so an earlier optimized read cannot restore them; float8 matches the workers' JavaScript wire values.
  IF EXISTS(
    WITH bands AS MATERIALIZED (
      SELECT value.round,value.draft_year,value.tier,value.trade_value
      FROM public.get_dynasty_pick_values(p_league_id) value
    ), price_input AS MATERIALIZED (
      SELECT pick.id,pick.season_year AS draft_year,pick.round,row
      FROM jsonb_array_elements(p_price_rows) row
        JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
      WHERE (row->>'priced')::boolean
    ), targets AS MATERIALIZED (
      SELECT DISTINCT draft_year,round FROM price_input
    ), resolved_bands AS MATERIALIZED (
      SELECT target.draft_year,target.round,jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
      FROM targets target JOIN LATERAL (
        SELECT band.draft_year FROM bands band WHERE band.round=target.round
        ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
      ) nearest ON true
      JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
      GROUP BY target.draft_year,target.round
    )
    SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL) THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'projected',0,'priced',0);
  END IF;

  -- Locks can wait behind a user trade, so the lease that admitted this call is checked again before publication.
  IF NOT EXISTS(
    SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.status='running' AND item.lease_until>now()
      AND ((item.kind='pick-slot-projections' AND item.league_id=p_league_id) OR item.kind='pick-predictions')) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH projection_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,(row->>'slot')::smallint AS slot,
      ARRAY(SELECT (odds#>>'{}')::real FROM jsonb_array_elements(row->'odds') WITH ORDINALITY entry(odds,ordinal) ORDER BY ordinal) AS odds
    FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
  ), price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), ids AS (
    SELECT id FROM projection_input UNION SELECT id FROM price_input
    UNION SELECT pick.id FROM public.draft_picks pick WHERE p_project AND pick.league_id=p_league_id
      AND NOT pick.is_used AND pick.slot_projection_version IS NOT NULL
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.slot ELSE pick.projected_slot END AS next_slot,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.odds ELSE pick.projected_slot_odds END AS next_odds,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN p_version
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projection_version END AS next_version,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN p_read_at
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projected_at END AS next_projected_at,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version END AS next_source,
      (p_project AND NOT pick.is_used AND (pick.projected_slot IS DISTINCT FROM projection.slot
        OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
        OR pick.slot_projection_version IS DISTINCT FROM CASE WHEN projection.id IS NOT NULL THEN p_version END)) AS projection_changed,
      (pick.predicted_tier_odds IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' END
        OR pick.predicted_trade_value IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric END
        OR pick.predicted_value_bands IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' END
        OR pick.prediction_details IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'details' END
        OR pick.prediction_version IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' END
        OR pick.prediction_source_sha256 IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN p_source_version END) AS price_changed
    FROM ids JOIN public.draft_picks pick ON pick.id=ids.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=pick.id
    LEFT JOIN price_input price ON price.id=pick.id
  ), changed AS MATERIALIZED (
    SELECT * FROM calculated WHERE projection_changed OR price_changed
  ), saved AS (
    UPDATE public.draft_picks pick SET projected_slot=changed.next_slot,projected_slot_odds=changed.next_odds,
      slot_projection_version=changed.next_version,slot_projected_at=changed.next_projected_at,
      predicted_tier_odds=changed.next_tier_odds,predicted_trade_value=changed.next_value,
      predicted_value_bands=changed.next_bands,prediction_details=changed.next_details,
      prediction_version=changed.next_prediction_version,
      predicted_at=CASE WHEN changed.next_prediction_version IS NOT NULL THEN now() ELSE NULL END,
      prediction_source_sha256=changed.next_source
    FROM changed WHERE pick.id=changed.id
    RETURNING changed.projection_changed,changed.price_changed
  )
  SELECT count(*),count(*) FILTER(WHERE projection_changed),count(*) FILTER(WHERE price_changed)
    INTO updated,projected,priced FROM saved;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    VALUES(p_league_id,p_read_at,p_source_version,1,updated>0,updated,now())
    ON CONFLICT(league_id) DO UPDATE SET read_at=EXCLUDED.read_at,source_version=EXCLUDED.source_version,
      revision=mark.revision+1,updated=EXCLUDED.updated,picks_changed=EXCLUDED.picks_changed,refreshed_at=EXCLUDED.refreshed_at;
  IF updated>0 THEN
    -- One empty draft_picks payload joins the transaction's deferred batch, preserving inventory/version ordering
    -- and the same coalescing as an ordinary per-row draft_picks change.
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'projected',projected,'priced',priced);
END;
$$;


-- Canonical SQL source for public.publish_trade_values.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.publish_trade_values(p_rows jsonb,p_picks jsonb,p_source_body text,p_fetched_at timestamptz,p_mode text,p_request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state private.trade_value_sync_state%ROWTYPE; v_matched integer; v_duplicates integer;
BEGIN
  SELECT * INTO v_state FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  IF p_mode IS NULL OR p_mode NOT IN ('live','json','csv')
    OR p_source_body IS NULL OR length(p_source_body) NOT BETWEEN 1 AND 2000000 OR p_fetched_at IS NULL OR p_fetched_at>clock_timestamp()+interval '5 minutes'
    OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_typeof(p_picks) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_rows)<>450 OR jsonb_array_length(p_picks)<>18 THEN
    RAISE EXCEPTION 'Trade value snapshot must contain 450 players and 18 picks.' USING ERRCODE='22023';
  END IF;
  IF p_mode='live' AND (p_request_id IS NULL OR p_request_id IS DISTINCT FROM v_state.request_id) THEN
    RAISE EXCEPTION 'Trade value fetch claim has expired.' USING ERRCODE='40001';
  END IF;
  IF v_state.fetched_at>=p_fetched_at THEN RETURN jsonb_build_object('stale',true); END IF;
  DROP TABLE IF EXISTS pg_temp.trade_value_players;
  CREATE TEMP TABLE trade_value_players ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(p_rows) AS row(source_id text,name text,team text,positions text[],rank integer,
      value numeric,age numeric,player_id uuid,reason text,candidate_ids uuid[]);
  DROP TABLE IF EXISTS pg_temp.trade_value_picks;
  CREATE TEMP TABLE trade_value_picks ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(p_picks) AS row(year integer,round integer,tier text,value numeric);
  IF EXISTS(SELECT 1 FROM pg_temp.trade_value_players WHERE source_id IS NULL OR btrim(name)='' OR name IS NULL
      OR rank IS NULL OR rank NOT BETWEEN 1 AND 468 OR value IS NULL OR value NOT BETWEEN 0 AND 1000
      OR cardinality(positions)=0 OR positions IS NULL OR team IS NULL)
    OR EXISTS(SELECT 1 FROM pg_temp.trade_value_picks WHERE year IS NULL OR round IS NULL OR round NOT IN(1,2)
      OR tier IS NULL OR tier NOT IN('early','mid','late') OR value IS NULL OR value NOT BETWEEN 0 AND 1000)
    OR (SELECT count(DISTINCT (year,round,tier)) FROM pg_temp.trade_value_picks)<>18
    OR (SELECT count(DISTINCT year) FROM pg_temp.trade_value_picks)<>3
    OR (SELECT max(year)-min(year) FROM pg_temp.trade_value_picks)<>2
    OR (SELECT count(DISTINCT source_id) FROM pg_temp.trade_value_players)<>450
    OR (SELECT count(DISTINCT rank) FROM pg_temp.trade_value_players)<>450 THEN
    RAISE EXCEPTION 'Trade value snapshot violates the source contract.' USING ERRCODE='22023';
  END IF;
  UPDATE pg_temp.trade_value_players stage SET player_id=review.resolved_player_id
    FROM public.trade_value_reviews review WHERE review.source_id=stage.source_id AND review.resolved_player_id IS NOT NULL;
  SELECT count(player_id)-count(DISTINCT player_id) INTO v_duplicates FROM pg_temp.trade_value_players;
  IF v_duplicates<>0 THEN RAISE EXCEPTION 'A player cannot receive two source values.' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM pg_temp.trade_value_players row LEFT JOIN public.players player ON player.id=row.player_id
    WHERE row.player_id IS NOT NULL AND player.id IS NULL) THEN
    RAISE EXCEPTION 'A matched player no longer exists.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.dynasty_rankings(source,source_rank,source_player_id,source_player_name,source_team,source_positions,
    player_id,age,scoring_format,source_url,source_metadata,trade_value,fetched_at)
  SELECT 'onenumberhoops.com',rank,source_id,name,team,positions,player_id,age,'overall',
    'https://www.onenumberhoops.com/rankings',jsonb_build_object('importMode',p_mode,'scaleDivisor',10),value,p_fetched_at
  FROM pg_temp.trade_value_players
  ON CONFLICT(source,source_rank) DO UPDATE SET source_player_id=EXCLUDED.source_player_id,
    source_player_name=EXCLUDED.source_player_name,source_team=EXCLUDED.source_team,source_positions=EXCLUDED.source_positions,
    player_id=EXCLUDED.player_id,age=EXCLUDED.age,source_metadata=EXCLUDED.source_metadata,
    trade_value=EXCLUDED.trade_value,fetched_at=EXCLUDED.fetched_at,updated_at=clock_timestamp();
  DELETE FROM public.dynasty_rankings WHERE source='onenumberhoops.com'
    AND source_rank NOT IN(SELECT rank FROM pg_temp.trade_value_players);
  DELETE FROM public.trade_value_reviews WHERE resolved_player_id IS NULL
    AND source_id NOT IN(SELECT source_id FROM pg_temp.trade_value_players WHERE player_id IS NULL);
  INSERT INTO public.trade_value_reviews(source_id,source_name,source_team,source_positions,trade_value,reason,candidate_ids,fetched_at)
  SELECT source_id,name,team,positions,value,reason,COALESCE(candidate_ids,'{}'),p_fetched_at
    FROM pg_temp.trade_value_players WHERE player_id IS NULL
  ON CONFLICT(source_id) DO UPDATE SET source_name=EXCLUDED.source_name,source_team=EXCLUDED.source_team,
    source_positions=EXCLUDED.source_positions,trade_value=EXCLUDED.trade_value,reason=EXCLUDED.reason,
    candidate_ids=EXCLUDED.candidate_ids,fetched_at=EXCLUDED.fetched_at;
  DELETE FROM public.dynasty_pick_values WHERE source='onenumberhoops.com';
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    SELECT year,round,tier,value,false,p_fetched_at FROM pg_temp.trade_value_picks
    UNION ALL SELECT year,3,tier,round(value*0.4,2),true,p_fetched_at FROM pg_temp.trade_value_picks WHERE round=2;
  SELECT count(*) INTO v_matched FROM pg_temp.trade_value_players WHERE player_id IS NOT NULL;
  UPDATE private.trade_value_sync_state SET fetched_at=p_fetched_at,source_body=p_source_body,mode=p_mode,
    matched=v_matched,content_sha256=encode(extensions.digest(p_source_body,'sha256'),'hex') WHERE id;
  INSERT INTO public.league_change_hints AS stored(league_id,topic,revision,scopes,details)
    SELECT id,'resources',1,NULL,NULL FROM public.leagues WHERE deleted_at IS NULL
    ON CONFLICT(league_id,topic) DO UPDATE SET revision=stored.revision+1,scopes=NULL,details=NULL,updated_at=clock_timestamp();
  PERFORM private.work_enqueue('pick-predictions',to_char(p_fetched_at AT TIME ZONE 'America/New_York','YYYY-MM-DD')||':'||encode(extensions.digest(p_source_body,'sha256'),'hex'),now(),
    jsonb_build_object('sourceVersion',encode(extensions.digest(p_source_body,'sha256'),'hex')));
  RETURN jsonb_build_object('players',450,'matched',v_matched,'unmatched',450-v_matched,'picks',18,'derivedPicks',9);
END;
$$;


-- Canonical SQL source for private.enqueue_cadenced_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.enqueue_cadenced_work(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_kind record; v_local timestamp; v_period timestamp;
BEGIN
  FOR v_kind IN SELECT kind,cadence,due_offset,cadence_zone,schedule_payload FROM private.work_kinds
    WHERE cadence IS NOT NULL AND retired_at IS NULL ORDER BY kind LOOP
    v_local:=p_now AT TIME ZONE v_kind.cadence_zone;
    v_period:=date_bin(v_kind.cadence,v_local,timestamp '2000-01-03 00:00');
    IF v_local>=v_period+v_kind.due_offset THEN
      PERFORM private.work_enqueue(v_kind.kind,
        CASE WHEN v_kind.cadence>=interval '1 day' THEN v_period::date::text ELSE v_period::text END,
        p_now,v_kind.schedule_payload);
    END IF;
  END LOOP;
END;
$$;


-- Canonical SQL source for private.dispatch_notification_delivery.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.dispatch_notification_delivery(p_now timestamptz,p_cycle bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item private.work_items%ROWTYPE;
BEGIN
  IF (SELECT paused FROM private.worker_controls WHERE id) THEN RETURN; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE suppressed_at IS NULL AND delivered_at IS NULL
    AND dead_lettered_at IS NULL AND available_at<=p_now) THEN RETURN; END IF;
  PERFORM private.work_enqueue('process-trades','notification-scan:'||p_cycle,p_now,
    jsonb_build_object('notificationCycle',p_cycle));
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  WITH due AS (
    SELECT id FROM private.work_items WHERE kind='process-trades' AND status IN('pending','failed') AND due_at<=p_now
      AND (SELECT count(*) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
    ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE private.work_items stored SET status='running',attempts=attempts+1,lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+interval '5 minutes',invocation_key=NULL
    FROM due WHERE stored.id=due.id RETURNING stored.* INTO item;
  IF FOUND THEN PERFORM private.work_execute(item.id,item.lease_token); END IF;
END;
$$;


-- Canonical SQL source for public.view_refresh_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_refresh_work(p_league_id uuid DEFAULT NULL, p_member_id uuid DEFAULT NULL, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued private.screen_refresh_queue%ROWTYPE; result jsonb; completed boolean;
BEGIN
  IF p_params->>'operation'='begin-trade' THEN
    RETURN to_jsonb(private.begin_trade_revaluation((p_params->>'tradeId')::uuid,p_params->>'modelVersion'));
  END IF;
  IF p_params->>'operation'='check-trade' THEN
    RETURN to_jsonb(private.refresh_queue_trade_revaluation((p_params->>'tradeId')::uuid,
      private.trade_revaluation_input_version((p_params->>'tradeId')::uuid),p_params->>'modelVersion'));
  END IF;
  IF p_params->>'operation'='trade-ready' THEN
    RETURN to_jsonb(EXISTS(SELECT 1 FROM public.trades trade WHERE trade.id=(p_params->>'tradeId')::uuid
      AND trade.status IN ('pending','accepted') AND NOT EXISTS(SELECT 1 FROM private.trade_value_publications published
        WHERE published.trade_id=trade.id AND published.input_fingerprint=p_params->>'inputFingerprint'
          AND published.model_version=p_params->>'modelVersion')));
  END IF;
  IF p_params->>'operation'='queue-trade' THEN
    RETURN to_jsonb(private.refresh_queue_trade_revaluation((p_params->>'tradeId')::uuid,
      p_params->>'inputFingerprint',p_params->>'modelVersion',p_params->'inputs'));
  END IF;
  IF p_params->>'operation'='queue-trades' THEN
    RETURN private.refresh_queue_trade_revaluations((p_params->>'seasonId')::uuid,
      (p_params->>'version')::bigint,p_params->>'modelVersion',(p_params->>'after')::uuid);
  END IF;
  IF p_params->>'operation'='publish-trade' THEN
    RETURN to_jsonb(private.refresh_trade_values(p_league_id,(p_params->>'seasonId')::uuid,
      (SELECT version FROM private.screen_refresh_queue WHERE league_season_id=(p_params->>'seasonId')::uuid),
      jsonb_build_array(jsonb_build_object('tradeId',p_params->>'tradeId','revaluation',p_params->'revaluation'))));
  END IF;
  IF COALESCE(p_params->>'operation', 'claim') = 'claim' THEN
    -- A roster write locks the league, its season, then this queue row. The refresh inserts rows whose foreign keys
    -- lock the same league and season, so it takes all three in that order or leaves the league for a later run.
    WITH candidates AS (
      SELECT due.league_season_id FROM private.screen_refresh_queue due
      JOIN public.leagues league ON league.id = due.league_id
      JOIN public.league_seasons season ON season.id = due.league_season_id
      WHERE due.dirty AND due.available_at <= now()
        AND (due.claimed_at IS NULL OR due.claimed_at < now() - interval '3 minutes')
      ORDER BY due.changed_at, due.league_season_id LIMIT LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 1), 1), 1)
      FOR KEY SHARE OF league SKIP LOCKED FOR KEY SHARE OF season SKIP LOCKED FOR UPDATE OF due SKIP LOCKED
    ), claimed AS (
      UPDATE private.screen_refresh_queue q SET claimed_at = now(), claim_token = gen_random_uuid(), claimed_version = q.version
      FROM candidates c WHERE q.league_season_id = c.league_season_id RETURNING q.*
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('leagueId', c.league_id, 'seasonId', c.league_season_id,
      'version', c.version, 'claimToken', c.claim_token)), '[]'::jsonb) INTO result FROM claimed c;
    RETURN result;
  END IF;
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR KEY SHARE;
  PERFORM 1 FROM public.league_seasons WHERE id = (p_params->>'seasonId')::uuid FOR KEY SHARE;
  SELECT * INTO queued FROM private.screen_refresh_queue WHERE league_id = p_league_id
    AND league_season_id = (p_params->>'seasonId')::uuid FOR UPDATE;
  IF NOT FOUND OR queued.claim_token IS NULL OR queued.claim_token IS DISTINCT FROM (p_params->>'claimToken')::uuid
    OR queued.claimed_version IS DISTINCT FROM (p_params->>'version')::bigint THEN RETURN 'false'; END IF;
  IF p_params->>'operation' = 'fail' THEN
    UPDATE private.screen_refresh_queue SET claim_token = NULL, claimed_at = NULL, claimed_version = NULL,
      available_at = now() + interval '1 minute', last_error = left(p_params->>'error', 1000) WHERE league_season_id = queued.league_season_id;
    RETURN 'true';
  END IF;
  IF p_params->>'operation' IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'Unknown refresh operation.' USING ERRCODE = '22023'; END IF;
  completed := queued.version = queued.claimed_version;
  IF completed THEN
    IF queued.standings_dirty THEN
      PERFORM private.refresh_standings(queued.league_id, queued.league_season_id, queued.version);
    END IF;
    PERFORM private.refresh_matchup_totals(queued.league_id, queued.league_season_id, queued.version);
    PERFORM private.refresh_player_averages(queued.league_id, queued.league_season_id, queued.version);
  END IF;
  UPDATE private.screen_refresh_queue SET dirty = NOT completed, claim_token = NULL, claimed_at = NULL,
    claimed_version = NULL, last_error = NULL,
    standings_dirty=CASE WHEN completed THEN false ELSE standings_dirty END,
    last_refreshed_at=CASE WHEN completed THEN now() ELSE last_refreshed_at END,
    available_at=now()+interval '2 minutes' WHERE league_season_id = queued.league_season_id;
  RETURN to_jsonb(completed);
END;
$$;


-- Canonical SQL source for public.get_dynasty_pick_values.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_dynasty_pick_values(p_league_id uuid)
RETURNS TABLE(draft_year integer,round integer,tier text,trade_value numeric,source text,fetched_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH league AS (
    SELECT l.*,s.id AS season_id,s.season_year,
      (SELECT count(*) FROM public.league_members WHERE league_id=l.id) AS teams
    FROM public.leagues l JOIN public.league_seasons s ON s.league_id=l.id AND s.is_current
    WHERE l.id=p_league_id AND (EXISTS(SELECT 1 FROM public.league_members WHERE league_id=l.id AND user_id=auth.uid())
      OR auth.role()='service_role')
  ), available AS MATERIALIZED (
    SELECT average.player_id,average.avg_fantasy_points FROM league
    CROSS JOIN LATERAL private.trade_value_fantasy_averages(league.id,league.season_year) average
    WHERE NOT EXISTS(SELECT 1 FROM public.roster_players roster
      WHERE roster.league_id=league.id AND roster.league_season_id=league.season_id AND roster.player_id=average.player_id)
  ), replacements AS (
    SELECT ranking.trade_value FROM available
    JOIN public.dynasty_rankings ranking ON ranking.player_id=available.player_id AND ranking.source='onenumberhoops.com'
    WHERE ranking.trade_value IS NOT NULL
    ORDER BY available.avg_fantasy_points DESC,available.player_id LIMIT 5
  ), floor AS (
    SELECT LEAST(500,COALESCE((SELECT avg(trade_value) FROM replacements),
      GREATEST(50,180.0*200/GREATEST(1,teams*roster_size)))) AS value FROM league
  ), extended AS (
    SELECT pick.draft_year,pick.round,pick.tier,pick.trade_value,pick.source,pick.derived,pick.fetched_at
    FROM public.dynasty_pick_values pick
    UNION ALL
    SELECT year.value,pick.round,pick.tier,
      round(pick.trade_value*power(LEAST(1,GREATEST(0.5,COALESCE(pick.trade_value/NULLIF(previous.trade_value,0),0.9))),
        year.value-pick.draft_year),2),pick.source,true,pick.fetched_at
    FROM public.dynasty_pick_values pick
    LEFT JOIN public.dynasty_pick_values previous ON previous.draft_year=pick.draft_year-1
      AND previous.round=pick.round AND previous.tier=pick.tier AND previous.source=pick.source
    CROSS JOIN league
    CROSS JOIN LATERAL generate_series(pick.draft_year+1,league.season_year+league.future_pick_years-1) year(value)
    WHERE pick.draft_year=(SELECT max(last.draft_year) FROM public.dynasty_pick_values last
      WHERE last.round=pick.round AND last.tier=pick.tier AND last.source=pick.source)
  )
  SELECT pick.draft_year,pick.round,pick.tier,CASE WHEN pick.round=3 THEN GREATEST(pick.trade_value,floor.value)
    ELSE pick.trade_value END,pick.source,pick.fetched_at
  FROM extended pick CROSS JOIN floor CROSS JOIN league
  WHERE pick.draft_year <= league.season_year+league.future_pick_years-1 ORDER BY pick.draft_year,pick.round,pick.tier;
$$;


CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid)
RETURNS TABLE(trade_id uuid,input_version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH context AS MATERIALIZED (
    SELECT league.id AS league_id,season.id AS season_id,season.season_year,league.roster_size,league.scoring_settings,
      league.faab_starting_budget,league.future_pick_years,(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id) AS teams,
      queued.averages_initialized
    FROM public.leagues league JOIN public.league_seasons season ON season.league_id=league.id AND season.is_current
    LEFT JOIN private.screen_refresh_queue queued ON queued.league_season_id=season.id
    WHERE league.id=p_league_id AND league.deleted_at IS NULL
  ), versions AS MATERIALIZED (
    SELECT jsonb_agg(jsonb_build_array(source,scope,revision) ORDER BY source,scope) AS value FROM (
      SELECT source,scope,sum(revision)+CASE WHEN source='public.players' AND scope=''
        THEN GREATEST(COALESCE(NULLIF(current_setting('pancake.trade_player_revision',true),'')::bigint,0)-1,0) ELSE 0 END AS revision
      FROM private.trade_input_revisions,context
      WHERE scope IN ('',context.league_id::text,context.season_id::text) GROUP BY source,scope) source
  ), temporal AS MATERIALIZED (
    SELECT jsonb_build_array((now() AT TIME ZONE 'America/New_York')::date,
      (SELECT max(fetched_at) FROM public.dynasty_rankings WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.dynasty_rankings WHERE fetched_at<now()-interval '90 days'),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<now()-interval '36 hours'),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<now()-interval '8 days'),
      (SELECT max(fetched_at) FROM public.sleeper_projection_rows WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.sleeper_projection_rows WHERE fetched_at<now()-interval '36 hours'),
      (SELECT max(fetched_at) FROM public.player_projections WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.player_projections WHERE fetched_at<now()-interval '8 days'),
      (SELECT max(game_time) FROM public.nba_games WHERE game_time<=now()),
      (SELECT max(started_at) FROM public.nba_games WHERE started_at<=now())) AS value
  ), open_trades AS MATERIALIZED (
    SELECT trade.id FROM public.trades trade WHERE trade.league_id=p_league_id AND trade.status IN ('pending','accepted')
  ), assets AS MATERIALIZED (
    SELECT item.* FROM public.trade_items item JOIN open_trades trade ON trade.id=item.trade_id
  ), asset_values AS (
    SELECT trade_id,jsonb_agg(jsonb_build_array(from_member_id,to_member_id,player_id,pick_id,faab_amount) ORDER BY id) AS value
    FROM assets GROUP BY trade_id
  ), pick_values AS (
    SELECT asset.trade_id,jsonb_agg(jsonb_build_array(pick.id,pick.season_year,pick.round,pick.current_owner_id,pick.original_owner_id,
      member.team_name,slot.pick_in_round,pick.predicted_trade_value,pick.predicted_value_bands,
      pick.prediction_version,pick.prediction_source_sha256) ORDER BY pick.id) AS value
    FROM (SELECT DISTINCT trade_id,pick_id FROM assets WHERE pick_id IS NOT NULL) asset
    JOIN public.draft_picks pick ON pick.id=asset.pick_id JOIN public.league_members member ON member.id=pick.original_owner_id
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id GROUP BY asset.trade_id
  ), balance_values AS (
    SELECT asset.trade_id,jsonb_agg(jsonb_build_array(member.id,COALESCE(balance.balance,context.faab_starting_budget)) ORDER BY member.id) AS value
    FROM (SELECT DISTINCT trade_id,from_member_id FROM assets) asset CROSS JOIN context
    JOIN public.league_members member ON member.id=asset.from_member_id AND member.league_id=context.league_id
    LEFT JOIN public.faab_balances balance ON balance.member_id=member.id AND balance.league_season_id=context.season_id
    GROUP BY asset.trade_id
  )
  SELECT trade.id,md5((jsonb_build_array('trade-inputs-v2',to_jsonb(context)||jsonb_build_object('id',trade.id),
    versions.value,asset.value,pick.value,balance.value)||temporal.value)::text)
  FROM open_trades trade CROSS JOIN context CROSS JOIN versions CROSS JOIN temporal
  LEFT JOIN asset_values asset ON asset.trade_id=trade.id LEFT JOIN pick_values pick ON pick.trade_id=trade.id
  LEFT JOIN balance_values balance ON balance.trade_id=trade.id;
$$;


CREATE OR REPLACE FUNCTION private.trade_revaluation_source_version(p_season_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH context AS MATERIALIZED (
    SELECT current_season.id,season.league_id,current_season.season_year,league.roster_size,league.scoring_settings,
      league.faab_starting_budget,league.future_pick_years,queued.averages_initialized,
      (SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id) AS teams
    FROM public.league_seasons season JOIN public.leagues league ON league.id=season.league_id AND league.deleted_at IS NULL
    JOIN public.league_seasons current_season ON current_season.league_id=league.id AND current_season.is_current
    LEFT JOIN private.screen_refresh_queue queued ON queued.league_season_id=current_season.id
    WHERE season.id=p_season_id
  ), open_trades AS MATERIALIZED (
    SELECT trade.id FROM public.trades trade JOIN context ON context.league_id=trade.league_id WHERE trade.status IN ('pending','accepted')
  ), assets AS MATERIALIZED (
    SELECT item.* FROM public.trade_items item JOIN open_trades trade ON trade.id=item.trade_id
  )
  SELECT md5(jsonb_build_array('trade-scan-v2',to_jsonb(context),
    (now() AT TIME ZONE 'America/New_York')::date,
    (SELECT jsonb_agg(id ORDER BY id) FROM open_trades),
    (SELECT jsonb_agg(jsonb_build_array(source,scope,revision) ORDER BY source,scope) FROM (
      SELECT source,scope,sum(revision)+CASE WHEN source='public.players' AND scope=''
        THEN GREATEST(COALESCE(NULLIF(current_setting('pancake.trade_player_revision',true),'')::bigint,0)-1,0) ELSE 0 END AS revision
      FROM private.trade_input_revisions WHERE scope IN ('',context.league_id::text,context.id::text)
      GROUP BY source,scope) versions),
    (SELECT jsonb_agg(jsonb_build_array(trade_id,id,from_member_id,to_member_id,player_id,pick_id,faab_amount) ORDER BY trade_id,id) FROM assets),
    (SELECT jsonb_agg(jsonb_build_array(pick.id,pick.season_year,pick.round,pick.current_owner_id,pick.original_owner_id,
      member.team_name,slot.pick_in_round,pick.predicted_trade_value,pick.predicted_value_bands,
      pick.prediction_version,pick.prediction_source_sha256) ORDER BY pick.id)
      FROM public.draft_picks pick JOIN public.league_members member ON member.id=pick.original_owner_id
      LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id
      WHERE pick.id IN(SELECT pick_id FROM assets)),
    (SELECT jsonb_agg(jsonb_build_array(member.id,COALESCE(balance.balance,context.faab_starting_budget)) ORDER BY member.id)
      FROM public.league_members member LEFT JOIN public.faab_balances balance
        ON balance.member_id=member.id AND balance.league_season_id=context.id
      WHERE member.league_id=context.league_id AND member.id IN(SELECT from_member_id FROM assets))
  )::text) FROM context WHERE EXISTS(SELECT 1 FROM open_trades);
$$;


-- Canonical SQL source for private.refresh_queue_trade_revaluations.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(p_season_id uuid,p_version bigint,p_model text,p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; source_version text; fingerprints jsonb;
BEGIN
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  WITH inputs AS MATERIALIZED (
    SELECT input.* FROM private.trade_revaluation_input_versions(selected_league) input JOIN public.trades trade ON trade.id=input.trade_id
    WHERE trade.league_season_id=p_season_id
  )
  SELECT count(*) FILTER (WHERE (p_after IS NULL OR input.trade_id>p_after)
      AND private.refresh_queue_trade_revaluation(input.trade_id,input.input_version,p_model)),
    COALESCE(jsonb_object_agg(input.trade_id,input.input_version),'{}'),private.trade_revaluation_source_version(p_season_id)
    INTO queued,fingerprints,source_version FROM inputs input;
  IF source_version IS NOT NULL AND p_model IS NOT NULL THEN
    INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
      VALUES(p_season_id,source_version,p_model,private.trade_revaluation_next_change(),fingerprints)
    ON CONFLICT(league_season_id) DO UPDATE SET source_version=EXCLUDED.source_version,model_version=EXCLUDED.model_version,
      next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
  ELSE
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
  END IF;
  RETURN jsonb_build_object('queued',queued);
END;
$$;


-- Canonical SQL source for private.retain_work_items.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.retain_work_items(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '100ms' SET statement_timeout = '3s'
AS $$
DECLARE v_count bigint;
BEGIN
  WITH victims AS (
    SELECT r.id FROM private.work_items r WHERE (r.status='succeeded' AND r.completed_at<p_now-interval '7 days')
      OR (r.status='dead' AND r.completed_at<p_now-interval '90 days')
    ORDER BY r.completed_at,r.id LIMIT 5000 FOR UPDATE OF r SKIP LOCKED
  ) DELETE FROM private.work_items r USING victims v WHERE r.id=v.id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('private.work_items',v_count);
END;
$$;


-- Canonical SQL source for private.track_trade_input_revision.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.track_trade_input_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE changed boolean; scope_query text; selected_scope text; columns text:=TG_ARGV[0]; local_revision text;
BEGIN
  IF TG_LEVEL='ROW' THEN
    IF TG_TABLE_NAME='players' THEN
      local_revision:=NULLIF(current_setting('pancake.trade_player_revision',true),'');
      PERFORM set_config('pancake.trade_player_revision',(COALESCE(local_revision::bigint,0)+1)::text,true);
      IF local_revision IS NOT NULL THEN RETURN NULL; END IF;
    END IF;
    INSERT INTO private.trade_input_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,'',pg_backend_pid(),1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
    RETURN NULL;
  END IF;
  IF TG_TABLE_SCHEMA='analytics' AND pg_trigger_depth()>1 THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' THEN
    changed:=false;
    IF TG_TABLE_NAME IN ('player_projections','fantasypros_projection_rows','sleeper_projection_rows') THEN
      SELECT (SELECT max(fetched_at) FROM trade_new) IS DISTINCT FROM (SELECT max(fetched_at) FROM trade_old) INTO changed;
    END IF;
    IF NOT changed THEN
      IF TG_TABLE_NAME='players' THEN
        SELECT EXISTS(SELECT id,display_name,first_name,last_name,nba_team,position,eligible_positions,injury_status,years_exp,headshot_url,nba_id FROM trade_new EXCEPT SELECT id,display_name,first_name,last_name,nba_team,position,eligible_positions,injury_status,years_exp,headshot_url,nba_id FROM trade_old)
          OR EXISTS(SELECT id,display_name,first_name,last_name,nba_team,position,eligible_positions,injury_status,years_exp,headshot_url,nba_id FROM trade_old EXCEPT SELECT id,display_name,first_name,last_name,nba_team,position,eligible_positions,injury_status,years_exp,headshot_url,nba_id FROM trade_new) INTO changed;
      ELSIF TG_TABLE_NAME='player_game_stats' THEN
        SELECT EXISTS(SELECT id,game_id,player_id,season_year,minutes_played,points,rebounds,assists,steals,blocks,turnovers,three_pointers_made,field_goals_made,field_goals_attempted,free_throws_made,free_throws_attempted,double_double,triple_double,did_not_play FROM trade_new EXCEPT SELECT id,game_id,player_id,season_year,minutes_played,points,rebounds,assists,steals,blocks,turnovers,three_pointers_made,field_goals_made,field_goals_attempted,free_throws_made,free_throws_attempted,double_double,triple_double,did_not_play FROM trade_old) INTO changed;
      ELSIF TG_TABLE_NAME='player_projections' THEN
        SELECT EXISTS(SELECT id,player_id,season_year,week_number,projected_stat_points,projected_rebounds,projected_assists,projected_steals,projected_blocks,projected_three_pointers_made,projected_turnovers,projected_field_goals_made,projected_field_goals_attempted,projected_free_throws_made,projected_free_throws_attempted,projected_double_doubles,projected_triple_doubles,fetched_at FROM trade_new EXCEPT SELECT id,player_id,season_year,week_number,projected_stat_points,projected_rebounds,projected_assists,projected_steals,projected_blocks,projected_three_pointers_made,projected_turnovers,projected_field_goals_made,projected_field_goals_attempted,projected_free_throws_made,projected_free_throws_attempted,projected_double_doubles,projected_triple_doubles,fetched_at FROM trade_old) INTO changed;
      ELSE
        EXECUTE format('SELECT EXISTS(SELECT %s FROM trade_new EXCEPT SELECT %s FROM trade_old) OR EXISTS(SELECT %s FROM trade_old EXCEPT SELECT %s FROM trade_new)',
          columns,columns,columns,columns) INTO changed;
      END IF;
    END IF;
    IF NOT changed THEN RETURN NULL; END IF;
  ELSIF TG_OP<>'TRUNCATE' THEN
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I)',CASE WHEN TG_OP='DELETE' THEN 'trade_old' ELSE 'trade_new' END) INTO changed;
    IF NOT changed THEN RETURN NULL; END IF;
  END IF;
  IF TG_NARGS<2 OR TG_OP='TRUNCATE' THEN
    INSERT INTO private.trade_input_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,'',pg_backend_pid(),1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
    RETURN NULL;
  ELSE
    scope_query:=CASE WHEN TG_OP<>'INSERT' THEN format('SELECT %I::text FROM trade_old',TG_ARGV[1]) ELSE '' END
      ||CASE WHEN TG_OP='UPDATE' THEN ' UNION ' ELSE '' END
      ||CASE WHEN TG_OP<>'DELETE' THEN format('SELECT %I::text FROM trade_new',TG_ARGV[1]) ELSE '' END;
  END IF;
  FOR selected_scope IN EXECUTE 'SELECT DISTINCT scope FROM ('||scope_query||') AS affected(scope) ORDER BY scope' LOOP
    INSERT INTO private.trade_input_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,selected_scope,pg_backend_pid(),1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
  END LOOP;
  RETURN NULL;
END;
$$;


REVOKE ALL ON FUNCTION public.get_pick_prediction_inputs(uuid),public.get_pick_slot_inputs(uuid),
  public.complete_pick_prediction_refresh(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_prediction_inputs(uuid),public.get_pick_slot_inputs(uuid),
  public.complete_pick_prediction_refresh(text) TO service_role;
REVOKE ALL ON FUNCTION public.queue_trade_estimate_reanalysis(text),public.get_trade_estimate_reanalysis_batch(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.queue_trade_estimate_reanalysis(text),public.get_trade_estimate_reanalysis_batch(text) TO service_role;
REVOKE ALL ON FUNCTION public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint) TO service_role;
REVOKE ALL ON FUNCTION private.pick_pricing_inputs(uuid),
  private.trade_revaluation_input_versions(uuid),private.refresh_queue_trade_revaluations(uuid,bigint,text,uuid)
FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
