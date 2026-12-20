BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';

CREATE TABLE private.pick_refresh_runs (
  path text NOT NULL CHECK(path IN ('daily','source')),
  revision text NOT NULL,
  generation text NOT NULL DEFAULT '',
  cursor uuid,
  scan_after uuid,
  scan_started boolean NOT NULL DEFAULT false,
  scan_wrapped boolean NOT NULL DEFAULT false,
  downstream_cursor uuid,
  scan_complete boolean NOT NULL DEFAULT false,
  coordinator_failures integer NOT NULL DEFAULT 0,
  coordinator_retry_pending boolean NOT NULL DEFAULT false,
  continuation_seq bigint NOT NULL DEFAULT 0,
  coverage_seq bigint NOT NULL DEFAULT 0,
  queued bigint NOT NULL DEFAULT 0,
  processed bigint NOT NULL DEFAULT 0,
  unchanged bigint NOT NULL DEFAULT 0,
  stale bigint NOT NULL DEFAULT 0,
  failed bigint NOT NULL DEFAULT 0,
  unsupported bigint NOT NULL DEFAULT 0,
  picks_changed bigint NOT NULL DEFAULT 0,
  priced bigint NOT NULL DEFAULT 0,
  stages bigint NOT NULL DEFAULT 0,
  bytes bigint NOT NULL DEFAULT 0,
  duration_ms bigint NOT NULL DEFAULT 0,
  cpu_ms bigint,
  cpu_unavailable bigint NOT NULL DEFAULT 0,
  retries bigint NOT NULL DEFAULT 0,
  last_progress_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  rearmed_at timestamptz,
  alert_state text,
  alerted_at timestamptz,
  alert_notified_at timestamptz,
  recheck_seq bigint NOT NULL DEFAULT 0,
  recheck_scheduled_seq bigint NOT NULL DEFAULT 0,
  reconcile_after uuid,
  reconcile_dirty boolean NOT NULL DEFAULT false,
  reconcile_repair boolean NOT NULL DEFAULT false,
  reconcile_seq bigint NOT NULL DEFAULT -1,
  reconcile_start_seq bigint NOT NULL DEFAULT 0,
  entrant_after uuid,
  entrants_complete boolean NOT NULL DEFAULT false,
  PRIMARY KEY(path,revision)
);
ALTER TABLE private.pick_refresh_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pick_refresh_runs FROM PUBLIC,anon,authenticated,service_role;
-- One progress record per league per daily or publication update: membership, verification decision, pricing
-- revision basis, committed save accounting, terminal state and history stage position all live here.
CREATE TABLE private.pick_refresh_league_progress (
  path text NOT NULL,
  revision text NOT NULL,
  generation text NOT NULL DEFAULT '',
  source_version text,
  league_id uuid NOT NULL,
  scanned boolean NOT NULL DEFAULT true,
  decision text CHECK(decision IS NULL OR decision IN ('priced','ineligible','unresolved','projection-only')),
  eligibility text,
  eligibility_revision bigint NOT NULL DEFAULT 0,
  unsupported boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  changed bigint NOT NULL DEFAULT 0,
  priced bigint NOT NULL DEFAULT 0,
  validated bigint NOT NULL DEFAULT 0,
  validated_ids uuid[] NOT NULL DEFAULT '{}',
  band_basis text,
  priced_revision_min bigint,
  priced_revision_max bigint,
  saved boolean NOT NULL DEFAULT false,
  terminal_state text,
  stage text,
  stage_cursor uuid,
  recovery_attempts integer NOT NULL DEFAULT 0,
  recovery_revision bigint,
  recovery_basis text,
  restart_basis text,
  defer_stage text,
  defer_cursor uuid,
  defer_count integer NOT NULL DEFAULT 0,
  defer_until timestamptz,
  defer_exhausted boolean NOT NULL DEFAULT false,
  defer_basis text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(path,revision,generation,league_id),
  FOREIGN KEY(path,revision) REFERENCES private.pick_refresh_runs(path,revision) ON DELETE CASCADE
);
ALTER TABLE private.pick_refresh_league_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pick_refresh_league_progress FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX pick_refresh_league_progress_league ON private.pick_refresh_league_progress(league_id);
CREATE INDEX pick_refresh_league_progress_decision ON private.pick_refresh_league_progress(path,revision,generation,decision);
CREATE INDEX pick_refresh_league_progress_retention ON private.pick_refresh_league_progress(path,revision,updated_at,league_id);
CREATE INDEX pick_refresh_league_progress_generation ON private.pick_refresh_league_progress(path,revision,generation,updated_at,league_id);
CREATE INDEX pick_refresh_league_progress_gaps ON private.pick_refresh_league_progress(path,revision,generation)
  WHERE band_basis='reset' OR (decision='unresolved' AND unsupported) OR defer_exhausted;
CREATE INDEX pick_refresh_league_progress_reconcile ON private.pick_refresh_league_progress(path,revision,generation,updated_at,league_id)
  WHERE decision IS NULL OR decision='unresolved' OR band_basis IS NULL OR band_basis='reset' OR NOT saved
    OR defer_exhausted OR recovery_basis IS NOT NULL;
CREATE TABLE private.pick_refresh_league_revisions (
  league_id uuid PRIMARY KEY REFERENCES public.leagues(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0
);
ALTER TABLE private.pick_refresh_league_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pick_refresh_league_revisions FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.pick_refresh_scan_cursors (
  path text PRIMARY KEY CHECK(path IN ('daily','source')),
  cursor uuid
);
ALTER TABLE private.pick_refresh_scan_cursors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pick_refresh_scan_cursors FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.work_items ADD COLUMN IF NOT EXISTS pick_metrics_attempt integer;
ALTER TABLE private.work_items ADD COLUMN IF NOT EXISTS pick_unsupported boolean NOT NULL DEFAULT false;
ALTER TABLE private.work_items ADD COLUMN IF NOT EXISTS pick_continued boolean NOT NULL DEFAULT false;
ALTER TABLE private.work_items ADD COLUMN IF NOT EXISTS pick_saved boolean NOT NULL DEFAULT false;
ALTER TABLE private.pick_slot_refresh_marks ADD COLUMN IF NOT EXISTS history_basis text;
ALTER TABLE private.pick_slot_refresh_marks ADD COLUMN IF NOT EXISTS history_count integer;
ALTER TABLE private.screen_refresh_queue ADD COLUMN IF NOT EXISTS source_analysis_date date;
UPDATE private.screen_refresh_queue queued SET source_analysis_date=(now() AT TIME ZONE 'America/New_York')::date
  WHERE EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
    AND item.key=queued.league_season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text);
CREATE TABLE private.trade_revaluation_scan_progress (
  league_season_id uuid PRIMARY KEY REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  generation text,
  model_version text,
  source_version text,
  pass text NOT NULL DEFAULT '',
  fingerprints jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_trade uuid,
  coherent boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.trade_revaluation_scan_progress ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trade_revaluation_scan_progress FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.trade_revaluation_scan_consumptions (
  league_season_id uuid PRIMARY KEY REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  generation text NOT NULL DEFAULT '',
  model_version text,
  source_version text NOT NULL,
  pass text NOT NULL DEFAULT '',
  consumed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.trade_revaluation_scan_consumptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trade_revaluation_scan_consumptions FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE private.trade_revaluation_scan_pages (
  league_season_id uuid NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  after_trade uuid NOT NULL,
  fingerprints jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_season_id, after_trade)
);
ALTER TABLE private.trade_revaluation_scan_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.trade_revaluation_scan_pages FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX pick_refresh_runs_retention ON private.pick_refresh_runs(completed_at,path,revision) WHERE completed_at IS NOT NULL;
CREATE INDEX pick_refresh_runs_pending_recheck ON private.pick_refresh_runs(path,revision,generation)
  WHERE recheck_seq>recheck_scheduled_seq OR coordinator_retry_pending;
CREATE INDEX leagues_pick_refresh_scan ON public.leagues(id) WHERE deleted_at IS NULL;
CREATE INDEX draft_picks_pick_refresh_eligible ON public.draft_picks(league_id,id) WHERE NOT is_used;
CREATE INDEX draft_picks_pick_refresh_history ON public.draft_picks(league_id,id) WHERE is_used AND round BETWEEN 1 AND 3;
CREATE INDEX work_items_pick_active ON private.work_items(kind)
  WHERE league_id IS NOT NULL AND status IN ('pending','running','failed');
CREATE INDEX work_items_pick_source_open ON private.work_items((payload->>'sourceVersion'),id)
  WHERE kind='pick-predictions' AND league_id IS NOT NULL AND status<>'succeeded';
CREATE INDEX work_items_pick_daily_open ON private.work_items((payload->>'day'),id)
  WHERE kind='pick-slot-projections' AND league_id IS NOT NULL AND status<>'succeeded';
CREATE INDEX work_items_trade_estimate_target ON private.work_items((payload->>'runVersion'),(payload->>'targetTradeId'),status)
  WHERE kind='trade-estimate';
CREATE INDEX work_items_trade_estimate_seek ON private.work_items((payload->>'runVersion'),(payload->>'seekAfterTrade'))
  WHERE kind='trade-estimate' AND payload ? 'seekAfterTrade';
CREATE INDEX trades_trade_estimate_reanalysis ON public.trades(id)
  WHERE status IN ('pending','accepted','completed');
CREATE INDEX league_seasons_pick_refresh_current ON public.league_seasons(league_id) WHERE is_current;
INSERT INTO private.retention_rules(relation_name,retention_rule,worker,run_order) VALUES
  ('private.pick_refresh_runs','Completed daily and source runs: 90 days; 1000 completed runs per batch','retain_pick_refresh_runs',161),
  ('private.pick_refresh_league_progress','Completed league progress: 90 days; 20000 rows per batch including superseded generations',NULL,162),
  ('private.pick_refresh_league_revisions','Current per-league pricing revision: retained while its league exists',NULL,163),
  ('private.pick_refresh_scan_cursors','Persistent rotation cursor per refresh path: two rows total',NULL,164),
  ('private.trade_revaluation_scan_progress','Abandoned scan prefixes: pruned by retain_pick_refresh_runs after 1 day idle when no scan is active; otherwise season-lifetime with league_seasons cascade',NULL,165),
  ('private.trade_revaluation_scan_consumptions','Final scan consumption evidence: retained for the season lifetime and removed with its league_seasons cascade',NULL,166),
  ('private.trade_revaluation_scan_pages','Bounded per-page scan evidence: removed with its scan prefix, final publication or league_seasons cascade',NULL,167)
ON CONFLICT(relation_name) DO UPDATE SET retention_rule=EXCLUDED.retention_rule,worker=EXCLUDED.worker,run_order=EXCLUDED.run_order;
INSERT INTO private.retention_status(relation_name) VALUES
  ('private.pick_refresh_runs')
ON CONFLICT(relation_name) DO NOTHING;
INSERT INTO private.work_kinds(kind,function_name) VALUES('pick-source-completion',NULL);

-- Canonical SQL source for private.pick_work_lease_current.
-- Attached children inherit the parent's lease token, not its unique invocation key.
-- Lock the invocation owner first so every attached save uses the same parent-before-child order.
-- New leaves require the current publication generation and matching league; a genuine legacy root without
-- a generation stays valid only through its own invocation and the current publication source.
CREATE OR REPLACE FUNCTION private.pick_work_lease_current(
  p_work_id bigint,
  p_league_id uuid DEFAULT NULL,
  p_require_matching_league boolean DEFAULT false,
  p_allow_legacy_root boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key','');
  owner_token uuid; current_source text; v_item private.work_items%ROWTYPE;
BEGIN
  IF invocation IS NOT NULL THEN
    SELECT owner.lease_token INTO owner_token FROM private.work_items owner
      WHERE owner.invocation_key=invocation::uuid AND owner.status='running' AND owner.lease_until>clock_timestamp()
        AND owner.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  SELECT * INTO v_item FROM private.work_items item WHERE item.id=p_work_id AND item.status='running'
    AND item.lease_until>clock_timestamp() AND item.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Modern attached children carry the parent's token without a key of their own, so a missing header cannot
  -- authenticate them; genuine legacy rows have neither an invocation key nor a keyed owner on their token.
  -- Children attached by the modern batch path carry positive owner identity. After cascading owner deletion no
  -- keyed owner remains, so absence of an owner can no longer be treated as legacy; marker-less rows keep legacy support.
  IF v_item.invocation_key IS NULL AND NULLIF(v_item.payload->>'ownerInvocation','') IS NOT NULL THEN
    IF invocation IS NULL OR v_item.payload->>'ownerInvocation' IS DISTINCT FROM invocation THEN RETURN false; END IF;
  END IF;
  IF invocation IS NULL THEN
    IF EXISTS(SELECT 1 FROM private.work_items owner WHERE owner.lease_token=v_item.lease_token
      AND owner.invocation_key IS NOT NULL AND owner.status='running' AND owner.lease_until>clock_timestamp()) THEN
      RETURN false;
    END IF;
  ELSIF v_item.lease_token IS DISTINCT FROM owner_token THEN
    RETURN false;
  END IF;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  -- A save must name its league; a coordinator or legacy root cannot satisfy a league-bound save.
  IF p_league_id IS NULL THEN
    IF p_require_matching_league THEN RETURN false; END IF;
    IF v_item.kind='pick-slot-projections' THEN RETURN true; END IF;
    RETURN COALESCE(v_item.payload->>'sourceVersion'=current_source
      AND (COALESCE(v_item.payload->>'generation','')=COALESCE(private.pick_source_generation(),'')
        OR (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL
          AND invocation IS NOT NULL AND v_item.invocation_key=invocation::uuid)),false);
  END IF;
  IF v_item.league_id IS NULL THEN
    -- The released atomic save passes its keyed root work id for every league. Identify that call positively:
    -- current source and either the old missing generation or the current generation; history and other saves stay fenced.
    IF p_require_matching_league AND p_allow_legacy_root AND v_item.invocation_key IS NOT NULL THEN
      IF v_item.kind='pick-predictions' AND v_item.payload->>'sourceVersion'=current_source
        AND (COALESCE(v_item.payload->>'generation','')=''
          OR v_item.payload->>'generation'=COALESCE(private.pick_source_generation(),'')) THEN RETURN true; END IF;
    END IF;
    RETURN false;
  END IF;
  IF v_item.league_id IS DISTINCT FROM p_league_id THEN RETURN false; END IF;
  IF v_item.kind='pick-slot-projections' THEN
    RETURN true;
  END IF;
  RETURN COALESCE(v_item.payload->>'sourceVersion'=current_source
    AND COALESCE(v_item.payload->>'generation','')=COALESCE(private.pick_source_generation(),'')
    AND v_item.league_id=p_league_id,false);
END;
$$;


-- Shared admission for every pick queue producer. A transaction-scoped advisory lock holds the active pick window at
-- most 64 items total, 32 leaf units per path and 16 coordinators, leaving one total slot for the next coordinator.
CREATE OR REPLACE FUNCTION private.pick_work_enqueue(p_kind text,p_key text,p_due_at timestamptz,p_payload jsonb,p_league_id uuid,
  p_releasing_work_id bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_leaf_total integer; v_coord_total integer; v_path_total integer; v_result bigint; v_blocked boolean:=false;
BEGIN
  -- The transaction lock stays visible through commit so concurrent producers cannot both claim the last slot.
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=p_kind AND retired_at IS NOT NULL) THEN v_blocked:=true;
  ELSIF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND key=p_key) THEN v_blocked:=true;
  ELSIF EXISTS(SELECT 1 FROM private.work_items WHERE kind=p_kind AND status IN ('pending','running','failed')
    AND id IS DISTINCT FROM p_releasing_work_id
    AND md5(payload::text)=md5(p_payload::text)) THEN v_blocked:=true;
  END IF;
  IF NOT v_blocked THEN
    SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
      count(*) FILTER (WHERE item.league_id IS NULL),
      count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind=p_kind)
      INTO v_leaf_total,v_coord_total,v_path_total
      FROM private.work_items item
      WHERE item.kind IN ('pick-slot-projections','pick-predictions')
        AND item.status IN ('pending','running','failed');
    IF p_league_id IS NOT NULL THEN
      IF v_path_total>=32 OR v_leaf_total+v_coord_total>=(CASE WHEN v_coord_total>0 AND p_releasing_work_id IS NULL THEN 63 ELSE 64 END) THEN v_blocked:=true; END IF;
    ELSIF v_leaf_total+v_coord_total>=64 OR v_coord_total>=16 THEN
      v_blocked:=true;
    END IF;
  END IF;
  IF NOT v_blocked THEN v_result:=private.work_enqueue(p_kind,p_key,p_due_at,p_payload,p_league_id); END IF;
  RETURN v_result;
END;
$$;


-- A publication generation distinguishes a new publication of the same content digest from duplicate delivery.
CREATE OR REPLACE FUNCTION private.pick_source_generation()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT to_char(state.fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')
    FROM private.trade_value_sync_state state WHERE state.id),'');
$$;


-- Page-scoped membership guard for historical repricing: the league's roster, this page's picks and the league's
-- slot-refresh revision. It bounds the slot lookup to the page instead of every pick in the league.
CREATE OR REPLACE FUNCTION private.pick_pricing_page_membership(p_league_id uuid,p_pick_ids uuid[])
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT md5(
    (SELECT COALESCE(string_agg(member.id::text,',' ORDER BY member.id),'')
      FROM public.league_members member WHERE member.league_id=p_league_id)
    || '|' ||
    (SELECT COALESCE(string_agg(concat_ws(':',pick.id,pick.season_year,pick.round,pick.original_owner_id,
      pick.current_owner_id,pick.is_used,slot.pick_in_round),',' ORDER BY pick.id),'')
    FROM public.draft_picks pick
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
      WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) slot ON true
    WHERE pick.league_id=p_league_id AND pick.id=ANY(p_pick_ids))
    || '|' || COALESCE((SELECT mark.revision::text FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id),'0')
  );
$$;


-- Atomically reserve one extra source-driven trade re-analysis allowance per season and Eastern day. The queue row
-- lock serializes modern, legacy, replacement and retry enqueues, so the nightly schedule is.rearmed at most once.
CREATE OR REPLACE FUNCTION private.reserve_trade_reanalysis_day(p_season_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_day date:=(now() AT TIME ZONE 'America/New_York')::date; v_reserved uuid;
BEGIN
  UPDATE private.screen_refresh_queue queued SET source_analysis_date=v_day
    WHERE queued.league_season_id=p_season_id
      AND queued.source_analysis_date IS DISTINCT FROM v_day
    RETURNING queued.league_season_id INTO v_reserved;
  IF v_reserved IS NULL THEN RETURN false; END IF;
  UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
    FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=p_season_id
      AND trade.status IN ('pending','accepted');
  RETURN true;
END;
$$;


-- Role-independent effective dynasty pick values for internal pricing checks. Public access stays behind the
-- guarded public wrapper, while scheduler and expiry work without JWT claims see the same bands as a worker save.
CREATE OR REPLACE FUNCTION private.pick_dynasty_values(p_league_id uuid)
RETURNS TABLE(draft_year integer,round integer,tier text,trade_value numeric,source text,fetched_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH league AS (
    SELECT l.*,s.id AS season_id,s.season_year,
      (SELECT count(*) FROM public.league_members WHERE league_id=l.id) AS teams
    FROM public.leagues l JOIN public.league_seasons s ON s.league_id=l.id AND s.is_current
    WHERE l.id=p_league_id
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


-- Canonical SQL source for public.get_dynasty_pick_values.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_dynasty_pick_values(p_league_id uuid)
RETURNS TABLE(draft_year integer,round integer,tier text,trade_value numeric,source text,fetched_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT value.draft_year,value.round,value.tier,value.trade_value,value.source,value.fetched_at
  FROM private.pick_dynasty_values(p_league_id) value
  WHERE EXISTS(SELECT 1 FROM public.leagues l JOIN public.league_seasons s ON s.league_id=l.id AND s.is_current
    WHERE l.id=p_league_id AND (EXISTS(SELECT 1 FROM public.league_members WHERE league_id=l.id AND user_id=auth.uid())
      OR auth.role()='service_role'));
$$;


-- Effective pricing bands digest shared by saves, completion and recovery, independent of caller claims.
CREATE OR REPLACE FUNCTION private.pick_band_digest(p_league_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
  FROM private.pick_dynasty_values(p_league_id);
$$;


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


-- The single completion rule for daily and source updates. A league is done only when its committed evidence
-- matches the current pricing revision and effective bands, covers every eligible pick, and removed slots are clean.
CREATE OR REPLACE FUNCTION private.pick_league_state(p_path text,p_revision text,p_generation text,p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.pick_refresh_league_progress%ROWTYPE; v_revision bigint:=0; v_basis text; v_total integer:=0;
  v_missing integer:=0; v_cleanup boolean; v_state text; v_has_picks boolean; v_unsupported boolean; v_coverage jsonb;
  v_expected_source text;
BEGIN
  SELECT * INTO v_row FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id;
  -- Daily retires a soft-deleted or seasonless league; the released source rule keeps soft-deleted leagues that
  -- still have a season because source admission, pricing, coverage and release all include them. A league with no
  -- seasons is retired on both paths, matching source admission and legacy completion.
  IF NOT EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=p_league_id)
    OR NOT EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=p_league_id)
    OR (p_path='daily' AND EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=p_league_id AND league.deleted_at IS NOT NULL)) THEN
    RETURN jsonb_build_object('state','done','basis',NULL,'revision',NULL,'total',0,'missing',0,'cleanup',false,
      'unsupported',false,'removed',true,'projectionOnly',false);
  END IF;
  SELECT COALESCE(rev.revision,0) INTO v_revision FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=p_league_id;
  v_revision:=COALESCE(v_revision,0);
  SELECT state.content_sha256 INTO v_expected_source FROM private.trade_value_sync_state state WHERE state.id;
  v_basis:=private.pick_band_digest(p_league_id);
  IF p_path='daily' AND (SELECT count(*) FROM public.league_members member WHERE member.league_id=p_league_id)<2 THEN
    RETURN jsonb_build_object('state','done','basis',v_basis,'revision',v_revision,'total',0,'missing',0,'cleanup',false,'unsupported',false);
  END IF;
  v_cleanup:=private.pick_cleanup_gap(p_league_id);
  v_has_picks:=EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3);
  IF p_path='source' THEN
    v_coverage:=private.pick_source_coverage(p_league_id,p_revision);
    v_total:=(v_coverage->>'total')::int;
    v_missing:=(v_coverage->>'missing')::int;
  ELSE
    v_coverage:=private.pick_source_coverage(p_league_id,v_expected_source);
    v_total:=(v_coverage->>'total')::int;
    v_missing:=(v_coverage->>'missing')::int;
  END IF;
  v_unsupported:=v_row.path IS NOT NULL AND v_row.decision='unresolved' AND v_row.unsupported
    AND v_row.eligibility_revision>=v_revision;
  IF v_unsupported THEN v_state:='unsupported';
  ELSIF v_cleanup THEN v_state:='cleanup';
  ELSIF v_total=0 AND NOT v_has_picks THEN v_state:='done';
  ELSIF v_total=0 AND v_row.saved AND v_row.decision IN ('ineligible','priced')
    AND v_row.band_basis IS NOT NULL AND v_row.band_basis<>'reset' THEN v_state:='done';
  ELSIF v_row.path IS NULL THEN v_state:='missing';
  ELSIF v_row.band_basis='reset' OR v_row.band_basis IS DISTINCT FROM v_basis
    OR (p_path='daily' AND v_row.source_version IS DISTINCT FROM v_expected_source)
    OR v_row.priced_revision_min IS NULL OR v_row.priced_revision_max IS NULL
    OR v_row.priced_revision_min<>v_revision OR v_row.priced_revision_max<>v_revision THEN
    v_state:=CASE WHEN NOT v_row.saved THEN 'missing' ELSE 'stale' END;
  ELSIF NOT v_row.saved THEN v_state:='missing';
  ELSIF v_total=0 THEN v_state:='done';
  ELSIF p_path='daily' AND v_row.decision='projection-only' THEN v_state:='done';
  ELSIF v_missing=0 AND v_row.validated>=v_total THEN v_state:='done';
  ELSE v_state:='pending';
  END IF;
  RETURN jsonb_build_object('state',v_state,'basis',v_basis,'revision',v_revision,'total',v_total,
    'missing',v_missing,'cleanup',v_cleanup,'unsupported',v_row.unsupported,
    'decision',v_row.decision,'saved',v_row.saved,'validated',v_row.validated,
    'band_basis',v_row.band_basis,'removed',false,
    'projectionOnly',(p_path='daily' AND v_row.decision='projection-only'));
END;
$$;


-- Shared durable recovery allowance for continuation and reconciliation. It locks the progress row, checks the
-- effective-basis attempt and run-scoped sequence, and returns the next charge for the caller to record only after
-- a runnable successor is created. Denials are idempotent and never advance the sequence.
CREATE OR REPLACE FUNCTION private.pick_recovery_allowance(
  p_path text,p_revision text,p_generation text,p_league_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.pick_refresh_league_progress%ROWTYPE; v_state jsonb; v_identity text;
  v_attempt integer; v_total integer; v_stored text; v_revision bigint; v_same boolean;
  v_stored_attempt integer; v_stored_total integer;
BEGIN
  SELECT * INTO v_row FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false,'allowed',false); END IF;
  v_state:=private.pick_league_state(p_path,p_revision,COALESCE(p_generation,''),p_league_id);
  v_revision:=COALESCE((v_state->>'revision')::bigint,v_row.recovery_revision);
  v_identity:=p_revision||':'||COALESCE(p_generation,'')||':'||(v_state->>'revision')||':'||(v_state->>'basis');
  v_same:=COALESCE(v_row.recovery_basis,'') LIKE v_identity||'|%';
  IF v_same THEN
    v_stored_total:=COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',2),'')::integer,0);
    v_stored_attempt:=COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',3),'')::integer,v_row.recovery_attempts);
  ELSE
    v_stored_total:=COALESCE(NULLIF(split_part(COALESCE(v_row.recovery_basis,''),'|',2),'')::integer,
      v_row.recovery_attempts,0);
    v_stored_attempt:=0;
  END IF;
  IF (v_same AND v_stored_attempt>=3) OR v_stored_total>=9 THEN
    IF v_row.band_basis IS DISTINCT FROM 'reset' OR v_row.recovery_revision IS DISTINCT FROM v_revision THEN
      UPDATE private.pick_refresh_league_progress SET band_basis='reset',recovery_revision=v_revision,updated_at=now()
        WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
    END IF;
    RETURN jsonb_build_object('found',true,'allowed',false,'exhausted',true,'duplicate',true,
      'attempt',v_stored_attempt,'total',v_stored_total,'stored',v_row.recovery_basis,
      'revision',v_revision,'identity',v_identity);
  END IF;
  IF v_same THEN
    v_attempt:=v_stored_attempt+1; v_total:=v_stored_total+1;
  ELSE
    v_attempt:=1; v_total:=v_stored_total+1;
  END IF;
  v_stored:=v_identity||'|'||v_total||'|'||v_attempt;
  RETURN jsonb_build_object('found',true,'allowed',true,'exhausted',false,'duplicate',false,
    'attempt',v_attempt,'total',v_total,'identity',v_identity,'stored',v_stored,'revision',v_revision);
END;
$$;


-- Requeue one league for the shared completion rule when proof is absent or stale. Durable attempts live on the
-- progress record (not queue keys that age out), keyed per effective revision and band basis, capped at three.
CREATE OR REPLACE FUNCTION private.pick_schedule_recheck(p_path text,p_revision text,p_generation text,p_league_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state jsonb; v_decision jsonb; v_attempt integer; v_total integer; v_stored text; v_expected_source text;
  v_work bigint; v_old_terminal text; v_old_changed bigint;
BEGIN
  -- Match the stable run-before-progress lock order used by saves and terminal outcomes.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=p_path AND run.revision=p_revision
    AND (p_path<>'source' OR run.generation=COALESCE(p_generation,'')) FOR UPDATE;
  v_state:=private.pick_league_state(p_path,p_revision,p_generation,p_league_id);
  IF v_state->>'state'='done' AND COALESCE((v_state->>'removed')::boolean,false) THEN
    -- Retire removed league rows with complete terminal evidence so candidate filters no longer select them; a later
    -- restoration or season change makes the removed basis differ from the live digest and schedules them again.
    UPDATE private.pick_refresh_league_progress progress SET decision='ineligible',saved=true,band_basis='removed',
      priced_revision_min=0,priced_revision_max=0,defer_stage=NULL,defer_cursor=NULL,defer_count=0,defer_until=NULL,
      defer_exhausted=false,defer_basis=NULL,
      recovery_attempts=0,
      recovery_basis=CASE WHEN progress.recovery_basis IS NOT NULL
        THEN split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)||'|0'
        ELSE NULL END,updated_at=now()
      WHERE progress.path=p_path AND progress.revision=p_revision
        AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id;
    RETURN true;
  END IF;
  IF v_state->>'state'='done' THEN
    UPDATE private.pick_refresh_league_progress progress
      SET decision=CASE WHEN COALESCE((v_state->>'projectionOnly')::boolean,false) THEN 'projection-only'
          WHEN COALESCE((v_state->>'total')::int,0)>0 THEN 'priced' ELSE 'ineligible' END,
        saved=true,band_basis=COALESCE(v_state->>'basis',band_basis),
        priced_revision_min=COALESCE((v_state->>'revision')::bigint,priced_revision_min),
        priced_revision_max=COALESCE((v_state->>'revision')::bigint,priced_revision_max),
        defer_stage=NULL,defer_cursor=NULL,defer_count=0,defer_until=NULL,defer_exhausted=false,defer_basis=NULL,
        recovery_attempts=0,
        recovery_basis=CASE WHEN progress.recovery_basis IS NOT NULL
          THEN split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)||'|0'
          ELSE NULL END,
        updated_at=now()
      WHERE progress.path=p_path AND progress.revision=p_revision
        AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id
        AND (progress.decision IS NULL OR progress.decision='unresolved'
          OR progress.band_basis IS DISTINCT FROM COALESCE(v_state->>'basis',progress.band_basis)
          OR (progress.recovery_basis IS NOT NULL AND progress.recovery_basis NOT LIKE '%|0'));
    RETURN true;
  END IF;
  IF v_state->>'state'='unsupported' THEN RETURN false; END IF;
  -- A changed effective band basis (including a floor-only change without a numeric revision bump) rearms a
  -- deferral-exhausted league so corrected inputs become runnable again.
  UPDATE private.pick_refresh_league_progress progress SET defer_stage=NULL,defer_cursor=NULL,defer_count=0,
    defer_until=NULL,defer_exhausted=false,defer_basis=NULL,updated_at=now()
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id
      AND progress.defer_exhausted
      AND (progress.band_basis='reset' OR (progress.defer_basis IS NOT NULL
        AND progress.defer_basis IS DISTINCT FROM private.pick_band_digest(p_league_id)));
  IF EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress WHERE progress.path=p_path
    AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
    AND progress.league_id=p_league_id AND progress.defer_exhausted) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind=CASE WHEN p_path='source' THEN 'pick-predictions' ELSE 'pick-slot-projections' END
    AND active.league_id=p_league_id AND active.status IN ('pending','running','failed')
    AND (CASE WHEN p_path='source' THEN active.payload->>'sourceVersion'=p_revision
        AND COALESCE(active.payload->>'generation','')=COALESCE(p_generation,'')
      ELSE active.payload->>'day'=p_revision
      END)) THEN
    RETURN false;
  END IF;
  IF p_path='daily' THEN
    SELECT state.content_sha256 INTO v_expected_source FROM private.trade_value_sync_state state WHERE state.id;
    IF v_expected_source IS NOT NULL THEN
      SELECT progress.terminal_state,progress.changed INTO v_old_terminal,v_old_changed
        FROM private.pick_refresh_league_progress progress
        WHERE progress.path='daily' AND progress.revision=p_revision AND progress.generation=''
          AND progress.league_id=p_league_id
          AND progress.source_version IS NOT NULL AND progress.source_version IS DISTINCT FROM v_expected_source
        FOR UPDATE;
      IF FOUND THEN
        IF v_old_terminal IS NOT NULL THEN
          -- Reverse the prior terminal contribution atomically before clearing it so one league is never counted twice.
          UPDATE private.pick_refresh_runs run SET
            processed=run.processed-CASE WHEN v_old_terminal='processed' THEN 1 ELSE 0 END,
            unchanged=run.unchanged-CASE WHEN v_old_terminal='processed' AND v_old_changed=0 THEN 1 ELSE 0 END,
            stale=run.stale-CASE WHEN v_old_terminal='stale' THEN 1 ELSE 0 END,
            failed=run.failed-CASE WHEN v_old_terminal='failed' THEN 1 ELSE 0 END,
            unsupported=run.unsupported-CASE WHEN v_old_terminal='unsupported' THEN 1 ELSE 0 END,
            updated_at=now()
            WHERE run.path='daily' AND run.revision=p_revision AND run.generation='';
        END IF;
        UPDATE private.pick_refresh_league_progress progress SET stage='current',stage_cursor=NULL,
          source_version=NULL,priced_revision_min=NULL,priced_revision_max=NULL,validated=0,validated_ids='{}'::uuid[],
          decision=NULL,terminal_state=NULL,band_basis='reset',updated_at=now()
          WHERE progress.path='daily' AND progress.revision=p_revision AND progress.generation=''
            AND progress.league_id=p_league_id;
      END IF;
    END IF;
  END IF;
  v_decision:=private.pick_recovery_allowance(p_path,p_revision,p_generation,p_league_id);
  IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN false; END IF;
  v_attempt:=(v_decision->>'attempt')::integer;
  v_total:=(v_decision->>'total')::integer;
  v_stored:=v_decision->>'stored';
  IF p_path='daily' THEN
    v_work:=private.pick_work_enqueue('pick-slot-projections',
      (p_revision)||':recover:'||p_league_id::text||':'||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'day',p_revision),p_league_id);
  ELSE
    v_work:=private.pick_work_enqueue('pick-predictions',
      'source:'||p_revision||':'||COALESCE(p_generation,'')||':recover:'||p_league_id::text||':'
        ||(v_state->>'revision')||':'||(v_state->>'basis')||':'||v_attempt::text||':'||v_total::text,
      now(),jsonb_build_object('leagueId',p_league_id,'sourceVersion',p_revision,
        'generation',COALESCE(p_generation,'')),p_league_id);
  END IF;
  IF v_work IS NULL THEN RETURN false; END IF;
  UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_attempt,
    recovery_revision=COALESCE((v_state->>'revision')::bigint,recovery_revision),
    recovery_basis=v_stored,updated_at=now()
    WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
  RETURN false;
END;
$$;


-- Bounded hybrid reconciliation over raw indexed progress pages. Each page examines at most its limit of primary-key
-- ordered progress rows, advances the cursor through skipped or excluded rows, and evaluates band digests only for
-- the bounded raw page (exhausted rows never force an unbounded pre-LIMIT scan). A run closes only from durable
-- evidence covering the current recheck sequence.
CREATE OR REPLACE FUNCTION private.pick_reconcile_page(p_path text,p_revision text,p_generation text,p_limit integer DEFAULT 32)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row record; v_run private.pick_refresh_runs%ROWTYPE; v_limit integer:=LEAST(GREATEST(p_limit,1),64);
  v_count integer:=0; v_batch integer:=0; v_last uuid; v_more_raw boolean:=false;
  v_dirty boolean:=false; v_repair boolean:=false; v_has_work boolean;
  v_pass_dirty boolean; v_pass_repair boolean; v_start_seq bigint; v_work bigint;
BEGIN
  SELECT * INTO v_run FROM private.pick_refresh_runs run
    WHERE run.path=p_path AND run.revision=p_revision
      AND (p_path='daily' OR run.generation=COALESCE(p_generation,''))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_start_seq:=v_run.reconcile_start_seq;
  IF v_run.reconcile_after IS NOT NULL AND v_run.reconcile_start_seq IS DISTINCT FROM v_run.recheck_seq THEN
    -- A correction landed between pages; the old prefix cannot certify the newer sequence, so restart.
    UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
      reconcile_start_seq=recheck_seq,updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    v_run.reconcile_after:=NULL; v_run.reconcile_dirty:=false; v_run.reconcile_repair:=false;
    v_run.reconcile_start_seq:=v_run.recheck_seq; v_start_seq:=v_run.recheck_seq;
  ELSIF v_run.reconcile_after IS NULL AND v_run.reconcile_start_seq IS DISTINCT FROM v_run.recheck_seq THEN
    v_start_seq:=v_run.recheck_seq;
  END IF;
  IF v_run.reconcile_seq>=v_run.recheck_seq AND v_run.reconcile_after IS NULL THEN RETURN true; END IF;
  FOR v_row IN
    WITH raw AS MATERIALIZED (
      SELECT progress.* FROM private.pick_refresh_league_progress progress
      WHERE progress.path=p_path AND progress.revision=p_revision AND progress.generation=COALESCE(p_generation,'')
        AND (v_run.reconcile_after IS NULL OR progress.league_id>v_run.reconcile_after)
      ORDER BY progress.league_id
      LIMIT 129
    )
    SELECT raw.league_id,
      (raw.decision IS NULL OR raw.decision='unresolved' OR raw.band_basis IS NULL
        OR raw.band_basis='reset' OR NOT raw.saved OR raw.defer_exhausted) AS outstanding,
      CASE WHEN (raw.decision IS NULL OR raw.decision='unresolved' OR raw.band_basis IS NULL
        OR raw.band_basis='reset' OR NOT raw.saved OR raw.defer_exhausted) THEN
        EXISTS(SELECT 1 FROM public.leagues league WHERE league.id=raw.league_id
          AND (league.deleted_at IS NULL OR p_path='source'))
        AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=raw.league_id)
        AND (NOT raw.defer_exhausted OR raw.band_basis='reset'
          OR (raw.defer_basis IS NOT NULL AND raw.defer_basis IS DISTINCT FROM private.pick_band_digest(raw.league_id)))
        AND NOT (raw.decision='unresolved' AND raw.unsupported
          AND raw.eligibility_revision>=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
            WHERE rev.league_id=raw.league_id),0))
        AND NOT (raw.recovery_basis IS NOT NULL AND COALESCE(raw.decision,'unresolved')='unresolved' AND (
          (raw.recovery_basis LIKE p_revision||':'||COALESCE(p_generation,'')||':'||
              COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
                WHERE rev.league_id=raw.league_id),0)::text||':'||private.pick_band_digest(raw.league_id)||'|%'
            AND COALESCE(NULLIF(split_part(raw.recovery_basis,'|',3),'')::integer,
              raw.recovery_attempts,0)>=3)
          OR COALESCE(NULLIF(split_part(raw.recovery_basis,'|',2),'')::integer,0)>=9))
      ELSE false END AS actionable
    FROM raw ORDER BY raw.league_id
  LOOP
    v_batch:=v_batch+1;
    IF v_batch>128 THEN v_more_raw:=true; EXIT; END IF;
    IF v_row.outstanding AND NOT v_row.actionable THEN
      v_last:=v_row.league_id; CONTINUE;
    END IF;
    IF v_count>=v_limit THEN v_more_raw:=true; EXIT; END IF;
    v_last:=v_row.league_id; v_count:=v_count+1;
    IF NOT private.pick_schedule_recheck(p_path,p_revision,p_generation,v_row.league_id) THEN
      -- A refusal (capacity or an active same-league unit) must stay durable so bounded drainage retries it.
      v_dirty:=true; v_repair:=true;
    END IF;
  END LOOP;
  IF p_path='daily' THEN
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NOT NULL AND item.payload->>'day'=p_revision
      AND item.status IN ('pending','running','failed')) INTO v_has_work;
  ELSE
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.league_id IS NOT NULL AND item.payload->>'sourceVersion'=p_revision
      AND COALESCE(item.payload->>'generation','')=COALESCE(p_generation,'')
      AND item.status IN ('pending','running','failed')) INTO v_has_work;
  END IF;
  v_pass_dirty:=v_run.reconcile_dirty OR v_dirty;
  v_pass_repair:=v_run.reconcile_repair OR v_repair;
  IF v_more_raw THEN
    UPDATE private.pick_refresh_runs SET reconcile_after=v_last,reconcile_dirty=v_pass_dirty,
      reconcile_repair=v_pass_repair,reconcile_start_seq=v_start_seq,
      coordinator_failures=CASE WHEN v_run.reconcile_after IS NOT NULL AND v_last IS DISTINCT FROM v_run.reconcile_after THEN 0 ELSE coordinator_failures END,
      coordinator_retry_pending=CASE WHEN v_run.reconcile_after IS NOT NULL AND v_last IS DISTINCT FROM v_run.reconcile_after THEN false ELSE coordinator_retry_pending END,
      alert_state=CASE WHEN v_run.reconcile_after IS NOT NULL AND v_last IS DISTINCT FROM v_run.reconcile_after AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      updated_at=now()
      WHERE path=p_path AND revision=p_revision;
    IF NOT v_has_work THEN
      IF p_path='daily' THEN
        v_work:=private.pick_work_enqueue('pick-slot-projections',
          p_revision||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      ELSE
        v_work:=private.pick_work_enqueue('pick-predictions',
          'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
          jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
            'coordinator',true,'reconcileToken',txid_current()::text),NULL);
      END IF;
      IF v_work IS NULL THEN
        UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
          WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
      END IF;
    END IF;
    RETURN false;
  END IF;
  IF NOT v_pass_dirty THEN
    -- The run row is locked for the whole pass and the starting sequence must still be current, so an
    -- interleaved correction can never be certified by an older prefix.
    UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
      reconcile_seq=v_run.recheck_seq,recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),coordinator_failures=0,coordinator_retry_pending=false,
      alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
      alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
      alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND recheck_seq=v_start_seq;
    RETURN FOUND;
  END IF;
  UPDATE private.pick_refresh_runs SET reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,
    reconcile_start_seq=recheck_seq,updated_at=now()
    WHERE path=p_path AND revision=p_revision;
  IF v_pass_repair AND NOT v_has_work THEN
    IF p_path='daily' THEN
      v_work:=private.pick_work_enqueue('pick-slot-projections',
        p_revision||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('day',p_revision,'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    ELSE
      v_work:=private.pick_work_enqueue('pick-predictions',
        'source:'||p_revision||':'||COALESCE(p_generation,'')||':reconcile-next:'||txid_current()::text,now(),
        jsonb_build_object('sourceVersion',p_revision,'generation',COALESCE(p_generation,''),
          'coordinator',true,'reconcileToken',txid_current()::text),NULL);
    END IF;
    IF v_work IS NULL THEN
      UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
        WHERE path=p_path AND revision=p_revision AND (p_path<>'source' OR generation=COALESCE(p_generation,''));
    END IF;
  END IF;
  RETURN false;
END;
$$;


DROP FUNCTION private.pick_pricing_inputs(uuid);

-- Shared pick-pricing read for the daily and source-publication workers.
-- Each distinct draft year and round resolves its nearest bands once for that pair. Historical pages cover all used
-- picks, including removed-slot picks that need price cleanup; the default keeps the released all-pick result.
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
        AND (p_scope='history' OR NOT pick.is_used OR slot.pick_in_round IS NOT NULL)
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
        WHEN p_scope='current' THEN 'revision:'||COALESCE((SELECT revisions.revision FROM private.pick_refresh_league_revisions revisions
          WHERE revisions.league_id=p_league_id),0)::text||':'||(SELECT count(*) FROM members)::text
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
        WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND pick.id>(SELECT page.id FROM picks page ORDER BY page.id DESC LIMIT 1))
    ) ELSE '{}'::jsonb END FROM season_context context
  );
END;
$$;


DROP FUNCTION public.get_pick_prediction_inputs(uuid);

-- Canonical SQL source for public.get_pick_prediction_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_prediction_inputs(p_league_id uuid, p_scope text DEFAULT 'all')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_scope=>p_scope);
$$;


-- One indexed page of used picks for history pricing, including picks whose real slot was removed so cleanup
-- can clear obsolete prices. The released reader remains available for old workers.
CREATE OR REPLACE FUNCTION public.get_pick_prediction_page(p_league_id uuid,p_after uuid DEFAULT NULL,p_limit integer DEFAULT 128)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_after,p_limit,'history');
$$;


DROP FUNCTION public.get_pick_slot_inputs(uuid);

-- Canonical SQL source for public.get_pick_slot_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_slot_inputs(p_league_id uuid, p_include_history boolean DEFAULT true)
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
  pricing:=private.pick_pricing_inputs(p_league_id,p_scope=>CASE WHEN p_include_history THEN 'all' ELSE 'current' END);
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


DROP FUNCTION public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint);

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
  p_work_id bigint,
  p_eligibility_revision bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE validated integer; validated_ids uuid[]; v_band_basis text; v_bands_stale boolean; v_history_current boolean:=false;
 v_history_written boolean:=false; v_history_count integer:=0;
 team_count integer; updated integer; projected integer; priced integer; current_membership text; v_revision bigint; v_basis bigint;
BEGIN
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  -- Lock order: source publication, work lease, league, picks, eligibility revision (same as page saves).
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'projected',0,'priced',0); END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true,p_eligibility_revision IS NULL) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'projected',0,'priced',0);
  END IF;
  -- League-before-picks follows member joins, drafts and trades. FOR KEY SHARE fences joins and season advances
  -- without rejecting a FAAB-only trade's FOR NO KEY UPDATE; its membership and slots still gate the publication.
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0); END IF;
  -- Lock only the picks this publication can touch: current projected picks and every named projection or price row.
  -- A legacy full read names every pick it writes, so its protection is unchanged while a paged row set stays small.
  PERFORM pick.id FROM public.draft_picks pick
    WHERE pick.league_id=p_league_id AND (
      (NOT pick.is_used AND pick.slot_projection_version IS NOT NULL)
      OR pick.id IN (
        SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_projection_rows) row
        UNION SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_price_rows) row))
    ORDER BY pick.id FOR SHARE;
  INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(p_league_id,0) ON CONFLICT DO NOTHING;
  SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id FOR SHARE;
  IF p_eligibility_revision IS NOT NULL AND p_eligibility_revision IS DISTINCT FROM v_revision THEN
    RETURN jsonb_build_object('stale','revision','updated',0,'projected',0,'priced',0);
  END IF;
  SELECT count(*) INTO team_count FROM public.league_members member WHERE member.league_id=p_league_id;
  -- Modern reads carry the durable league revision, which every effective input trigger advances, so they guard
  -- membership with that compact revision. Released callers without it keep the full membership digest check.
  IF p_eligibility_revision IS NULL THEN
    current_membership:=private.pick_refresh_membership(p_league_id);
    IF current_membership IS DISTINCT FROM p_membership THEN
      RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0);
    END IF;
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
  SELECT EXISTS(SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL),
    (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM bands)
    INTO v_bands_stale,v_band_basis;
  IF v_bands_stale THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'projected',0,'priced',0);
  END IF;

  -- Locks can wait behind a user trade, so the lease that admitted this call is checked again before publication.
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true,p_eligibility_revision IS NULL) THEN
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
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL
          AND (pick.projected_slot IS DISTINCT FROM projection.slot
            OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
            OR pick.slot_projection_version IS DISTINCT FROM p_version) THEN p_read_at
        WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN pick.slot_projected_at
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projected_at END AS next_projected_at,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_tier_odds END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_trade_value END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_value_bands END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_details END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_version END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_source_sha256 END AS next_source,
      (p_project AND NOT pick.is_used AND (pick.projected_slot IS DISTINCT FROM projection.slot
        OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
        OR pick.slot_projection_version IS DISTINCT FROM CASE WHEN projection.id IS NOT NULL THEN p_version END)) AS projection_changed,
      (pick.predicted_tier_odds IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_tier_odds END)
        OR pick.predicted_trade_value IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_trade_value END)
        OR pick.predicted_value_bands IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.predicted_value_bands END)
        OR pick.prediction_details IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_details END)
        OR pick.prediction_version IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_version END)
        OR pick.prediction_source_sha256 IS DISTINCT FROM (CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN (p_source_version IS NULL OR (p_project AND NOT pick.is_used AND projection.id IS NULL AND pick.slot_projection_version IS NOT NULL) OR (price.row IS NOT NULL AND price.row->>'priced'='false' AND price.row->>'slot' IS NULL)) THEN NULL ELSE pick.prediction_source_sha256 END)) AS price_changed,
      price.row->>'priced'='true' AS price_priced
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
      predicted_at=CASE WHEN changed.price_changed THEN CASE WHEN p_source_version IS NULL OR changed.next_prediction_version IS NULL THEN NULL ELSE now() END ELSE pick.predicted_at END,
      prediction_source_sha256=changed.next_source
    FROM changed WHERE pick.id=changed.id
    RETURNING changed.projection_changed,changed.price_changed,pick.is_used
  )
  SELECT count(*),count(*) FILTER(WHERE projection_changed),count(*) FILTER(WHERE price_changed),
    (SELECT count(*) FROM calculated WHERE price_priced),
    (SELECT COALESCE(array_agg(id),'{}') FROM calculated WHERE price_priced),
    COALESCE(bool_or(price_changed AND is_used),false)
    INTO updated,projected,priced,validated,validated_ids,v_history_written FROM saved;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  -- Take the run lock before any progress write, matching outcome and finish order.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  -- A legacy full write can rewrite historical prices without a page pass; fence competing open evidence and the
  -- completed-history proof before recording this save.
  IF v_history_written THEN
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  END IF;
  -- Any conflicting write at another effective basis invalidates open pricing evidence on the other path too,
  -- even when no used pick changed, so current price evidence cannot outlive a floor change and revert.
  IF v_history_written OR updated>0 OR projected>0 THEN
    UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
      validated=0,validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,updated_at=now()
      WHERE progress.league_id=p_league_id AND progress.band_basis IS NOT NULL
        AND progress.band_basis NOT IN ('reset',v_band_basis)
        AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
          AND run.revision=progress.revision AND (progress.path<>'source' OR run.generation=progress.generation)
          AND run.completed_at IS NULL);
  END IF;
  -- This save wrote projections (and possibly validated prices) against them, so their resulting input revision is
  -- the basis; a projection-only save with no published source still advances the revision it records.
  v_basis:=CASE WHEN projected>0
    THEN (SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id)
    ELSE COALESCE(p_eligibility_revision,v_revision) END;
  -- Authorize unchanged-history reuse against the exact band basis validated above, not an earlier read, so a
  -- floor change committed after the worker read cannot certify stale historical prices as current.
  IF NOT v_history_written AND EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark
    WHERE mark.league_id=p_league_id AND mark.history_basis IS NOT NULL) THEN
    SELECT COALESCE(max(mark.history_count),0) INTO v_history_count FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id
        AND mark.history_basis=md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
          'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
            ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
          v_band_basis));
    v_history_current:=v_history_count>0 OR EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark
      WHERE mark.league_id=p_league_id
        AND mark.history_basis=md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
          'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
            ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
          v_band_basis)));
  END IF;
  -- A proven completed history pass credits only the used real-slot picks it actually covered, alongside the current
  -- rows this save validated; current-only rows never receive historical credit.
  IF v_history_current THEN
    validated:=validated+GREATEST(0,v_history_count-(SELECT count(*) FROM public.draft_picks pick
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND pick.id=ANY(COALESCE(validated_ids,'{}'::uuid[]))
        AND EXISTS(SELECT 1 FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock))));
  END IF;
  -- Take the run lock before any progress write, matching outcome and finish order.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  PERFORM private.note_pick_save(p_work_id,p_league_id,v_basis,updated,priced,validated,validated_ids,v_band_basis,'current',
    CASE WHEN p_source_version IS NOT NULL AND NOT v_history_current THEN 'history' ELSE 'current' END,NULL,
    CASE WHEN v_history_current THEN validated ELSE NULL END,p_source_version);
  -- A guarded projection-only save (no published trade values yet) completes the released daily behavior without
  -- pretending it validated prices; a later source or basis change still returns this progress to pending.
  IF p_source_version IS NULL THEN
    UPDATE private.pick_refresh_league_progress progress SET decision='projection-only',updated_at=now()
      WHERE progress.path='daily' AND progress.revision=(SELECT item.payload->>'day' FROM private.work_items item
          WHERE item.id=p_work_id AND item.league_id=p_league_id)
        AND progress.generation='' AND progress.league_id=p_league_id;
  END IF;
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
  RETURN jsonb_build_object('updated',updated,'projected',projected,'priced',priced,'historyCurrent',v_history_current);
END;
$$;


-- Publish one bounded historical-price page under the same source, membership, slot and lease guards as the atomic
-- current-pick refresh. Current forecasts and their matching prices remain one separate atomic publication.
CREATE OR REPLACE FUNCTION public.save_pick_price_page(
  p_league_id uuid,
  p_price_rows jsonb,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint,
  p_eligibility_revision bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE updated integer; priced_count integer; validated_count integer; validated_ids uuid[]; v_band_basis text; v_bands_stale boolean; current_membership text; v_revision bigint; v_next_cursor uuid;
  v_progress private.pick_refresh_league_progress%ROWTYPE; v_cursor uuid; v_submitted uuid[]; v_expected uuid[];
BEGIN
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A historical pick price page needs its input read time.' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_price_rows)>256 THEN
    RAISE EXCEPTION 'A historical pick price page holds at most 256 rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  -- Lock order: source publication, work lease, league, picks, eligibility revision.
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'priced',0); END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'priced',0);
  END IF;
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','membership','updated',0,'priced',0); END IF;
  SELECT private.pick_pricing_page_membership(p_league_id,
    ARRAY(SELECT (row->>'id')::uuid FROM jsonb_array_elements(p_price_rows) row)) INTO current_membership;
  IF current_membership IS DISTINCT FROM p_membership THEN
    RETURN jsonb_build_object('stale','membership','updated',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
    WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
      OR (row->>'priced')::boolean AND (
        jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
        OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
        OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
        OR abs((row->'odds'->'early')::numeric+(row->'odds'->'mid')::numeric+(row->'odds'->'late')::numeric-1)>0.000001
        OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
        OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
        OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid historical pick price rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pick.id FROM public.draft_picks pick
    JOIN jsonb_array_elements(p_price_rows) input ON pick.id=(input->>'id')::uuid
    WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE OF pick;
  -- The stored progress cursor is authoritative: accept only the next contiguous eligible history slice after it
  -- (or an idempotent replay of the slice ending at it), never an arbitrary or non-contiguous page.
  SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
    JOIN private.work_items item ON item.id=p_work_id AND item.league_id=p_league_id
    WHERE progress.league_id=p_league_id
      AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_cursor:=CASE WHEN FOUND AND v_progress.stage='history' THEN v_progress.stage_cursor ELSE NULL END;
  SELECT COALESCE(array_agg((row->>'id')::uuid ORDER BY (row->>'id')::uuid),'{}'::uuid[]) INTO v_submitted
    FROM jsonb_array_elements(p_price_rows) row;
  IF cardinality(v_submitted)>0 THEN
    SELECT COALESCE(array_agg(next_pick.id ORDER BY next_pick.id),'{}'::uuid[]) INTO v_expected FROM (
      SELECT pick.id FROM public.draft_picks pick
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND pick.id>COALESCE(v_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
      ORDER BY pick.id LIMIT cardinality(v_submitted)) next_pick;
    IF v_expected IS DISTINCT FROM v_submitted AND v_cursor IS NOT NULL THEN
      SELECT COALESCE(array_agg(replay.id ORDER BY replay.id),'{}'::uuid[]) INTO v_expected FROM (
        SELECT pick.id FROM public.draft_picks pick
        WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND pick.id<=v_cursor
        ORDER BY pick.id DESC LIMIT cardinality(v_submitted)) replay;
    END IF;
    IF v_expected IS DISTINCT FROM v_submitted THEN
      RETURN jsonb_build_object('stale','cursor','updated',0,'priced',0);
    END IF;
    v_next_cursor:=v_submitted[cardinality(v_submitted)];
  ELSE
    v_next_cursor:=v_cursor;
  END IF;
  INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(p_league_id,0) ON CONFLICT DO NOTHING;
  SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id FOR SHARE;
  IF p_eligibility_revision IS NOT NULL AND p_eligibility_revision IS DISTINCT FROM v_revision THEN
    RETURN jsonb_build_object('stale','revision','updated',0,'priced',0);
  END IF;
  -- Lock the run after input rows and revision, before progress, matching saves and outcomes.
  PERFORM 1 FROM private.pick_refresh_runs run JOIN private.work_items item ON item.id=p_work_id
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND (item.kind='pick-slot-projections' OR run.generation=COALESCE(item.payload->>'generation',''))
    FOR UPDATE OF run;
  IF EXISTS(
    WITH price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id AND pick.is_used
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR pick.slot_projected_at IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'priced',0);
  END IF;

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
  SELECT EXISTS(SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL),
    (SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM bands)
    INTO v_bands_stale,v_band_basis;
  IF v_bands_stale THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'priced',0);
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  -- A page validated on another effective basis fences any open pass that priced this league earlier at a
  -- different basis, including the other path's pass, so mixed stored prices cannot certify the old mark.
  UPDATE private.pick_refresh_league_progress progress SET band_basis='reset',stage='current',stage_cursor=NULL,
    validated=0,validated_ids='{}'::uuid[],priced_revision_min=NULL,priced_revision_max=NULL,updated_at=now()
    WHERE progress.league_id=p_league_id AND progress.band_basis IS NOT NULL
      AND progress.band_basis NOT IN ('reset',v_band_basis)
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path=progress.path
        AND run.revision=progress.revision AND (progress.path<>'source' OR run.generation=progress.generation)
        AND run.completed_at IS NULL);
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_tier_odds END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_trade_value END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.predicted_value_bands END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_details END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_version END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version WHEN p_source_version IS NULL OR (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) THEN NULL ELSE pick.prediction_source_sha256 END AS next_source,
      price.row->>'priced'='true' AS is_priced,
      (price.row->>'priced'='false' AND price.row->>'slot' IS NULL) AS is_removed,
      pick.predicted_tier_odds AS old_tier_odds,pick.predicted_trade_value AS old_value,
      pick.predicted_value_bands AS old_bands,pick.prediction_details AS old_details,
      pick.prediction_version AS old_prediction_version,pick.prediction_source_sha256 AS old_source,
      pick.predicted_at AS old_predicted_at
    FROM price_input price JOIN public.draft_picks pick ON pick.id=price.id AND pick.league_id=p_league_id AND pick.is_used
  ), prepared AS MATERIALIZED (
    SELECT calculated.*,
      CASE WHEN calculated.is_priced THEN
        CASE WHEN calculated.next_tier_odds IS DISTINCT FROM calculated.old_tier_odds
          OR calculated.next_value IS DISTINCT FROM calculated.old_value
          OR calculated.next_bands IS DISTINCT FROM calculated.old_bands
          OR calculated.next_details IS DISTINCT FROM calculated.old_details
          OR calculated.next_prediction_version IS DISTINCT FROM calculated.old_prediction_version
          OR calculated.next_source IS DISTINCT FROM calculated.old_source
          THEN now() ELSE calculated.old_predicted_at END
        WHEN p_source_version IS NULL OR calculated.is_removed THEN NULL
        ELSE calculated.old_predicted_at END AS next_predicted_at
    FROM calculated
  ), saved AS (
    UPDATE public.draft_picks pick SET
      predicted_tier_odds=prepared.next_tier_odds,predicted_trade_value=prepared.next_value,
      predicted_value_bands=prepared.next_bands,prediction_details=prepared.next_details,
      prediction_version=prepared.next_prediction_version,
      predicted_at=prepared.next_predicted_at,
      prediction_source_sha256=prepared.next_source
    FROM prepared WHERE pick.id=prepared.id AND (
      pick.predicted_tier_odds IS DISTINCT FROM prepared.next_tier_odds
      OR pick.predicted_trade_value IS DISTINCT FROM prepared.next_value
      OR pick.predicted_value_bands IS DISTINCT FROM prepared.next_bands
      OR pick.prediction_details IS DISTINCT FROM prepared.next_details
      OR pick.prediction_version IS DISTINCT FROM prepared.next_prediction_version
      OR pick.prediction_source_sha256 IS DISTINCT FROM prepared.next_source
      OR pick.predicted_at IS DISTINCT FROM prepared.next_predicted_at)
    RETURNING pick.id,prepared.is_priced
  )
  SELECT (SELECT count(*) FROM saved),(SELECT count(*) FILTER (WHERE is_priced) FROM saved),
    (SELECT count(*) FILTER (WHERE is_priced) FROM prepared),
    (SELECT COALESCE(array_agg(id),'{}') FROM prepared WHERE is_priced)
    INTO updated,priced_count,validated_count,validated_ids;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.note_pick_save(p_work_id,p_league_id,COALESCE(p_eligibility_revision,v_revision),updated,priced_count,validated_count,validated_ids,v_band_basis,'history','history',v_next_cursor,NULL,p_source_version);
  -- Record the completed-history basis only after the final page, and only while the whole pass stayed on one
  -- coherent pricing revision and basis. Any later slot, use, team, model, season, source or band change makes
  -- the digest differ, so the next daily run pages affected history again.
  IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id
    AND pick.round BETWEEN 1 AND 3 AND pick.is_used
    AND pick.id>COALESCE(v_next_cursor,'00000000-0000-0000-0000-000000000000'::uuid)) THEN
    -- A partial competing pass cannot leave an older completed proof behind.
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  ELSIF EXISTS(
      SELECT 1 FROM private.pick_refresh_league_progress progress
      JOIN private.work_items item ON item.id=p_work_id AND item.league_id=p_league_id
      WHERE progress.league_id=p_league_id AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
        AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END
        AND progress.saved AND progress.band_basis=v_band_basis
        AND progress.priced_revision_min IS NOT NULL AND progress.priced_revision_min=progress.priced_revision_max
        AND NOT EXISTS(
          SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
            SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
            WHERE draft_slot.draft_pick_id=pick.id
              AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
            ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
          WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
            AND slot.pick_in_round IS NOT NULL AND NOT (pick.id=ANY(progress.validated_ids))
            OR pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
              AND slot.pick_in_round IS NULL AND (pick.prediction_source_sha256 IS NOT NULL
                OR pick.prediction_version IS NOT NULL OR pick.predicted_trade_value IS NOT NULL
                OR pick.predicted_value_bands IS NOT NULL OR pick.predicted_tier_odds IS NOT NULL
                OR pick.prediction_details IS NOT NULL OR pick.predicted_at IS NOT NULL)))
    AND NOT EXISTS(
      SELECT 1 FROM public.draft_picks pick LEFT JOIN LATERAL (
        SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
        WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
        ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
        AND slot.pick_in_round IS NOT NULL
        AND (pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
          OR pick.prediction_version IS DISTINCT FROM 'slot-sim-v1')) THEN
    INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at,history_basis,history_count)
    SELECT p_league_id,COALESCE((SELECT mark.read_at FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id),'-infinity'::timestamptz),
      p_source_version,COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=p_league_id),0),false,0,now(),
      md5(concat_ws(':',p_source_version,(SELECT count(*) FROM public.league_members WHERE league_id=p_league_id),
        'slot-sim-v1',(SELECT season.season_year FROM public.league_seasons season WHERE season.league_id=p_league_id
          ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1),
        v_band_basis)),
      (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3
        AND pick.is_used AND EXISTS(SELECT 1 FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)))
    ON CONFLICT(league_id) DO UPDATE SET history_basis=EXCLUDED.history_basis,history_count=EXCLUDED.history_count;
  ELSE
    -- A final page whose pass lost coherent coverage cannot publish or leave an older proof behind.
    UPDATE private.pick_slot_refresh_marks SET history_basis=NULL,history_count=NULL WHERE league_id=p_league_id;
  END IF;
  IF updated>0 THEN
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'priced',priced_count);
END;
$$;


CREATE OR REPLACE FUNCTION private.ensure_pick_refresh_run(p_path text,p_revision text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO private.pick_refresh_runs(path,revision) VALUES(p_path,p_revision) ON CONFLICT(path,revision) DO NOTHING;
$$;


-- Admit one bounded, stable indexed page of the day this scan started. Coordinators count against the shared
-- active window and only one pending coordinator per day is kept; the scan cursor rotates around a persistent
-- resume point so sustained overload still reaches every league.
CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date; target uuid; new_units integer := 0; active integer; path_active integer; coord_active integer; available integer;
  parent bigint; work bigint; has_more boolean; page jsonb; targets uuid[]; run private.pick_refresh_runs%ROWTYPE;
BEGIN
  SELECT COALESCE(item.payload->>'day',CASE WHEN item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN item.key END)::date INTO run_day
    FROM private.work_items item
    WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
      AND (item.payload->>'day' IS NOT NULL OR item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      AND item.status='running' AND item.lease_until>clock_timestamp()
    ORDER BY item.id DESC LIMIT 1;
  -- Serialize capacity accounting across both pick admission paths so shared 64-unit and per-path 32-league
  -- limits cannot be oversubscribed by concurrent scans, publications, invalidation or continuations.
  run_day:=COALESCE(run_day,(now() AT TIME ZONE 'America/New_York')::date);
  PERFORM private.ensure_pick_refresh_run('daily',run_day::text);
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path='daily' AND revision=run_day::text FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF run.scan_complete THEN
    -- Deletion or input changes can reopen a scanned day. The shared completion rule queues missing repairs and
    -- closes the day only when every league is proven; an exhausted or unsupported gap stays visibly open.
    IF run.completed_at IS NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NOT NULL AND item.payload->>'day'=run_day::text
      AND item.status IN ('pending','running','failed')) THEN
      IF private.pick_reconcile_page('daily',run_day::text,'',32) THEN
        UPDATE private.pick_refresh_runs day SET completed_at=now(),updated_at=now()
          WHERE day.path='daily' AND day.revision=run_day::text AND day.scan_complete AND day.completed_at IS NULL;
      END IF;
    END IF;
    RETURN 0;
  END IF;
  -- Coordinators count only a bounded share of the global window, so overdue day/publication roots can never
  -- consume every league slot; league leaves keep their full 32-unit path capacity.
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind='pick-slot-projections'),
    count(*) FILTER (WHERE item.league_id IS NULL) INTO active,path_active,coord_active
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32-path_active,GREATEST(64-active-coord_active-(CASE WHEN coord_active>0 THEN 1 ELSE 0 END),0)));
  page:=private.pick_refresh_next_page('daily',run_day::text,'',available);
  targets:=ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
  FOREACH target IN ARRAY targets LOOP
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
      VALUES('daily',run_day::text,'',target,true)
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true;
    work:=private.pick_work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
      jsonb_build_object('leagueId',target,'day',run_day),target);
    IF work IS NOT NULL THEN
      new_units:=new_units+1;
      UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
        WHERE path='daily' AND revision=run_day::text;
    END IF;
  END LOOP;
  has_more:=(page->>'more')::boolean;
  UPDATE private.pick_refresh_runs SET scan_complete=NOT has_more,continuation_seq=continuation_seq+1,updated_at=now(),
    coordinator_failures=CASE WHEN new_units>0 THEN 0 ELSE coordinator_failures END,
    coordinator_retry_pending=CASE WHEN new_units>0 THEN false ELSE coordinator_retry_pending END,
    alert_state=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
    alerted_at=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
    alert_notified_at=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,
    last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='daily' AND revision=run_day::text;
  -- When the scan is complete and no league unit remains, apply the shared completion rule before closing the day.
  IF NOT has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NOT NULL AND item.payload->>'day'=run_day::text AND item.status IN ('pending','running','failed')) THEN
    IF private.pick_reconcile_page('daily',run_day::text,'',32) THEN
      UPDATE private.pick_refresh_runs day SET completed_at=now(),coordinator_failures=0,coordinator_retry_pending=false,
        alert_state=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,
        updated_at=now()
        WHERE day.path='daily' AND day.revision=run_day::text AND day.scan_complete AND day.completed_at IS NULL;
    END IF;
  END IF;
  SELECT id INTO parent FROM private.work_items item WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
    AND item.status='running' ORDER BY item.id DESC LIMIT 1;
  -- Keep coordinator work inside its reserved share of the window; older queued coordinators for other
  -- revisions coalesce away so a backlog of delayed days cannot grow the queue or starve league leaves.
  IF coord_active>=16 THEN
    -- Coalesce only duplicate pending coordinators that already have another active coordinator for the same
    -- unfinished day, so a cross-day sweep never removes the last durable wakeup of another open run.
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,last_error='Coalesced duplicate pick coordinator'
    WHERE id IN (SELECT item.id FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL AND item.status='pending'
        AND COALESCE(item.payload->>'day','')<>run_day::text
        AND EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='pick-slot-projections'
          AND other.league_id IS NULL AND other.id<>item.id AND other.status IN ('pending','running','failed')
          AND other.payload->>'day'=item.payload->>'day'
          AND (other.status='running' OR other.id>item.id))
        AND EXISTS(SELECT 1 FROM private.pick_refresh_runs candidate_run WHERE candidate_run.path='daily'
          AND candidate_run.revision=item.payload->>'day' AND candidate_run.completed_at IS NULL)
      ORDER BY item.id LIMIT coord_active-15);
  END IF;
  IF has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.status IN ('pending','running','failed') AND item.payload->>'day'=run_day::text
    AND COALESCE(item.id,0)<>COALESCE(parent,0)) THEN
    work:=private.pick_work_enqueue('pick-slot-projections',
      run_day::text||':coordinator:'||(run.continuation_seq+1)::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('day',run_day,'coordinator',true,'fromWorkId',COALESCE(parent,0),'after',run.scan_after),NULL::uuid);
    IF work IS NULL THEN
      UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
        WHERE path='daily' AND revision=run_day::text;
    END IF;
  END IF;
  RETURN new_units;
END;
$$;


-- Create or continue one source publication generation's scan. Publication state is locked before any
-- generation/coordinator mutation; stale coordinators cannot retire a newer generation, and coordinators share
-- the same bounded active window with league units.
CREATE OR REPLACE FUNCTION public.enqueue_pick_prediction_refresh(p_source_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; new_units integer := 0; active integer; path_active integer; coord_active integer; available integer;
  parent bigint; work bigint; has_more boolean; current_source text; v_generation text; page jsonb;
  targets uuid[]; run private.pick_refresh_runs%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  IF current_source IS NULL OR current_source IS DISTINCT FROM p_source_version THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','source');
  END IF;
  v_generation:=private.start_pick_source_run(p_source_version);
  IF v_generation IS NULL OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','generation');
  END IF;
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','generation'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.pick_refresh_admission',0));
  IF run.scan_complete THEN RETURN jsonb_build_object('queued',0,'scanComplete',true); END IF;
  -- Coordinators count only a bounded share of the global window, so overdue day/publication roots can never
  -- consume every league slot; league leaves keep their full 32-unit path capacity.
  SELECT count(*) FILTER (WHERE item.league_id IS NOT NULL),
    count(*) FILTER (WHERE item.league_id IS NOT NULL AND item.kind='pick-predictions'),
    count(*) FILTER (WHERE item.league_id IS NULL) INTO active,path_active,coord_active
    FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32-path_active,GREATEST(64-active-coord_active-(CASE WHEN coord_active>0 THEN 1 ELSE 0 END),0)));
  page:=private.pick_refresh_next_page('source',p_source_version,v_generation,available);
  targets:=ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
  FOREACH target IN ARRAY targets LOOP
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
      VALUES('source',p_source_version,v_generation,target,true)
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true;
    work:=private.pick_work_enqueue('pick-predictions','source:'||p_source_version||':'||v_generation||':'||target::text,now(),
      jsonb_build_object('leagueId',target,'sourceVersion',p_source_version,'generation',v_generation),target);
    IF work IS NOT NULL THEN
      new_units:=new_units+1;
      UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    END IF;
  END LOOP;
  has_more:=(page->>'more')::boolean;
  UPDATE private.pick_refresh_runs SET scan_complete=NOT has_more,continuation_seq=continuation_seq+1,updated_at=now(),
    coordinator_failures=CASE WHEN new_units>0 THEN 0 ELSE coordinator_failures END,
    coordinator_retry_pending=CASE WHEN new_units>0 THEN false ELSE coordinator_retry_pending END,
    alert_state=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_state END,
    alerted_at=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alerted_at END,
    alert_notified_at=CASE WHEN new_units>0 AND alert_state='coordinator-exhausted' THEN NULL ELSE alert_notified_at END,
    last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version AND generation=v_generation;
  -- Keep coordinator work inside its reserved share of the window; older queued coordinators for other
  -- revisions coalesce away so a backlog of delayed days cannot grow the queue or starve league leaves.
  IF coord_active>=16 THEN
    -- Keep one durable coordinator per unfinished publication generation; coalesce only duplicates or
    -- coordinators for superseded generations whose run has already been retired.
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,last_error='Coalesced duplicate pick coordinator'
    WHERE id IN (SELECT item.id FROM private.work_items item
      WHERE item.kind='pick-predictions' AND item.league_id IS NULL AND item.status='pending'
        AND (
          (COALESCE(item.payload->>'generation','')=v_generation AND item.payload->>'sourceVersion'=p_source_version
            AND EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='pick-predictions'
              AND other.league_id IS NULL AND other.id<>item.id AND other.status IN ('pending','running','failed')
              AND other.payload->>'sourceVersion'=p_source_version
              AND COALESCE(other.payload->>'generation','')=v_generation
              AND (other.status='running' OR other.id>item.id)))
          OR NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs candidate_run WHERE candidate_run.path='source'
            AND candidate_run.revision=item.payload->>'sourceVersion'
            AND candidate_run.generation=COALESCE(item.payload->>'generation','')
            AND candidate_run.completed_at IS NULL))
      ORDER BY item.id LIMIT coord_active-15);
  END IF;
  IF has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.league_id IS NULL AND item.status IN ('pending','failed') AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_generation) THEN
    SELECT id INTO parent FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NULL
      AND item.status='running' ORDER BY item.id DESC LIMIT 1;
    work:=private.pick_work_enqueue('pick-predictions',
      'source:'||p_source_version||':'||v_generation||':coordinator:'||(run.continuation_seq+1)::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'coordinator',true,
        'fromWorkId',COALESCE(parent,0),'after',run.scan_after),NULL::uuid);
    IF work IS NULL THEN
      UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
    END IF;
  END IF;
  RETURN jsonb_build_object('queued',new_units,'scanComplete',NOT has_more);
END;
$$;


-- Record one outcome per queue attempt. Duplicate delivery and retries never inflate totals; committed save
-- changes are preserved across later errors; unchanged counts only a league's terminal transition from zero changes,
-- and a no-op final page leaves the league's changed total intact.
CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text,p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,
  p_unsupported_revision bigint DEFAULT NULL,
  p_reclaimed_token uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text; covered_generation text;
  terminal boolean; stored private.pick_refresh_league_progress%ROWTYPE; v_old_changed bigint:=0; v_old_state text;
  v_success boolean; v_new_state text; v_transition boolean:=false; v_revision bigint;
  v_added_changed bigint:=0; v_added_priced bigint:=0;
  v_d_processed integer:=0; v_d_unchanged integer:=0; v_d_stale integer:=0; v_d_failed integer:=0; v_d_unsupported integer:=0;
BEGIN
  -- Expiry accounting runs after work_claim locked the expired row under its original lease token; external
  -- calls must still authenticate a current lease through the header-aware check.
  IF p_reclaimed_token IS NULL THEN
    IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM private.work_items candidate WHERE candidate.id=p_work_id
    AND candidate.status='running' AND candidate.lease_token=p_reclaimed_token) THEN
    RETURN;
  END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id FOR UPDATE;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') OR item.league_id IS NULL THEN RETURN; END IF;
  UPDATE private.work_items SET pick_metrics_attempt=item.attempts,
    pick_unsupported=item.pick_unsupported OR p_unsupported IS NOT NULL,
    pick_continued=item.pick_continued OR COALESCE(p_continued,false)
    WHERE id=item.id AND pick_metrics_attempt IS DISTINCT FROM item.attempts
    RETURNING * INTO item;
  IF NOT FOUND THEN RETURN; END IF;
  covered_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  covered_revision:=CASE WHEN covered_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  covered_generation:=CASE WHEN covered_path='daily' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  IF covered_revision IS NULL THEN RETURN; END IF;
  IF covered_path='daily' THEN
    PERFORM private.ensure_pick_refresh_run('daily',covered_revision);
  ELSIF NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source'
    AND run.revision=covered_revision AND run.generation=covered_generation) THEN
    RETURN;
  END IF;
  terminal:=NOT p_continued;
  v_success:=p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL;
  -- Match start_pick_source_run's run-before-progress lock order so a standalone outcome cannot deadlock a publication.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=covered_path AND run.revision=covered_revision
    AND run.generation=covered_generation FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO stored FROM private.pick_refresh_league_progress
    WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
      AND league_id=item.league_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Legacy direct outcome calls have no committed-save note; record their changed totals once here.
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,changed,priced)
      VALUES(covered_path,covered_revision,covered_generation,item.league_id,true,
        CASE WHEN v_success THEN GREATEST(COALESCE(p_updated,0),0) ELSE 0 END,
        CASE WHEN v_success THEN GREATEST(COALESCE(p_priced,0),0) ELSE 0 END);
    v_old_changed:=CASE WHEN v_success THEN GREATEST(COALESCE(p_updated,0),0) ELSE 0 END;
    v_old_state:=NULL; v_added_changed:=v_old_changed;
    v_added_priced:=CASE WHEN v_success THEN GREATEST(COALESCE(p_priced,0),0) ELSE 0 END;
  ELSE
    v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
    IF v_success AND NOT stored.saved AND (COALESCE(p_updated,0)>0 OR COALESCE(p_priced,0)>0) THEN
      v_added_changed:=GREATEST(COALESCE(p_updated,0),0); v_added_priced:=GREATEST(COALESCE(p_priced,0),0);
      UPDATE private.pick_refresh_league_progress SET changed=changed+v_added_changed,
        priced=priced+v_added_priced,updated_at=now()
        WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
          AND league_id=item.league_id;
      v_old_changed:=stored.changed+v_added_changed;
    END IF;
  END IF;
  IF v_added_changed>0 OR v_added_priced>0 THEN
    UPDATE private.pick_refresh_runs SET picks_changed=picks_changed+v_added_changed,
      priced=priced+v_added_priced
      WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation;
  END IF;
  IF p_unsupported IS NOT NULL THEN
    -- Deterministic unsupported inputs stay bound to the revision the worker actually rejected so a correction
    -- committed before reporting is not stamped with the corrected revision.
    SELECT COALESCE(p_unsupported_revision,rev.revision,0) INTO v_revision
      FROM (SELECT 1) marker LEFT JOIN private.pick_refresh_league_revisions rev ON rev.league_id=item.league_id;
    UPDATE private.pick_refresh_league_progress SET decision='unresolved',unsupported=true,
      eligibility=v_revision::text,eligibility_revision=v_revision,verified_at=now(),updated_at=now()
      WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
        AND league_id=item.league_id;
  END IF;
  IF terminal THEN
    v_new_state:=CASE WHEN v_success THEN 'processed' WHEN p_error IS NOT NULL THEN 'failed'
      WHEN p_stale IS NOT NULL THEN 'stale' WHEN p_unsupported IS NOT NULL THEN 'unsupported' END;
    IF v_new_state IS NOT NULL AND v_old_state IS DISTINCT FROM v_new_state THEN
      UPDATE private.pick_refresh_league_progress SET terminal_state=v_new_state,updated_at=now()
        WHERE path=covered_path AND revision=covered_revision AND generation=covered_generation
          AND league_id=item.league_id;
      v_transition:=true;
      -- Move one league's terminal state instead of counting each later state again; unchanged tracks the
      -- final processed state with zero committed changes.
      v_d_processed:=CASE WHEN v_new_state='processed' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='processed' THEN 1 ELSE 0 END;
      v_d_unchanged:=CASE WHEN v_new_state='processed' AND v_old_changed=0 THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='processed' AND v_old_changed=0 THEN 1 ELSE 0 END;
      v_d_stale:=CASE WHEN v_new_state='stale' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='stale' THEN 1 ELSE 0 END;
      v_d_failed:=CASE WHEN v_new_state='failed' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='failed' THEN 1 ELSE 0 END;
      v_d_unsupported:=CASE WHEN v_new_state='unsupported' THEN 1 ELSE 0 END
        -CASE WHEN v_old_state='unsupported' THEN 1 ELSE 0 END;
    END IF;
  END IF;
  UPDATE private.pick_refresh_runs run SET
    stages=run.stages+1,
    processed=run.processed+CASE WHEN terminal AND v_transition THEN v_d_processed ELSE 0 END,
    unchanged=run.unchanged+CASE WHEN terminal AND v_transition THEN v_d_unchanged ELSE 0 END,
    stale=run.stale+CASE WHEN terminal AND v_transition THEN v_d_stale ELSE 0 END,
    failed=run.failed+CASE WHEN terminal AND v_transition THEN v_d_failed ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN terminal AND v_transition THEN v_d_unsupported ELSE 0 END,
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=CASE WHEN item.pick_saved OR (v_transition AND v_success) THEN now() ELSE run.last_progress_at END,
    updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision AND run.generation=covered_generation;
END;
$$;


CREATE OR REPLACE FUNCTION public.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL,
  p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,p_unsupported_revision bigint DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN
    -- An abandoned superseded source unit returns quietly instead of turning into a failure alarm.
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id
      AND (item.status='dead' OR item.status='running')
      AND (item.last_error LIKE 'Superseded source publication%'
        OR (item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL
          AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
              AND state.content_sha256=item.payload->>'sourceVersion')
            OR COALESCE(item.payload->>'generation','')<>private.pick_source_generation())))) THEN RETURN; END IF;
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
    left(p_error,1000),p_priced,p_continued,p_unsupported_revision);
END;
$$;


-- Attach one small due unit to the caller's existing lease. Coordinators and large leagues never join a batch.
-- The child keeps a null invocation key: the parent's key is unique, and the shared token identifies this attempt.
CREATE OR REPLACE FUNCTION public.claim_pick_work_batch(p_work_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
  v_progress private.pick_refresh_league_progress%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM private.worker_controls control WHERE control.id
    AND (control.paused OR control.scheduler_level<>'normal')) THEN RETURN NULL; END IF;
  -- Serialize with both admission paths (the dispatcher lock then work_claim's lock) without waiting on them.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('public.dispatch_work',0)) THEN RETURN NULL; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN NULL; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF NOT FOUND OR parent.league_id IS NULL
    OR (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=parent.league_id)>1000
    OR EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind IN ('pick-slot-projections','pick-predictions','pick-source-completion')
      AND running.status='running' AND running.lease_until>clock_timestamp() AND running.id<>parent.id
      AND running.lease_token IS DISTINCT FROM parent.lease_token)
    OR (SELECT count(DISTINCT lease_token) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp()
      AND running.id<>parent.id AND running.kind NOT IN ('pick-slot-projections','pick-predictions','pick-source-completion'))>0
    OR (SELECT count(DISTINCT lease_token) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp())>=4
    THEN RETURN NULL; END IF;
  SELECT candidate.* INTO item FROM private.work_items candidate
    JOIN private.work_kinds candidate_kind ON candidate_kind.kind=candidate.kind AND candidate_kind.retired_at IS NULL
    WHERE candidate.kind IN ('pick-slot-projections','pick-predictions') AND candidate.league_id IS NOT NULL
      AND candidate.status IN ('pending','failed') AND candidate.due_at<=clock_timestamp()
      AND (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=candidate.league_id)<=1000
      AND (candidate.kind<>'pick-predictions' OR (COALESCE(candidate.payload->>'generation','')=private.pick_source_generation()
        AND candidate.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)))
    ORDER BY candidate_kind.last_claimed_at NULLS FIRST,candidate.due_at,candidate.id
    LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE private.work_items target SET status='running',attempts=target.attempts+1,
    lease_token=parent.lease_token,lease_until=parent.lease_until,invocation_key=NULL,pick_metrics_attempt=NULL,
    pick_unsupported=false,pick_continued=false,pick_saved=false,
    payload=CASE WHEN parent.invocation_key IS NOT NULL THEN target.payload||jsonb_build_object('ownerInvocation',parent.invocation_key) ELSE target.payload-'ownerInvocation' END
    WHERE target.id=item.id AND target.status IN ('pending','failed') RETURNING * INTO item;
  UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=item.kind;
  -- Attached children resume from the durable progress record, not the queued payload's old stage or cursor.
  SELECT progress.* INTO v_progress FROM private.pick_refresh_league_progress progress
    WHERE progress.league_id=item.league_id
      AND progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND progress.revision=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END
      AND progress.generation=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  IF FOUND THEN
    item.payload:=item.payload-'historyAfter';
    IF v_progress.stage='history' AND v_progress.source_version IS NOT NULL THEN
      item.payload:=item.payload||jsonb_build_object('historyStage','history','sourceVersion',v_progress.source_version);
      IF v_progress.stage_cursor IS NOT NULL AND v_progress.stage_cursor<>'00000000-0000-0000-0000-000000000000'::uuid THEN
        item.payload:=item.payload||jsonb_build_object('historyAfter',v_progress.stage_cursor);
      END IF;
    ELSE
      IF v_progress.source_version IS NOT NULL THEN
        item.payload:=(item.payload-'sourceVersion')||jsonb_build_object('historyStage','current','sourceVersion',v_progress.source_version);
      ELSE
        item.payload:=item.payload||jsonb_build_object('historyStage','current');
      END IF;
    END IF;
    UPDATE private.work_items SET payload=item.payload WHERE id=item.id;
  END IF;
  RETURN to_jsonb(item);
END;
$$;


-- Commit the next stage cursor and bounded retry count as a durable distinct unit before the current item succeeds.
-- The league progress row is authoritative for the stage and cursor carried to the successor.
CREATE OR REPLACE FUNCTION public.continue_pick_history(
  p_work_id bigint,p_after uuid,p_source_version text DEFAULT NULL,
  p_stage text DEFAULT 'history',p_retries integer DEFAULT 0
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_source text; v_stage text:=COALESCE(p_stage,'history'); v_retries integer;
  v_revision text; v_generation text; v_key text; v_payload jsonb; v_id bigint;
  v_live_revision bigint; v_live_digest text; v_live_source text;
  v_after_text text; v_effective_stage text; v_effective_after uuid; v_prior_cursor uuid; v_prior_terminal text;
  v_basis_reset boolean:=false; v_requested uuid; v_complete boolean; v_incomplete boolean:=false; progress private.pick_refresh_league_progress%ROWTYPE;
  v_decision jsonb; v_charged boolean:=false; v_reopen_total integer; v_reopen_attempt integer;
  v_reopen_stored text; v_reopen_revision bigint;
  v_stored_total integer; v_same_basis boolean:=false; v_at_cap boolean:=false;
  v_same_position boolean:=false; v_defer_count integer:=0; v_defer_stored text;
  v_run_stage text; v_run_cursor uuid; v_ordinary boolean:=false; v_ordinary_count integer:=0;
  v_ordinary_until timestamptz; v_digest text; v_prefix_invalid boolean:=false; v_deferred_charge jsonb;
  v_restart_marker text; v_band_digest text;
BEGIN
  IF v_stage NOT IN ('current','history') THEN
    RAISE EXCEPTION 'Unknown pick continuation stage.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  IF item.kind='pick-predictions' THEN
    -- Serialize successor creation with publication and retirement so a stale generation cannot insert work
    -- after its replacement committed; state is always locked before work rows.
    PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR UPDATE;
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  -- Daily work reads the committed league mark (or current publication) rather than any caller or stale item
  -- payload version; source-path items keep their immutable publication identity from the payload so an
  -- already-started history pass stays fenced.
  v_source:=CASE WHEN item.kind='pick-slot-projections'
    THEN COALESCE((SELECT mark.source_version FROM private.pick_slot_refresh_marks mark
        WHERE mark.league_id=item.league_id AND mark.source_version IS NOT NULL),
      (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))
    ELSE COALESCE(item.payload->>'sourceVersion',p_source_version,
      (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)) END;
  -- A repeated stop must not rebuild a deferred intent from an older mark after a newer equal-band publication
  -- replaced it; once a deferred intent exists, the live publication is authoritative for the daily source.
  IF item.kind='pick-slot-projections' AND item.payload ? 'deferredContinuation' THEN
    SELECT state.content_sha256 INTO v_live_source FROM private.trade_value_sync_state state WHERE state.id;
    IF v_live_source IS NOT NULL AND v_source IS DISTINCT FROM v_live_source THEN v_source:=v_live_source; END IF;
  END IF;
  v_retries:=GREATEST(COALESCE(p_retries,0),0);
  v_revision:=CASE WHEN item.kind='pick-slot-projections' THEN item.payload->>'day' ELSE v_source END;
  v_generation:=CASE WHEN item.kind='pick-slot-projections' THEN '' ELSE COALESCE(item.payload->>'generation','') END;
  v_effective_stage:=v_stage;
  v_effective_after:=CASE WHEN v_stage='history' THEN p_after ELSE NULL END;
  v_requested:=COALESCE(p_after,'00000000-0000-0000-0000-000000000000'::uuid);
  -- The league progress record is the durable stage position; its locked value is the one carried to the worker.
  IF v_revision IS NOT NULL AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run
    WHERE run.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=v_revision
      AND (item.kind='pick-slot-projections' OR run.generation=v_generation)) THEN
    SELECT * INTO progress FROM private.pick_refresh_league_progress saved_progress
      WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
        AND saved_progress.league_id=item.league_id FOR UPDATE;
    IF FOUND THEN
      v_prior_cursor:=progress.stage_cursor;
      v_prior_terminal:=progress.terminal_state;
      v_basis_reset:=COALESCE(progress.band_basis='reset',false);
      v_band_digest:=private.pick_band_digest(item.league_id);
      v_restart_marker:='restart:'||v_source||'|'||v_band_digest;
      -- A daily prefix saved under a different publication is incompatible even when bands match; restart the
      -- committed position from current once for this basis, not again on every pre-save stop.
      IF item.kind='pick-slot-projections' AND progress.source_version IS NOT NULL AND progress.source_version IS DISTINCT FROM v_source THEN
        IF progress.restart_basis IS DISTINCT FROM v_restart_marker THEN
          v_prefix_invalid:=true;
          UPDATE private.pick_refresh_league_progress saved_progress SET stage='current',stage_cursor=NULL,
            validated=0,validated_ids='{}'::uuid[],restart_basis=v_restart_marker,updated_at=now()
            WHERE saved_progress.path='daily' AND saved_progress.revision=v_revision
              AND saved_progress.generation=v_generation AND saved_progress.league_id=item.league_id;
          progress.restart_basis:=v_restart_marker;
        END IF;
        progress.stage:='current'; progress.stage_cursor:=NULL;
        IF v_stage='history' THEN v_retries:=0; END IF;
        v_stage:='current'; v_effective_stage:='current'; v_effective_after:=NULL;
      END IF;
      -- A queued or running old history page may not advance the cursor once the league was restarted on a new
      -- pricing basis; one reset per basis records its marker so repeated yields use ordinary backoff.
      IF v_basis_reset THEN
        IF progress.restart_basis IS NOT DISTINCT FROM v_restart_marker THEN
          v_basis_reset:=false;
        ELSE
          UPDATE private.pick_refresh_league_progress saved_progress SET stage='current',stage_cursor=NULL,
            validated=0,validated_ids='{}'::uuid[],restart_basis=v_restart_marker,updated_at=now()
            WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
              AND saved_progress.league_id=item.league_id;
          progress.restart_basis:=v_restart_marker; progress.stage:='current'; progress.stage_cursor:=NULL;
          IF v_stage='history' THEN v_retries:=0; END IF;
          v_stage:='current'; v_effective_stage:='current'; v_effective_after:=NULL;
        END IF;
      END IF;
      -- A current-stage retry normalized onto an already-history position must not carry its own retry count into
      -- history identity lookup or into the successor payload.
      IF NOT v_basis_reset AND NOT v_prefix_invalid AND v_stage='current' AND progress.stage='history' THEN
        v_retries:=0;
      END IF;
      IF progress.stage='history'
        AND (COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)>v_requested
          OR (COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested
            AND v_prior_terminal='processed')) THEN
        -- A predecessor replayed after its history successor already advanced or completed must not enqueue a
        -- second page at the old cursor before proof is checked.
        -- Only a runnable successor, or a succeeded successor produced by this exact repair, proves replay;
        -- an unrelated earlier success at the same cursor cannot swallow fresh work.
        SELECT existing.id INTO v_id FROM private.work_items existing
          WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
            AND (existing.status IN ('pending','running','failed')
              OR (existing.status='succeeded' AND (
                -- Strictly later committed progress in this pass, including a successor handed off by an
                -- intermediate page, proves replay without requiring the immediate predecessor identity.
                COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)>v_requested
                OR existing.payload->>'fromWorkId'=p_work_id::text)))
            AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
            AND existing.payload->>'historyStage'='history'
            AND COALESCE(NULLIF(existing.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
              =COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
            AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
                AND (v_source IS NULL OR COALESCE(existing.payload->>'sourceVersion','')=v_source)
              OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
                AND COALESCE(existing.payload->>'generation','')=v_generation)
          ORDER BY (existing.status='succeeded') ASC,existing.id DESC LIMIT 1;
        IF v_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.id=v_id AND existing.status='succeeded') THEN
          -- Only completed pricing evidence proves replay; an incomplete or stale successor is never converted
          -- into processed by returning NULL, and a later retry count does not hide same-pass completion.
          v_complete:=(private.pick_league_state(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
            v_revision,v_generation,item.league_id)->>'state'='done');
          IF v_complete THEN RETURN NULL; ELSE v_id:=NULL; v_incomplete:=true; END IF;
        END IF;
        IF v_id IS NOT NULL THEN
          IF v_stage='history'
            AND COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested THEN
            UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
              WHERE existing.id=v_id AND existing.status IN ('pending','running','failed')
                AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
          END IF;
          RETURN v_id;
        END IF;
      END IF;
    END IF;
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,stage,stage_cursor,updated_at)
      VALUES(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,v_revision,v_generation,
        item.league_id,true,v_stage,NULL,now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET
        stage=CASE WHEN pick_refresh_league_progress.band_basis='reset' THEN 'current'
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN 'history' ELSE EXCLUDED.stage END,
        stage_cursor=CASE WHEN pick_refresh_league_progress.band_basis='reset' THEN NULL
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='history'
          THEN GREATEST(COALESCE(pick_refresh_league_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid),
            COALESCE(EXCLUDED.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid))
          WHEN pick_refresh_league_progress.stage='history' AND EXCLUDED.stage='current'
          THEN pick_refresh_league_progress.stage_cursor
          ELSE EXCLUDED.stage_cursor END,
        updated_at=now()
      RETURNING stage,stage_cursor INTO v_effective_stage,v_effective_after;
  END IF;
  -- A stale current-stage yield cannot carry its retries onto a history position that already advanced; retry
  -- counts belong to the stage this unit actually runs, so replaying current work never spends a history page's
  -- allowance.
  IF v_effective_stage<>v_stage THEN v_retries:=0; END IF;
  v_after_text:=CASE WHEN v_effective_stage='history' AND v_effective_after IS NOT NULL
    AND v_effective_after<>'00000000-0000-0000-0000-000000000000'::uuid THEN v_effective_after::text
    WHEN v_effective_stage='history' THEN '00000000-0000-0000-0000-000000000000' ELSE '' END;
  v_payload:=(item.payload-'historyAfter'-'supersededByReset'-'ownerInvocation'-'deferredContinuation'-'deferredKey'-'deferredDue'-'deferredLease'-'deferredCharge')||jsonb_build_object('fromWorkId',p_work_id,
    'historyStage',v_effective_stage,'historyRetries',v_retries);
  IF v_effective_stage='history' AND v_effective_after IS NOT NULL
    AND v_effective_after<>'00000000-0000-0000-0000-000000000000'::uuid THEN
    v_payload:=v_payload||jsonb_build_object('historyAfter',v_effective_after);
  END IF;
  IF v_source IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('sourceVersion',v_source); END IF;
  -- Equal positions (including the normalized first cursor) share one active successor even across retries;
  -- without this a changed retry count or predecessor would enqueue a duplicate page at the same cursor.
  IF NOT v_basis_reset AND v_effective_stage='history' THEN
    SELECT existing.id INTO v_id FROM private.work_items existing
      WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
        AND existing.status IN ('pending','running','failed')
        AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
        AND existing.payload->>'historyStage'='history'
        AND COALESCE(NULLIF(existing.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
          =COALESCE(v_effective_after,'00000000-0000-0000-0000-000000000000'::uuid)
        AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
            AND (v_source IS NULL OR COALESCE(existing.payload->>'sourceVersion','')=v_source)
          OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
            AND COALESCE(existing.payload->>'generation','')=v_generation)
      ORDER BY existing.id DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_stage=v_effective_stage
        AND COALESCE(v_effective_after,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested THEN
        UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
          WHERE existing.id=v_id AND existing.kind=item.kind AND existing.league_id=item.league_id
            AND existing.status IN ('pending','running','failed')
            AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
      END IF;
      RETURN v_id;
    END IF;
  END IF;
  -- A basis reset creates one stable current-stage successor, independent of which stale history page happens
  -- to yield; ordinary pages keep the exact predecessor identity and effective retry count.
  IF v_basis_reset THEN
    -- A fresh recovery item (from finish or release) carries no historyStage and is the one shared current
    -- successor for this reset; reuse it instead of creating a second differently shaped item.
    SELECT existing.id INTO v_id FROM private.work_items existing
      WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
        AND existing.status IN ('pending','running','failed')
        AND (existing.payload->>'historyStage'='current'
          OR (NOT (existing.payload ? 'historyStage') AND NOT (existing.payload ? 'historyAfter')))
        AND (item.kind='pick-slot-projections' AND existing.payload->>'day'=v_revision
          OR item.kind='pick-predictions' AND existing.payload->>'sourceVersion'=v_revision
            AND COALESCE(existing.payload->>'generation','')=v_generation)
      ORDER BY existing.id DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      UPDATE private.work_items existing SET payload=existing.payload||jsonb_build_object('historyRetries',v_retries)
        WHERE existing.id=v_id AND existing.status IN ('pending','running','failed')
          AND COALESCE(existing.payload->>'historyStage','current')='current'
          AND COALESCE(existing.payload->>'historyAfter','')=''
          AND COALESCE((existing.payload->>'historyRetries')::integer,0)<v_retries;
      RETURN v_id;
    END IF;
  END IF;
  IF item.kind='pick-slot-projections' AND v_source IS NOT NULL AND NOT v_basis_reset THEN
    UPDATE private.work_items obsolete SET status='dead',completed_at=now(),
      lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error='Superseded by saved source version'
      WHERE obsolete.kind=item.kind AND obsolete.league_id=item.league_id AND obsolete.id<>p_work_id
        AND obsolete.status IN ('pending','failed') AND obsolete.payload->>'day'=v_revision
        AND COALESCE(obsolete.payload->>'sourceVersion','') IS DISTINCT FROM v_source
        AND (obsolete.payload->>'historyStage'='history' OR obsolete.payload ? 'historyAfter');
  END IF;
  v_key:='pick-cont:'||item.kind||':'||item.league_id::text||':'||COALESCE(v_revision,'')
    ||CASE WHEN item.kind='pick-slot-projections' THEN ':'||COALESCE(v_source,'') ELSE '' END
    ||':'||v_generation||':'||v_effective_stage||':'||v_after_text||':'||p_work_id::text||':'||v_retries::text;
  SELECT existing.id INTO v_id FROM private.work_items existing
    WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
      AND existing.key=v_key AND existing.status IN ('pending','running','failed')
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  -- Retained terminal work is reusable only with strict later cursor movement or completed coverage evidence.
  SELECT existing.id INTO v_id FROM private.work_items existing
    JOIN private.pick_refresh_league_progress stored ON stored.league_id=existing.league_id
      AND stored.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND stored.revision=v_revision AND stored.generation=v_generation
    WHERE existing.kind=item.kind AND existing.league_id=item.league_id AND existing.id<>p_work_id
      AND existing.key=v_key AND existing.status='succeeded'
      AND NOT COALESCE((existing.payload->>'supersededByReset')::boolean,false)
      AND ((stored.stage='history' AND stored.stage_cursor IS NOT NULL
          AND stored.stage_cursor>'00000000-0000-0000-0000-000000000000'::uuid
          AND stored.stage_cursor>COALESCE(v_prior_cursor,'00000000-0000-0000-0000-000000000000'::uuid)
          AND stored.stage_cursor>=COALESCE(p_after,'00000000-0000-0000-0000-000000000000'::uuid))
        OR (stored.decision IN ('priced','ineligible')
          AND stored.eligibility_revision=COALESCE((SELECT revision FROM private.pick_refresh_league_revisions
            WHERE league_id=item.league_id),0))
        OR (item.kind='pick-slot-projections' AND stored.saved AND stored.stage IS DISTINCT FROM 'history'))
    ORDER BY existing.id DESC LIMIT 1;
  IF v_id IS NOT NULL THEN
    -- Retained terminal work proves replay only with completed pricing evidence; a stale or unsupported terminal
    -- job stays visible instead of turning a replay into processed coverage.
    IF private.pick_league_state(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
      v_revision,v_generation,item.league_id)->>'state'='done' THEN
      RETURN NULL;
    END IF;
    v_incomplete:=true;
  END IF;
  IF v_incomplete THEN
    -- Every incomplete terminal replay, including one found before the ordinary key lookup, is charged through
    -- the shared durable recovery allowance under the current effective basis before creating a fresh successor.
    v_decision:=private.pick_recovery_allowance(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
      v_revision,v_generation,item.league_id);
    IF NOT COALESCE((v_decision->>'found')::boolean,false) THEN
      RAISE EXCEPTION 'Pick continuation progress is missing.' USING ERRCODE='PT409';
    END IF;
    IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN -1; END IF;
    v_reopen_attempt:=(v_decision->>'attempt')::integer;
    v_reopen_total:=(v_decision->>'total')::integer;
    v_reopen_stored:=v_decision->>'stored';
    v_reopen_revision:=(v_decision->>'revision')::bigint;
    v_charged:=true;
    v_key:=v_key||':reopen:'||v_reopen_total::text||':'||v_reopen_attempt::text;
  ELSE
    -- A reset-stage successor or any fresh successor after a spent recovery sequence must also respect the
    -- shared allowance, including a replay after a lost acknowledgment.
    SELECT * INTO progress FROM private.pick_refresh_league_progress saved_progress
      WHERE saved_progress.path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND saved_progress.revision=v_revision AND saved_progress.generation=v_generation
        AND saved_progress.league_id=item.league_id FOR UPDATE;
    IF FOUND THEN
      v_stored_total:=COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',2),'')::integer,0);
      v_same_basis:=progress.recovery_basis IS NOT NULL AND progress.recovery_basis LIKE
        v_revision||':'||v_generation||':'||COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
          WHERE rev.league_id=item.league_id),0)::text||':'||private.pick_band_digest(item.league_id)||'|%';
      v_at_cap:=v_stored_total>=9 OR (v_same_basis
        AND COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',3),'')::integer,
          progress.recovery_attempts,0)>=3);
    END IF;
    IF FOUND AND NOT (item.pick_saved AND NOT v_basis_reset AND NOT v_prefix_invalid)
      AND (v_basis_reset OR v_prefix_invalid OR COALESCE(progress.recovery_attempts,0)>=3 OR v_stored_total>=9) THEN
      -- A bounded pre-save budget yield on work already admitted as a final recovery keeps its durable
      -- stage and must not be charged as a new repair or reset the basis. Three deferrals are allowed;
      -- beyond that the old item fails visibly while the admitted basis proof stays intact.
      v_same_position:=NOT item.pick_saved AND NOT v_basis_reset AND v_at_cap
        AND COALESCE(progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)=v_requested
        AND (CASE WHEN v_effective_stage='history' THEN progress.stage='history'
          ELSE progress.stage IS NULL OR progress.stage='current' END);
      IF v_same_position THEN
        v_defer_count:=COALESCE(NULLIF(split_part(COALESCE(progress.recovery_basis,''),'|',4),'')::integer,0);
        IF v_defer_count>=3 THEN RETURN -1; END IF;
        v_defer_stored:=split_part(progress.recovery_basis,'|',1)||'|'||split_part(progress.recovery_basis,'|',2)
          ||'|'||split_part(progress.recovery_basis,'|',3)||'|'||(v_defer_count+1)::text;
      ELSE
        v_decision:=private.pick_recovery_allowance(CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END,
          v_revision,v_generation,item.league_id);
        IF NOT COALESCE((v_decision->>'allowed')::boolean,false) THEN RETURN -1; END IF;
        v_reopen_attempt:=(v_decision->>'attempt')::integer;
        v_reopen_total:=(v_decision->>'total')::integer;
        v_reopen_stored:=v_decision->>'stored';
        v_reopen_revision:=(v_decision->>'revision')::bigint;
        v_charged:=true;
      END IF;
    END IF;
  END IF;
  -- Ordinary budget yields at one durable stage and cursor are also consecutive no-progress stops: bound them
  -- with durable exponential backoff and visible exhaustion instead of a fresh immediately due predecessor key.
  v_run_stage:=CASE WHEN v_basis_reset OR v_prefix_invalid THEN 'current' ELSE COALESCE(item.payload->>'historyStage',
    CASE WHEN NULLIF(item.payload->>'historyAfter','') IS NOT NULL THEN 'history' ELSE 'current' END) END;
  IF v_run_stage NOT IN ('current','history') THEN v_run_stage:='current'; END IF;
  v_run_cursor:=CASE WHEN v_run_stage='history'
    THEN COALESCE(NULLIF(item.payload->>'historyAfter','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
    ELSE NULL END;
  -- A repeated call under the same full-window lease reuses its one durable intent instead of charging another
  -- deferral or nesting the previous continuation payload.
  IF item.payload->>'deferredLease'=item.lease_token::text AND item.payload->>'deferredKey'=v_key
    AND item.payload->'deferredContinuation'->>'historyStage'=v_effective_stage
    AND COALESCE(item.payload->'deferredContinuation'->>'historyAfter','')=COALESCE(v_payload->>'historyAfter','')
    AND COALESCE(item.payload->'deferredContinuation'->>'sourceVersion','')=COALESCE(v_source,'')
    AND COALESCE((item.payload->>'deferredRevision')::bigint,-1)=COALESCE((SELECT rev.revision
      FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=item.league_id),0)
    AND item.payload->>'deferredDigest'=private.pick_band_digest(item.league_id)
    AND item.payload->>'deferredSource' IS NOT DISTINCT FROM (SELECT state.content_sha256
      FROM private.trade_value_sync_state state WHERE state.id) THEN
    RETURN -2;
  END IF;
  v_live_revision:=COALESCE((SELECT rev.revision FROM private.pick_refresh_league_revisions rev
    WHERE rev.league_id=item.league_id),0);
  v_live_digest:=private.pick_band_digest(item.league_id);
  SELECT state.content_sha256 INTO v_live_source FROM private.trade_value_sync_state state WHERE state.id;
  IF NOT item.pick_saved AND NOT v_basis_reset AND NOT v_prefix_invalid AND NOT v_charged AND v_defer_stored IS NULL THEN
    v_ordinary:=true;
    IF progress.defer_exhausted THEN RETURN -1; END IF;
    -- Compare one digest sample against the basis stored at the previous stop; a changed floor starts a new
    -- consecutive-stop count and stores this same sample, so three stops on A plus one on B cannot exhaust B.
    v_digest:=v_live_digest;
    IF progress.defer_stage IS NOT DISTINCT FROM v_run_stage AND progress.defer_cursor IS NOT DISTINCT FROM v_run_cursor
      AND progress.defer_basis IS NOT DISTINCT FROM v_digest THEN
      v_ordinary_count:=COALESCE(progress.defer_count,0)+1;
    ELSE
      v_ordinary_count:=1;
    END IF;
    IF v_ordinary_count>3 THEN
      UPDATE private.pick_refresh_league_progress SET defer_stage=v_run_stage,defer_cursor=v_run_cursor,
        defer_count=3,defer_exhausted=true,defer_basis=v_digest,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
      RETURN -1;
    END IF;
    v_ordinary_until:=now()+CASE v_ordinary_count WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes'
      ELSE interval '15 minutes' END;
  END IF;
  -- At the shared window boundary keep this lease through outcome and finish; store the continuation on the
  -- owner so work_finish transfers the slot when the lease actually completes.
  IF (SELECT count(*) FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
        AND active.status IN ('pending','running','failed'))
      >=(CASE WHEN EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind IN ('pick-slot-projections','pick-predictions')
        AND active.league_id IS NULL AND active.status IN ('pending','running','failed')) THEN 63 ELSE 64 END)
    OR (SELECT count(*) FROM private.work_items active WHERE active.kind=item.kind
        AND active.league_id IS NOT NULL AND active.status IN ('pending','running','failed'))>=32 THEN
    v_deferred_charge:=CASE WHEN v_charged THEN jsonb_build_object('type','recovered','attempt',v_reopen_attempt,
        'total',v_reopen_total,'stored',v_reopen_stored,'revision',v_reopen_revision,'previous',progress.recovery_basis)
      WHEN v_defer_stored IS NOT NULL THEN jsonb_build_object('type','defer','stored',v_defer_stored)
      WHEN v_ordinary THEN jsonb_build_object('type','ordinary','stage',v_run_stage,'cursor',v_run_cursor,
        'count',v_ordinary_count,'until',v_ordinary_until,'basis',v_digest) ELSE NULL END;
    UPDATE private.work_items SET payload=payload||jsonb_build_object('deferredContinuation',v_payload,
      'deferredKey',v_key,'deferredDue',CASE WHEN v_ordinary THEN v_ordinary_until ELSE now() END,
      'deferredLease',item.lease_token::text,'deferredCharge',v_deferred_charge,
      'deferredRevision',v_live_revision,'deferredDigest',v_live_digest,'deferredSource',v_live_source)
      WHERE id=p_work_id;
    v_id:=-2;
  ELSE
    v_id:=private.pick_work_enqueue(item.kind,v_key,CASE WHEN v_ordinary THEN v_ordinary_until ELSE now() END,v_payload,item.league_id,p_work_id);
  END IF;
  -- Deferred accounting commits only with a successful handoff in work_finish; a refused transfer preserves the
  -- budget for the next attempt.
  IF v_id=-2 THEN RETURN -2; END IF;
  IF v_id IS NOT NULL AND v_id<>p_work_id THEN
    IF v_charged THEN
      UPDATE private.pick_refresh_league_progress SET recovery_attempts=v_reopen_attempt,
        recovery_revision=v_reopen_revision,recovery_basis=v_reopen_stored,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    ELSIF v_defer_stored IS NOT NULL THEN
      UPDATE private.pick_refresh_league_progress SET recovery_basis=v_defer_stored,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    ELSIF v_ordinary THEN
      UPDATE private.pick_refresh_league_progress SET defer_stage=v_run_stage,defer_cursor=v_run_cursor,
        defer_count=v_ordinary_count,defer_until=v_ordinary_until,defer_exhausted=false,
        defer_basis=v_digest,updated_at=now()
        WHERE path=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND revision=v_revision AND generation=v_generation AND league_id=item.league_id;
    END IF;
    IF v_id<0 THEN RETURN -2; END IF;
    RETURN v_id;
  END IF;
  IF v_id IS NULL THEN
    IF EXISTS(SELECT 1 FROM private.work_items existing WHERE existing.kind=item.kind
      AND existing.league_id=item.league_id AND existing.id<>p_work_id AND existing.key=v_key AND existing.status='dead') THEN
      RAISE EXCEPTION 'Pick continuation recovery is exhausted.' USING ERRCODE='PT409';
    END IF;
    RAISE EXCEPTION 'Pick continuation could not persist a durable successor.' USING ERRCODE='PT409';
  END IF;
  RETURN v_id;
END;
$$;


CREATE OR REPLACE FUNCTION public.finish_pick_batch_item(
  p_work_id bigint,p_parent_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL,
  p_priced integer DEFAULT 0,p_continued boolean DEFAULT false,p_unsupported_revision bigint DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE; v_invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key',''); v_owner uuid;
BEGIN
  -- The source publication lock is taken before any work row lock, matching publication and save order.
  IF EXISTS(SELECT 1 FROM private.work_items work WHERE work.id IN (p_work_id,p_parent_work_id)
    AND (work.kind='pick-predictions' OR work.kind='pick-source-completion')) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF parent.id IS NULL OR item.id IS NULL OR item.id=parent.id OR item.lease_token IS DISTINCT FROM parent.lease_token
    THEN RETURN false; END IF;
  -- The invoking owner is always the keyed parent; a keyed row presented as the child is a reversed attempt.
  IF item.invocation_key IS NOT NULL THEN RETURN false; END IF;
  IF NULLIF(item.payload->>'ownerInvocation','') IS NOT NULL AND (v_invocation IS NULL
    OR item.payload->>'ownerInvocation' IS DISTINCT FROM v_invocation) THEN RETURN false; END IF;
  IF v_invocation IS NULL THEN
    IF parent.invocation_key IS NOT NULL THEN RETURN false; END IF;
    -- An unkeyed sibling sharing a live keyed owner's token is not a genuine legacy pair.
    IF EXISTS(SELECT 1 FROM private.work_items owner WHERE owner.lease_token=parent.lease_token
      AND owner.invocation_key IS NOT NULL AND owner.status='running'
      AND owner.lease_until>clock_timestamp()) THEN RETURN false; END IF;
  ELSE
    SELECT owner.lease_token INTO v_owner FROM private.work_items owner
      WHERE owner.invocation_key=v_invocation::uuid AND owner.status='running'
        AND owner.lease_until>clock_timestamp() AND owner.kind IN ('pick-slot-projections','pick-predictions')
      FOR SHARE;
    IF NOT FOUND OR v_owner IS DISTINCT FROM parent.lease_token
      OR parent.invocation_key IS DISTINCT FROM v_invocation::uuid THEN RETURN false; END IF;
  END IF;
  -- Acquire the league revision before progress updates, matching saves and terminal coverage lock order.
  IF item.league_id IS NOT NULL THEN
    INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(item.league_id,0)
      ON CONFLICT(league_id) DO NOTHING;
    PERFORM 1 FROM private.pick_refresh_league_revisions WHERE league_id=item.league_id FOR UPDATE;
  END IF;
  IF p_error IS NOT NULL THEN
    PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
      left(p_error,1000),p_priced,p_continued,p_unsupported_revision);
    RETURN private.work_finish(p_work_id,parent.lease_token,p_error);
  END IF;
  -- Finish the item first with its outcome applied, so the terminal transition itself checks the source barrier.
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,
    NULL,p_priced,p_continued,p_unsupported_revision);
  RETURN private.work_finish(p_work_id,parent.lease_token,NULL);
END;
$$;


-- Return a freshly attached batch child to due work without spending an attempt or recording a failure. Used when
-- the invocation cannot start expensive work inside its approved headroom.
CREATE OR REPLACE FUNCTION public.defer_pick_batch_item(p_work_id bigint,p_parent_work_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE; v_invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key',''); v_owner uuid;
BEGIN
  -- Publication state is acquired before work lease rows, matching publication and finish lock order.
  PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR SHARE;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running'
    AND lease_until>clock_timestamp() AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running'
    AND lease_until>clock_timestamp() AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF parent.id IS NULL OR item.id IS NULL OR item.id=parent.id OR item.lease_token IS DISTINCT FROM parent.lease_token
    THEN RETURN false; END IF;
  IF item.invocation_key IS NOT NULL THEN RETURN false; END IF;
  IF NULLIF(item.payload->>'ownerInvocation','') IS NOT NULL AND (v_invocation IS NULL
    OR item.payload->>'ownerInvocation' IS DISTINCT FROM v_invocation) THEN RETURN false; END IF;
  IF v_invocation IS NULL THEN
    IF parent.invocation_key IS NOT NULL THEN RETURN false; END IF;
    -- An unkeyed sibling sharing a live keyed owner's token is not a genuine legacy pair.
    IF EXISTS(SELECT 1 FROM private.work_items owner WHERE owner.lease_token=parent.lease_token
      AND owner.invocation_key IS NOT NULL AND owner.status='running'
      AND owner.lease_until>clock_timestamp()) THEN RETURN false; END IF;
  ELSE
    SELECT owner.lease_token INTO v_owner FROM private.work_items owner
      WHERE owner.invocation_key=v_invocation::uuid AND owner.status='running'
        AND owner.lease_until>clock_timestamp() AND owner.kind IN ('pick-slot-projections','pick-predictions')
      FOR SHARE;
    IF NOT FOUND OR v_owner IS DISTINCT FROM parent.lease_token
      OR parent.invocation_key IS DISTINCT FROM v_invocation::uuid THEN RETURN false; END IF;
  END IF;
  IF item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL
    AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
        AND state.content_sha256=item.payload->>'sourceVersion')
      OR COALESCE(item.payload->>'generation','')<>private.pick_source_generation()) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
      lease_until=NULL,last_error='Superseded source publication generation'
      WHERE id=p_work_id AND status='running' AND lease_token=parent.lease_token;
    RETURN FOUND;
  END IF;
  UPDATE private.work_items SET status='pending',attempts=GREATEST(attempts-1,0),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,pick_metrics_attempt=NULL,pick_unsupported=false,
    pick_continued=false,pick_saved=false,payload=payload-'ownerInvocation'
    WHERE id=p_work_id AND status='running' AND lease_token=parent.lease_token;
  RETURN FOUND;
END;
$$;


DROP FUNCTION public.queue_trade_estimate_reanalysis(text);

-- Queue one missing trade with its own target payload, or one deterministic bounded seek continuation for the next
-- raw indexed page. Active work is returned before recovery allocation; each page examines at most 128 candidate
-- trades with one aggregated identity lookup, and work items themselves own the seek (including dead continuations).
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6',
  p_exclude_work_id bigint DEFAULT NULL,p_after uuid DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE base_key text; payload jsonb; v_id bigint; v_attempt integer; v_recovery integer;
  v_exhausted boolean:=false; v_active_other boolean; v_after uuid:=p_after; v_last uuid; v_more boolean:=false;
  v_page integer:=0; v_missing boolean:=false; v_seek_key text; v_seek_id bigint; v_seek_status text; v_run record;
  v_exclude private.work_items%ROWTYPE; v_exclude_after uuid;
BEGIN
  -- A seek continuation resumes after its own position even when it died, inheriting whether earlier pages were
  -- exhausted. A successful target callback (new or released Edge) resumes after that target while still running;
  -- a dead target deliberately rescans from the start so its recovery identities and earlier gaps are covered.
  IF p_exclude_work_id IS NOT NULL THEN
    SELECT * INTO v_exclude FROM private.work_items item WHERE item.id=p_exclude_work_id;
    IF FOUND THEN
      IF NULLIF(v_exclude.payload->>'seekAfterTrade','') IS NOT NULL THEN
        v_exclude_after:=(v_exclude.payload->>'seekAfterTrade')::uuid;
        v_after:=COALESCE(v_after,v_exclude_after);
        v_exhausted:=COALESCE((v_exclude.payload->>'seekExhausted')::boolean,false);
      ELSIF v_exclude.status='running' AND NULLIF(v_exclude.payload->>'targetTradeId','') IS NOT NULL
        AND EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=(v_exclude.payload->>'targetTradeId')::uuid
          AND h.formula_version=p_run) THEN
        v_after:=COALESCE(v_after,(v_exclude.payload->>'targetTradeId')::uuid);
      END IF;
    END IF;
  END IF;
  IF v_after IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=v_after AND h.formula_version=p_run)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-estimate'
      AND item.payload->>'runVersion'=p_run AND item.payload->>'targetTradeId'=v_after::text
      AND item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) THEN
    RETURN 1;
  END IF;
  FOR v_run IN
    WITH raw AS MATERIALIZED (
      SELECT t.id FROM public.trades t WHERE (v_after IS NULL OR t.id>v_after)
        AND t.status IN('pending','accepted','completed')
      ORDER BY t.id LIMIT 129
    ), identities AS (
      SELECT (item.payload->>'targetTradeId')::uuid AS target_trade_id,
        count(*) FILTER (WHERE item.key<>'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')) AS recovery_count,
        bool_or(item.status IN ('pending','running','failed')) AS active_any,
        bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id) AS active_other
      FROM private.work_items item JOIN raw ON item.payload->>'targetTradeId'=raw.id::text
      WHERE item.kind='trade-estimate' AND item.payload->>'runVersion'=p_run
        AND item.key IN ('reanalysis:'||p_run||':'||(item.payload->>'targetTradeId'),
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:1',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:2',
          'reanalysis:'||p_run||':'||(item.payload->>'targetTradeId')||':recovery:3')
      GROUP BY 1
    )
    SELECT raw.id,
      NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=raw.id AND h.formula_version=p_run) AS missing,
      COALESCE(identities.recovery_count,0)::integer AS attempt_count,
      COALESCE(identities.active_any,false) AS active_any,
      COALESCE(identities.active_other,false) AS active_other
    FROM raw LEFT JOIN identities ON identities.target_trade_id=raw.id
    ORDER BY raw.id
  LOOP
    v_page:=v_page+1;
    IF v_page>128 THEN v_more:=true; EXIT; END IF;
    v_last:=v_run.id;
    IF v_run.missing THEN
      v_missing:=true;
      v_attempt:=v_run.attempt_count;
      v_active_other:=v_run.active_other;
      base_key:='reanalysis:'||p_run||':'||v_run.id::text;
      payload:=jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,'targetTradeId',v_run.id);
      v_id:=private.work_enqueue('trade-estimate',base_key,now(),payload);
      IF v_id IS NOT NULL THEN RETURN 1; END IF;
      IF v_active_other THEN RETURN 1; END IF;
      IF v_attempt>=3 THEN v_exhausted:=true; CONTINUE; END IF;
      FOR v_recovery IN v_attempt+1..3 LOOP
        v_id:=private.work_enqueue('trade-estimate',base_key||':recovery:'||v_recovery::text,now(),
          payload||jsonb_build_object('recoveryAttempt',v_recovery));
        IF v_id IS NOT NULL THEN RETURN 1; END IF;
        SELECT COALESCE(bool_or(item.status IN ('pending','running','failed') AND item.id IS DISTINCT FROM p_exclude_work_id),false)
          INTO v_active_other
          FROM private.work_items item WHERE item.kind='trade-estimate'
            AND item.key IN (base_key,base_key||':recovery:1',base_key||':recovery:2',base_key||':recovery:3');
        IF v_active_other THEN RETURN 1; END IF;
      END LOOP;
      v_exhausted:=true;
    END IF;
  END LOOP;
  IF v_more AND v_last IS NOT NULL THEN
    v_seek_key:='reanalysis-seek:'||p_run||':'||v_last::text;
    SELECT item.id,item.status INTO v_seek_id,v_seek_status FROM private.work_items item
      WHERE item.kind='trade-estimate' AND item.key=v_seek_key;
    IF FOUND THEN
      IF v_seek_status IN ('pending','running','failed') THEN RETURN 1; END IF;
      RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
    END IF;
    v_seek_id:=private.work_enqueue('trade-estimate',v_seek_key,now(),
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run,
        'seekAfterTrade',v_last::text,'seekExhausted',v_exhausted));
    IF v_seek_id IS NULL THEN RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END; END IF;
    RETURN 1;
  END IF;
  IF v_missing AND v_page>0 THEN v_exhausted:=true; END IF;
  RETURN CASE WHEN v_exhausted THEN -1 ELSE 0 END;
END;
$$;


-- Ensure the current publication generation's source run. Serialize publication checks with the source state lock;
-- a stale caller cannot retire a newer generation. Queued superseded work is retired in source-then-work lock
-- order while active shared leases drain.
CREATE OR REPLACE FUNCTION private.start_pick_source_run(p_source_version text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_generation text; v_generation_changed boolean:=false; v_inserted boolean:=false;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version) THEN
    RETURN NULL;
  END IF;
  v_generation:=private.pick_source_generation();
  INSERT INTO private.pick_refresh_runs(path,revision,generation) VALUES('source',p_source_version,v_generation)
    ON CONFLICT(path,revision) DO NOTHING;
  v_inserted:=FOUND;
  UPDATE private.pick_refresh_runs SET generation=v_generation,cursor=NULL,scan_after=NULL,scan_started=false,
    scan_wrapped=false,downstream_cursor=NULL,scan_complete=false,coordinator_failures=0,coordinator_retry_pending=false,continuation_seq=0,coverage_seq=0,
    queued=0,processed=0,unchanged=0,stale=0,failed=0,unsupported=0,
    picks_changed=0,priced=0,stages=0,bytes=0,duration_ms=0,cpu_ms=NULL,cpu_unavailable=0,retries=0,
    last_progress_at=now(),created_at=now(),updated_at=now(),completed_at=NULL,rearmed_at=NULL,
    alert_state=NULL,alerted_at=NULL,alert_notified_at=NULL,recheck_seq=0,recheck_scheduled_seq=0,
    reconcile_after=NULL,reconcile_dirty=false,reconcile_repair=false,reconcile_seq=-1,reconcile_start_seq=0,
    entrant_after=NULL,entrants_complete=false
    WHERE path='source' AND revision=p_source_version AND generation IS DISTINCT FROM v_generation;
  v_generation_changed:=v_inserted OR FOUND;
  IF v_generation_changed THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
      lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication generation'
    WHERE status IN ('pending','failed')
      AND ((kind IN ('pick-predictions','pick-source-completion')
          AND COALESCE(payload->>'sourceVersion','')=p_source_version
          AND COALESCE(payload->>'generation','')<>''
          AND payload->>'generation' IS DISTINCT FROM v_generation)
        OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
          AND ((COALESCE(payload->>'sourceVersion','')=p_source_version
              AND COALESCE(payload->>'generation','')<>''
              AND payload->>'generation' IS DISTINCT FROM v_generation)
            OR (NULLIF(payload->>'legacySourceVersion','') IS NOT NULL
              AND (payload->>'legacySourceVersion'<>p_source_version
                OR COALESCE(payload->>'generation','') IS DISTINCT FROM v_generation))
            OR (NULLIF(payload->>'sourceVersion','') IS NULL
              AND NULLIF(payload->>'legacySourceVersion','') IS NULL))));
    -- Fence the prior generation immediately while keeping publication cost bounded; retention drains any remaining
    -- superseded-generation progress in indexed batches.
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path='source' AND candidate.revision=p_source_version
          AND candidate.generation IS DISTINCT FROM v_generation
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 1000);
  END IF;
  UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),lease_token=NULL,
    lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication version'
  WHERE status IN ('pending','failed')
    AND ((kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
        AND payload->>'sourceVersion' IS NOT NULL AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version)
      OR (kind='trade-revaluation-scan' AND payload->>'sourcePublication'='true'
        AND payload->>'sourceVersion' IS NOT NULL AND payload->>'sourceVersion' IS DISTINCT FROM p_source_version));
  UPDATE private.pick_refresh_runs SET completed_at=COALESCE(completed_at,now()),
    rearmed_at=COALESCE(rearmed_at,now()),scan_complete=true,alert_state='superseded',updated_at=now()
    WHERE path='source' AND revision IS DISTINCT FROM p_source_version AND completed_at IS NULL;
  -- A genuine publication generation change can change the source a daily pass must commit; fence open daily
  -- passes once for that change without erasing clean progress on repeated admissions of the same generation.
  IF v_generation_changed THEN
    UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,reconcile_after=NULL,reconcile_dirty=false,
      reconcile_repair=false,reconcile_seq=-1,reconcile_start_seq=recheck_seq+1,updated_at=now()
      WHERE path='daily' AND completed_at IS NULL;
  END IF;
  RETURN v_generation;
END;
$$;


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


-- Release trade re-analysis once per completed publication, only after the indexed scan, every league unit and all
-- current per-league coverage evidence are done. The run row makes the release once-only; each recoverable gap
-- gets its own bounded sequence key so a second invalidation has a runnable idempotent successor.
CREATE OR REPLACE FUNCTION private.release_pick_prediction_refresh(p_source_version text,p_legacy boolean DEFAULT false,p_exclude_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_generation text:=private.pick_source_generation();
  v_enqueued bigint; v_scope record; v_scan bigint; v_entered integer; v_last uuid; v_more boolean; v_more_count integer; v_try integer; v_payload jsonb; v_scan_key text;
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
  -- League units and any other coordinator for the run block release; the coordinator calling this release is
  -- excluded so its own running row does not deadlock the handoff.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.id IS DISTINCT FROM p_exclude_work_id
    AND (NOT p_legacy OR item.league_id IS NOT NULL
      OR (NOT (item.league_id IS NULL AND item.status='running' AND item.invocation_key IS NOT NULL)
        AND (item.status<>'pending' OR COALESCE((item.payload->>'coordinator')::boolean,false))))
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
      v_scan_key:=v_scope.league_season_id::text||':source:'||
        (now() AT TIME ZONE 'America/New_York')::date::text;
      v_payload:=jsonb_build_object('revaluationScan',true,'leagueId',v_scope.league_id,'seasonId',v_scope.league_season_id,
        'version',v_scope.version,'sourcePublication',true,'legacySourceVersion',p_source_version,
        'generation',private.pick_source_generation());
      v_scan:=private.work_enqueue('trade-revaluation-scan',v_scan_key,now(),v_payload,v_scope.league_id);
      IF v_scan IS NULL THEN
        UPDATE private.work_items item SET status='pending',due_at=now(),completed_at=NULL,attempts=0,
          payload=v_payload,last_error=NULL,lease_token=NULL,lease_until=NULL,invocation_key=NULL
          WHERE item.kind='trade-revaluation-scan' AND item.key=v_scan_key AND item.status='dead'
            AND item.payload->>'seasonId'=v_scope.league_season_id::text
            AND item.last_error='Ambiguous unlabelled source publication scan retired at upgrade'
          RETURNING item.id INTO v_scan;
      END IF;
      IF v_scan IS NOT NULL THEN
        PERFORM private.reserve_trade_reanalysis_day(v_scope.league_season_id);
      END IF;
    END LOOP;
  ELSE
    -- Late eligible entrants behind the completed cursor are checked in durable indexed pages; only a complete
    -- entrant pass advances to the bounded completion rule so a 10,000-league release never scans them all at once.
    IF NOT v_run.entrants_complete THEN
      -- Page eligible candidate IDs first (bounded by examined leagues, not by missing progress rows), then
      -- insert missing progress and advance the cursor to the last examined ID even when every row already existed.
      -- Page raw indexed league IDs first so sparse eligibility never scans an unbounded range; advance across
      -- rows even when none of them is eligible.
      WITH raw AS MATERIALIZED (
        SELECT league.id FROM public.leagues league
        WHERE league.id > COALESCE(v_run.entrant_after,'00000000-0000-0000-0000-000000000000'::uuid)
        ORDER BY league.id LIMIT 1000
      ), candidate AS MATERIALIZED (
        SELECT raw.id FROM raw
        WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=raw.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=raw.id AND pick.round BETWEEN 1 AND 3)
      ), added AS (
        INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
        SELECT 'source',p_source_version,v_run.generation,candidate.id,true FROM candidate
        ON CONFLICT(path,revision,generation,league_id) DO NOTHING
        RETURNING league_id)
      SELECT (SELECT count(*) FROM added),
        (SELECT raw.id FROM raw ORDER BY raw.id DESC LIMIT 1),
        (SELECT count(*) FROM raw)
        INTO v_entered,v_last,v_more_count;
      v_last:=COALESCE(v_last,v_run.entrant_after);
      v_more:=v_more_count>=1000;
      IF v_more THEN
        UPDATE private.pick_refresh_runs SET entrant_after=v_last,recheck_seq=recheck_seq+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_run.generation;
        PERFORM private.flush_pick_refresh_recheck('source',p_source_version,v_run.generation);
        RETURN false;
      END IF;
      UPDATE private.pick_refresh_runs SET entrant_after=v_last,entrants_complete=true,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_run.generation;
    END IF;
    IF NOT private.pick_reconcile_page('source',p_source_version,v_run.generation,32) THEN
      RETURN false;
    END IF;
  END IF;
  -- A wake that landed during reconciliation or left a pending coordinator must be served before rearming;
  -- otherwise it would be ignored once rearmed_at is final. Flush schedules one when drained and the active check
  -- rejects rearming while any other unit or coordinator remains.
  PERFORM private.flush_pick_refresh_recheck('source',p_source_version,v_run.generation);
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation FOR UPDATE;
  IF NOT FOUND OR v_run.recheck_seq>v_run.recheck_scheduled_seq
    OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.id IS DISTINCT FROM p_exclude_work_id
      AND (NOT p_legacy OR item.league_id IS NOT NULL
      OR (NOT (item.league_id IS NULL AND item.status='running' AND item.invocation_key IS NOT NULL)
        AND (item.status<>'pending' OR COALESCE((item.payload->>'coordinator')::boolean,false))))
      AND item.payload->>'sourceVersion'=p_source_version
      AND COALESCE(item.payload->>'generation','')=v_run.generation AND item.status IN ('pending','running','failed')) THEN
    RETURN false;
  END IF;
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  IF v_enqueued<0 THEN
    -- Record exhaustion durably without throwing away work_finish or expiry cleanup; leave the run unrearmed so the
    -- alert stays visible until missing trade targets become runnable again.
    UPDATE private.pick_refresh_runs SET alert_state='trade-reanalysis-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'trade-reanalysis-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
        AND alert_state IS DISTINCT FROM 'trade-reanalysis-exhausted';
    RETURN false;
  END IF;
  UPDATE private.pick_refresh_runs SET alert_state=CASE WHEN alert_state IN ('trade-reanalysis-exhausted','coordinator-exhausted') THEN NULL ELSE alert_state END,
    rearmed_at=now(),completed_at=COALESCE(completed_at,now()),alert_notified_at=CASE WHEN alert_state IN ('trade-reanalysis-exhausted','coordinator-exhausted') THEN NULL ELSE alert_notified_at END,updated_at=now()
    WHERE path='source' AND revision=p_source_version AND generation=v_run.generation AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  -- Legacy completion already queued today's source scan for every open scope; only the per-generation modern path
  -- fans out into the paged source completion work so the daily trade analysis is not queued twice.
  IF NOT p_legacy THEN
    FOR v_try IN 1..3 LOOP
      v_enqueued:=private.work_enqueue('pick-source-completion',p_source_version||':'||v_run.generation||
          CASE WHEN v_try=1 THEN '' ELSE ':handoff:'||txid_current()::text||':'||v_try::text END,now(),
        jsonb_build_object('sourceVersion',p_source_version,'generation',v_run.generation));
      EXIT WHEN v_enqueued IS NOT NULL;
    END LOOP;
    IF v_enqueued IS NULL AND NOT EXISTS(SELECT 1 FROM private.work_items item
      WHERE item.kind='pick-source-completion' AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','running','failed')) THEN
      UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_run.generation
          AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
    END IF;
  END IF;
  RETURN true;
END;
$$;


DROP FUNCTION public.complete_pick_prediction_refresh(text);

-- Complete a source only after its indexed scan, every league unit and its coverage evidence finish. The durable run
-- row makes the release once-only. Old workers still call this with no work id and keep their released full barrier.
CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text,p_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_legacy boolean:=p_work_id IS NULL; v_generation text;
BEGIN
  -- Lock publication state before checking the work lease or source run rows.
  PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  IF p_work_id IS NOT NULL AND (NOT private.pick_work_lease_current(p_work_id)
    OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.kind='pick-predictions'))
    THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version) THEN
    RETURN false;
  END IF;
  IF v_legacy THEN
    v_generation:=private.start_pick_source_run(p_source_version);
    IF v_generation IS NULL OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=p_source_version
        AND run.generation=v_generation AND run.scan_started)
      OR EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress WHERE progress.path='source'
        AND progress.revision=p_source_version AND progress.generation=v_generation) THEN
      -- A started modern scan or modern progress owns terminal eligibility and recovery for this run. An old caller
      -- without a work id must go through the modern gap checks rather than certifying scan completion and releasing
      -- directly, even when the admitted leagues were deleted before any progress row survived.
      v_legacy:=false;
    ELSE
      UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=p_source_version
        AND generation=v_generation;
      IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
        AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
        AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
        AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
          OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
            AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
        RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
      END IF;
      RETURN private.release_pick_prediction_refresh(p_source_version,true,p_work_id);
    END IF;
  END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND OR v_run.generation IS DISTINCT FROM private.pick_source_generation() THEN
    RETURN false;
  END IF;
  RETURN private.release_pick_prediction_refresh(p_source_version,false,p_work_id);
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
  SELECT * INTO trade FROM public.trades WHERE id=p_trade_id;
  IF NOT FOUND OR trade.status NOT IN('pending','accepted','completed') THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM public.trade_estimate_history WHERE trade_id=p_trade_id AND formula_version=p_run) THEN RETURN NULL; END IF;
  SELECT * INTO league FROM public.leagues WHERE id=trade.league_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO season FROM public.league_seasons WHERE id=trade.league_season_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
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
  SELECT * INTO trade FROM public.trades WHERE id=p_trade_id FOR UPDATE;
  IF NOT FOUND OR trade.status NOT IN('pending','accepted','completed') THEN RETURN NULL; END IF;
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


-- Advance one ordered season of source-publication trade revaluation at a time. The bounded paged scan publishes
-- its cache once on its final page and work_finish calls back here when it succeeds, so the cursor advances only
-- after confirmed consumption and no polling work accumulates while a scan is active.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_item private.work_items%ROWTYPE; scope record;
  v_generation text; active integer; v_scan bigint; v_status text; v_key text; v_round integer; v_seq bigint; v_try integer;
  v_dead integer; v_resume bigint;
BEGIN
  SELECT * INTO v_item FROM private.work_items WHERE id=p_work_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_generation:=COALESCE(v_item.payload->>'generation','');
  PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id AND state.content_sha256=p_source_version)
    OR v_generation IS DISTINCT FROM private.pick_source_generation() THEN RETURN; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version
    AND generation=v_generation AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO active FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
    AND item.payload->>'sourcePublication'='true' AND item.payload->>'sourceVersion'=p_source_version
    AND COALESCE(item.payload->>'generation','')=v_generation AND item.status IN ('pending','running','failed');
  IF active>0 THEN RETURN; END IF;
  FOR v_round IN 1..100 LOOP
    SELECT queued.league_id,queued.league_season_id,queued.version INTO scope
    FROM private.screen_refresh_queue queued
      JOIN public.league_seasons season ON season.id=queued.league_season_id
      JOIN public.leagues league ON league.id=season.league_id AND league.deleted_at IS NULL
    WHERE (v_run.downstream_cursor IS NULL OR queued.league_season_id>v_run.downstream_cursor)
      AND EXISTS(SELECT 1 FROM public.league_seasons current_season
        WHERE current_season.league_id=season.league_id AND current_season.is_current)
      AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
        AND trade.status IN ('pending','accepted'))
    ORDER BY queued.league_season_id LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    v_key:=scope.league_season_id::text||':source:'||(now() AT TIME ZONE 'America/New_York')::date::text;
    -- Consumption evidence is this publication generation's own succeeded scan for the season, never a previous
    -- same-day success from another generation.
    SELECT item.id INTO v_scan FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'
        AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_generation
        AND item.payload->>'seasonId'=scope.league_season_id::text AND item.status='succeeded'
        AND EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
          JOIN private.trade_revaluation_scan_consumptions consumed ON consumed.league_season_id=scans.league_season_id
            AND consumed.source_version=scans.source_version AND consumed.model_version IS NOT DISTINCT FROM scans.model_version
            AND consumed.generation=v_generation
            AND consumed.pass=COALESCE(item.payload->>'scanPass','')
            AND consumed.model_version=COALESCE(NULLIF(item.payload->>'scanModel',''),consumed.model_version)
          WHERE scans.league_season_id=scope.league_season_id
            AND scans.next_change_at>now()
            AND scans.source_version=private.trade_revaluation_source_version(scope.league_season_id))
        AND NOT EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='trade-revaluation-scan'
          AND other.payload->>'sourcePublication'='true' AND other.payload->>'sourceVersion'=p_source_version
          AND COALESCE(other.payload->>'generation','')=v_generation
          AND other.payload->>'seasonId'=scope.league_season_id::text
          AND other.status IN ('pending','running','failed'))
      ORDER BY item.id DESC LIMIT 1;
    IF v_scan IS NOT NULL THEN
      UPDATE private.pick_refresh_runs SET downstream_cursor=scope.league_season_id,
        updated_at=now(),last_progress_at=now(),
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END
        WHERE path='source' AND revision=p_source_version AND generation=v_generation;
      v_run.downstream_cursor:=scope.league_season_id;
      CONTINUE;
    END IF;
    SELECT count(*) INTO v_dead FROM private.work_items item
      WHERE item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'
        AND item.payload->>'sourceVersion'=p_source_version
        AND COALESCE(item.payload->>'generation','')=v_generation
        AND item.payload->>'seasonId'=scope.league_season_id::text AND item.status='dead';
    IF v_dead>=3 THEN
      UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
        WHERE path='source' AND revision=p_source_version AND generation=v_generation
          AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
      RETURN;
    END IF;
    v_scan:=private.work_enqueue('trade-revaluation-scan',v_key,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
        'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
        'sourceVersion',p_source_version,'generation',v_generation,
        'nextSeason',scope.league_season_id),scope.league_id);
    IF v_scan IS NULL THEN
      -- Retry keys include the publication generation and search past retained terminal keys instead of
      -- resetting the sequence per generation and silently colliding with an earlier attempt.
      FOR v_try IN 1..8 LOOP
        UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_generation
          RETURNING continuation_seq INTO v_seq;
        v_scan:=private.work_enqueue('trade-revaluation-scan',v_key||':retry:'||v_generation||':'||v_seq::text,now(),
          jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,
            'seasonId',scope.league_season_id,'version',scope.version,'sourcePublication',true,
            'sourceVersion',p_source_version,'generation',v_generation,
            'nextSeason',scope.league_season_id),scope.league_id);
        EXIT WHEN v_scan IS NOT NULL;
      END LOOP;
      IF v_scan IS NULL THEN
        UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
          WHERE path='source' AND revision=p_source_version AND generation=v_generation
            AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
        RETURN;
      END IF;
    END IF;
    -- Reserve the one extra analysis allowance per season and Eastern day atomically across modern, legacy,
    -- replacement and retry keys; a pending scan that already granted it cannot be granted twice.
    PERFORM private.reserve_trade_reanalysis_day(scope.league_season_id);
    RETURN;
  END LOOP;
  v_resume:=NULL;
  FOR v_try IN 1..3 LOOP
    UPDATE private.pick_refresh_runs SET continuation_seq=continuation_seq+1,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation
      RETURNING continuation_seq INTO v_seq;
    v_resume:=private.work_enqueue('pick-source-completion',p_source_version||':'||v_generation||':resume:'||
      COALESCE(v_run.downstream_cursor::text,'00000000-0000-0000-0000-000000000000')||':'||v_seq::text,now(),
      jsonb_build_object('sourceVersion',p_source_version,'generation',v_generation,'fromWorkId',p_work_id));
    EXIT WHEN v_resume IS NOT NULL;
  END LOOP;
  IF v_resume IS NULL THEN
    UPDATE private.pick_refresh_runs SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE path='source' AND revision=p_source_version AND generation=v_generation
        AND alert_state IS DISTINCT FROM 'source-completion-exhausted';
  END IF;
END;
$$;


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


-- Select one stable indexed page of eligible leagues for a daily or source scan. The scan rotates around a
-- persistent per-path resume point so a new publication or day cannot repeatedly starve the same high ids.
CREATE OR REPLACE FUNCTION private.pick_refresh_next_page(
  p_path text,p_revision text,p_generation text,p_limit integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run private.pick_refresh_runs%ROWTYPE; v_after uuid; v_cursor uuid; v_wrapped boolean;
  v_ids uuid[]; v_more boolean:=false; v_global uuid; v_limit integer:=GREATEST(COALESCE(p_limit,0),0);
  v_part uuid[]; v_last uuid; v_start uuid; v_exists boolean; v_high integer; v_low integer; v_emitted uuid;
BEGIN
  SELECT * INTO run FROM private.pick_refresh_runs WHERE path=p_path AND revision=p_revision FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ids','[]'::jsonb,'more',false); END IF;
  IF NOT run.scan_started THEN
    SELECT cursor INTO v_global FROM private.pick_refresh_scan_cursors WHERE path=p_path;
    v_after:=v_global; v_cursor:=NULL; v_wrapped:=false;
    UPDATE private.pick_refresh_runs SET scan_started=true,scan_after=v_after,cursor=NULL,scan_wrapped=false
      WHERE path=p_path AND revision=p_revision;
  ELSE
    v_after:=run.scan_after; v_cursor:=run.cursor; v_wrapped:=run.scan_wrapped;
  END IF;
  IF v_limit=0 THEN
    IF v_wrapped THEN
      IF p_path='daily' THEN
        SELECT EXISTS(SELECT 1 FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_cursor IS NULL OR league.id>v_cursor) AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)) INTO v_exists;
      ELSE
        SELECT EXISTS(SELECT 1 FROM public.leagues league
          WHERE (v_cursor IS NULL OR league.id>v_cursor) AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)) INTO v_exists;
      END IF;
    ELSE
      v_start:=COALESCE(v_cursor,v_after);
      IF p_path='daily' THEN
        SELECT EXISTS(SELECT 1 FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_start IS NULL OR league.id>v_start OR (v_after IS NOT NULL AND league.id<=v_after))
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)) INTO v_exists;
      ELSE
        SELECT EXISTS(SELECT 1 FROM public.leagues league
          WHERE (v_start IS NULL OR league.id>v_start OR (v_after IS NOT NULL AND league.id<=v_after))
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)) INTO v_exists;
      END IF;
    END IF;
    RETURN jsonb_build_object('ids','[]'::jsonb,'more',v_exists);
  END IF;
  IF NOT v_wrapped THEN
    v_start:=COALESCE(v_cursor,v_after);
    IF p_path='daily' THEN
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_start IS NULL OR league.id>v_start)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
        ORDER BY league.id LIMIT v_limit+1) page;
    ELSE
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league
          WHERE (v_start IS NULL OR league.id>v_start)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)
        ORDER BY league.id LIMIT v_limit+1) page;
    END IF;
    IF cardinality(v_ids)>v_limit THEN
      v_ids:=v_ids[1:v_limit]; v_more:=true;
      SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
      v_cursor:=v_last;
    ELSIF v_after IS NOT NULL THEN
      v_wrapped:=true; v_high:=cardinality(v_ids);
      IF p_path='daily' THEN
        SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_part FROM (
          SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL AND league.id<=v_after
            AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
            AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
          ORDER BY league.id LIMIT GREATEST(1,v_limit-v_high+1)) page;
      ELSE
        SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_part FROM (
          SELECT league.id FROM public.leagues league WHERE league.id<=v_after
            AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)
          ORDER BY league.id LIMIT GREATEST(1,v_limit-v_high+1)) page;
      END IF;
      v_ids:=v_ids||v_part;
      v_more:=cardinality(v_ids)>v_limit;
      IF v_more THEN v_ids:=v_ids[1:v_limit]; END IF;
      -- Rotated order emits the high segment first, then the low segment, so the resume point is the last
      -- emitted low id when any low id fits; a full high page leaves the low segment unstarted (NULL seek).
      v_low:=LEAST(cardinality(v_part),GREATEST(0,v_limit-v_high));
      IF v_low>0 THEN v_cursor:=v_ids[v_high+v_low];
      ELSIF cardinality(v_part)>0 THEN v_cursor:=NULL; v_more:=true;
      ELSE v_cursor:=NULL;
      END IF;
    ELSE
      IF cardinality(v_ids)>0 THEN
        SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
        v_cursor:=v_last;
      END IF;
    END IF;
  ELSE
    IF p_path='daily' THEN
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
          AND (v_cursor IS NULL OR league.id>v_cursor)
          AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
        ORDER BY league.id LIMIT v_limit+1) page;
    ELSE
      SELECT COALESCE(array_agg(page.id ORDER BY page.id),'{}') INTO v_ids FROM (
        SELECT league.id FROM public.leagues league
          WHERE (v_cursor IS NULL OR league.id>v_cursor)
          AND (v_after IS NULL OR league.id<=v_after)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND pick.round BETWEEN 1 AND 3)
        ORDER BY league.id LIMIT v_limit+1) page;
    END IF;
    IF cardinality(v_ids)>v_limit THEN
      v_ids:=v_ids[1:v_limit]; v_more:=true;
    END IF;
    IF cardinality(v_ids)>0 THEN
      SELECT id INTO v_last FROM unnest(v_ids) id ORDER BY id DESC LIMIT 1;
      v_cursor:=v_last;
    END IF;
  END IF;
  UPDATE private.pick_refresh_runs SET cursor=v_cursor,scan_after=v_after,scan_wrapped=v_wrapped
    WHERE path=p_path AND revision=p_revision;
  IF cardinality(v_ids)>0 THEN
    -- The global resume point follows the last emitted id in rotated order, while a wrapped high-only page
    -- keeps its NULL within-run seek to start the low segment on the next page.
    v_emitted:=v_ids[cardinality(v_ids)];
    INSERT INTO private.pick_refresh_scan_cursors(path,cursor) VALUES(p_path,v_emitted)
      ON CONFLICT(path) DO UPDATE SET cursor=EXCLUDED.cursor;
  END IF;
  RETURN jsonb_build_object('ids',to_jsonb(COALESCE(v_ids,'{}'::uuid[])),'more',v_more);
END;
$$;


-- Schedule one scan coordinator for a run's pending recheck once no league work or coordinator is active for it.
-- The run row serializes this with wakeups: a change that commits while a coordinator is running leaves the dirty
-- sequence ahead of the scheduled one so the coordinator's finish queues a successor. Recovery attempts and totals
-- on league progress are never touched here, so the three-attempt and nine-total caps stay in force.
CREATE OR REPLACE FUNCTION private.flush_pick_refresh_recheck(p_path text,p_revision text,p_generation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_active boolean; v_pending boolean; v_work bigint;
BEGIN
  SELECT * INTO v_run FROM private.pick_refresh_runs run
    WHERE run.path=p_path AND run.revision=p_revision
      AND (p_path='daily' OR run.generation=COALESCE(p_generation,''))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_path='daily' THEN
    IF v_run.completed_at IS NOT NULL THEN
      -- A change that lands after the closing reconciliation RPC while its coordinator is still running reopens
      -- the day; otherwise a completed day is never reopened by this helper.
      IF v_run.recheck_seq<=v_run.recheck_scheduled_seq
        OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=v_run.revision
          AND item.status IN ('pending','running','failed')) THEN
        RETURN false;
      END IF;
      UPDATE private.pick_refresh_runs SET completed_at=NULL,updated_at=now()
        WHERE path='daily' AND revision=v_run.revision;
      v_run.completed_at:=NULL;
    END IF;
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.payload->>'day'=v_run.revision AND item.status IN ('pending','running','failed')),
      EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NULL AND item.payload->>'day'=v_run.revision
        AND item.status IN ('pending','failed'))
      INTO v_active,v_pending;
  ELSE
    IF v_run.rearmed_at IS NOT NULL
      OR v_run.generation IS DISTINCT FROM private.pick_source_generation()
      OR v_run.revision IS DISTINCT FROM (SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id) THEN
      RETURN false;
    END IF;
    SELECT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
        AND item.payload->>'sourceVersion'=v_run.revision
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','running','failed')),
      EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
        AND item.league_id IS NULL AND item.payload->>'sourceVersion'=v_run.revision
        AND COALESCE(item.payload->>'generation','')=v_run.generation
        AND item.status IN ('pending','failed'))
      INTO v_active,v_pending;
  END IF;
  IF v_run.recheck_seq<=v_run.recheck_scheduled_seq AND NOT v_run.coordinator_retry_pending THEN RETURN false; END IF;
  IF v_active THEN
    -- A pending or retrying coordinator already covers every committed change; a running one may have passed its
    -- read, so leave the dirty sequence for its finish to pick up and schedule a successor.
    IF v_pending THEN
      UPDATE private.pick_refresh_runs SET recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),
        coordinator_retry_pending=false WHERE path=v_run.path AND revision=v_run.revision;
    END IF;
    RETURN false;
  END IF;
  IF p_path='daily' THEN
    v_work:=private.pick_work_enqueue('pick-slot-projections',
      v_run.revision||':recheck:'||txid_current()::text||':'||v_run.recheck_seq::text,
      CASE WHEN v_run.coordinator_failures>0 THEN now()+make_interval(secs=>60*power(2,least(v_run.coordinator_failures,4))::int) ELSE now() END,
      jsonb_build_object('day',v_run.revision,'coordinator',true,'recheckSeq',v_run.recheck_seq),NULL);
  ELSE
    v_work:=private.pick_work_enqueue('pick-predictions',
      'source:'||v_run.revision||':'||v_run.generation||':recheck:'||txid_current()::text||':'||v_run.recheck_seq::text,
      CASE WHEN v_run.coordinator_failures>0 THEN now()+make_interval(secs=>60*power(2,least(v_run.coordinator_failures,4))::int) ELSE now() END,
      jsonb_build_object('sourceVersion',v_run.revision,'generation',v_run.generation,'coordinator',true,
        'recheckSeq',v_run.recheck_seq),NULL);
  END IF;
  IF v_work IS NOT NULL THEN
    UPDATE private.pick_refresh_runs SET recheck_scheduled_seq=GREATEST(recheck_scheduled_seq,v_run.recheck_seq),
      coordinator_retry_pending=false WHERE path=v_run.path AND revision=v_run.revision;
    RETURN true;
  END IF;
  RETURN false;
END;
$$;


-- Records durable corrections for open pick runs whose player-value inputs moved; bounded dispatch/finish drains
-- index those runs and schedule coalesced coordinators. A running coordinator leaves the sequence pending so its
-- finish schedules a successor without rearming any league's three-attempt or nine-total recovery caps.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_recheck()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Record the durable correction only; dispatch and work finish drain bounded groups outside foreground writes.
  UPDATE private.pick_refresh_runs run SET recheck_seq=run.recheck_seq+1,
    completed_at=CASE WHEN run.path='daily' AND run.completed_at IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
        AND item.league_id IS NULL AND item.payload->>'day'=run.revision
        AND item.status IN ('pending','running','failed')) THEN NULL ELSE run.completed_at END
    WHERE run.coordinator_failures<3 AND ((run.path='daily' AND (run.completed_at IS NULL
        OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND item.league_id IS NULL AND item.payload->>'day'=run.revision
          AND item.status IN ('pending','running','failed'))))
      OR (run.path='source' AND run.scan_complete AND run.rearmed_at IS NULL
        AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        AND run.generation=private.pick_source_generation()));
END;
$$;


-- Drain a bounded indexed group of durable pick recheck corrections. Each flushed run queues at most one coalesced
-- coordinator through shared admission, so foreground writes only record corrections and dispatch/work finish
-- continue the rest on later turns without holding run locks beyond the group.
CREATE OR REPLACE FUNCTION private.drain_pick_refresh_recheck(p_limit integer DEFAULT 8)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record; v_count integer:=0;
BEGIN
  FOR v_run IN SELECT run.path,run.revision,run.generation FROM private.pick_refresh_runs run
    WHERE (run.recheck_seq>run.recheck_scheduled_seq OR run.coordinator_retry_pending)
      AND ((run.path='daily' AND (run.completed_at IS NULL
          OR EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
            AND item.league_id IS NULL AND item.payload->>'day'=run.revision
            AND item.status IN ('pending','running','failed'))))
        OR (run.path='source' AND run.completed_at IS NULL AND run.rearmed_at IS NULL
          AND run.revision=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
          AND run.generation=private.pick_source_generation()))
    ORDER BY run.path,run.revision,run.generation
    LIMIT LEAST(GREATEST(COALESCE(p_limit,8),1),32)
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM private.flush_pick_refresh_recheck(v_run.path,v_run.revision,v_run.generation);
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$$;


-- Season totals drive replacement-player averages and therefore the dynasty pick value floor. Only rows whose
-- scoring inputs changed wake open runs, all changes in one transaction coalesce into one wake, and an active
-- league unit or coordinator carries the dirty sequence to its finish.
CREATE OR REPLACE FUNCTION private.wake_pick_refresh_from_totals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_effective boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM wake_totals_new) THEN RETURN NULL; END IF;
  ELSIF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM wake_totals_old) THEN RETURN NULL; END IF;
  ELSE
    SELECT EXISTS(SELECT 1 FROM wake_totals_new n FULL JOIN wake_totals_old o USING(player_id,season_year)
      WHERE n.player_id IS NULL OR o.player_id IS NULL
        OR n.games_played IS DISTINCT FROM o.games_played OR n.points IS DISTINCT FROM o.points
        OR n.rebounds IS DISTINCT FROM o.rebounds OR n.assists IS DISTINCT FROM o.assists
        OR n.steals IS DISTINCT FROM o.steals OR n.blocks IS DISTINCT FROM o.blocks
        OR n.turnovers IS DISTINCT FROM o.turnovers
        OR n.three_pointers_made IS DISTINCT FROM o.three_pointers_made
        OR n.field_goals_made IS DISTINCT FROM o.field_goals_made
        OR n.field_goals_attempted IS DISTINCT FROM o.field_goals_attempted
        OR n.free_throws_made IS DISTINCT FROM o.free_throws_made
        OR n.free_throws_attempted IS DISTINCT FROM o.free_throws_attempted
        OR n.double_double IS DISTINCT FROM o.double_double
        OR n.triple_double IS DISTINCT FROM o.triple_double) INTO v_effective;
    IF NOT v_effective THEN RETURN NULL; END IF;
  END IF;
  IF COALESCE(current_setting('pancake.pick_refresh_totals_wake',true),'')='1' THEN RETURN NULL; END IF;
  PERFORM set_config('pancake.pick_refresh_totals_wake','1',true);
  PERFORM private.wake_pick_refresh_recheck();
  RETURN NULL;
END;
$$;


-- Record a committed save's league-stage accounting before any later error can roll the caller's counters back.
CREATE OR REPLACE FUNCTION private.note_pick_save(
  p_work_id bigint,p_league_id uuid,p_input_revision bigint,p_changed integer,p_priced integer,p_validated integer DEFAULT 0,
  p_validated_ids uuid[] DEFAULT NULL,
  p_band_basis text DEFAULT NULL,p_save_kind text DEFAULT NULL,
  p_stage text DEFAULT NULL,p_cursor uuid DEFAULT NULL,p_validated_override integer DEFAULT NULL,
  p_source_version text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; v_path text; v_revision text; v_generation text; v_reset boolean; v_has_current boolean;
  v_found boolean; stored private.pick_refresh_league_progress%ROWTYPE;
  v_old_changed bigint:=0; v_old_state text; v_changed_count bigint:=GREATEST(COALESCE(p_changed,0),0);
  v_priced_count bigint:=GREATEST(COALESCE(p_priced,0),0); v_validated_count bigint:=GREATEST(COALESCE(p_validated,0),0);
  v_was_saved boolean:=false; v_stage text; v_stage_cursor uuid; v_ids uuid[]; v_band_changed boolean:=false; v_history_save boolean:=p_save_kind='history'; v_reset_basis boolean:=false; v_advanced boolean:=false;
  v_source text; v_source_changed boolean:=false;
BEGIN
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND league_id=p_league_id;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') THEN RETURN; END IF;
  v_was_saved:=item.pick_saved;
  v_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  v_revision:=CASE WHEN v_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  v_generation:=CASE WHEN v_path='source' THEN COALESCE(item.payload->>'generation','') ELSE '' END;
  v_source:=CASE WHEN v_path='source' THEN COALESCE(p_source_version,v_revision) ELSE p_source_version END;
  IF v_revision IS NULL THEN RETURN; END IF;
  -- Run before progress, matching outcome accounting and publication start order.
  PERFORM 1 FROM private.pick_refresh_runs run WHERE run.path=v_path AND run.revision=v_revision
    AND (v_path<>'source' OR run.generation=v_generation) FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO stored FROM private.pick_refresh_league_progress
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation FOR UPDATE;
  v_found:=FOUND;
  v_source_changed:=v_found AND v_path='daily' AND stored.source_version IS DISTINCT FROM v_source;
  v_has_current:=v_found AND stored.priced_revision_min IS NOT NULL;
  v_stage:=CASE WHEN v_found AND stored.stage IS NOT NULL THEN stored.stage ELSE COALESCE(item.payload->>'historyStage','') END;
  v_stage_cursor:=CASE WHEN v_found AND stored.stage IS NOT NULL THEN stored.stage_cursor
    ELSE NULLIF(item.payload->>'historyAfter','')::uuid END;
  v_reset:=NOT v_was_saved AND (v_stage<>'history' OR v_stage_cursor IS NULL
    OR v_stage_cursor='00000000-0000-0000-0000-000000000000'::uuid);
  -- A first history page may not replace the current stage's pricing basis with history evidence.
  v_reset:=v_reset AND (v_stage<>'history' OR NOT v_has_current);
  IF v_source_changed THEN v_reset:=true; END IF;
  IF v_found THEN
    v_old_changed:=stored.changed; v_old_state:=stored.terminal_state;
    v_band_changed:=COALESCE(stored.band_basis='reset',false) OR (stored.band_basis IS NOT NULL AND p_band_basis IS NOT NULL
      AND stored.band_basis IS DISTINCT FROM p_band_basis);
    v_reset_basis:=COALESCE(v_band_changed,false) AND (v_history_save OR (v_path='daily' AND stored.band_basis IS DISTINCT FROM 'reset'));
    IF COALESCE(v_band_changed,false) THEN
      -- A change in effective bands (for example the replacement-player floor) restarts pricing evidence.
      -- History pages cannot clear the reset: only a fresh current save establishes the new basis.
      v_reset:=true;
    END IF;
    -- Clear no-progress deferral only when this save advances the verified position or completes a stage.
    v_advanced:=v_reset_basis OR COALESCE(v_band_changed,false) OR v_source_changed
      OR (p_stage='history' AND stored.stage IS DISTINCT FROM 'history')
      OR (p_stage='history' AND p_cursor IS NOT NULL AND (stored.stage_cursor IS NULL OR p_cursor>stored.stage_cursor))
      OR (p_stage='current' AND (stored.stage IS DISTINCT FROM 'current'
        OR (p_input_revision IS NOT NULL AND p_input_revision > COALESCE(stored.priced_revision_max,0))));
    IF v_advanced THEN UPDATE private.work_items SET pick_saved=true WHERE id=p_work_id; END IF;
    -- Each proven pick id is credited once per progress row, so replaying a page cannot fill another pick's gap.
    v_ids:=CASE WHEN p_validated_ids IS NULL THEN stored.validated_ids
      WHEN v_reset THEN ARRAY(SELECT DISTINCT unnest(p_validated_ids))
      ELSE ARRAY(SELECT DISTINCT unnest(stored.validated_ids||p_validated_ids)) END;
    UPDATE private.pick_refresh_league_progress SET saved=true,
      decision=CASE WHEN v_reset THEN NULL ELSE decision END,
      stage=CASE WHEN v_reset_basis OR COALESCE(v_band_changed,false) THEN 'current'
        WHEN p_stage IS NOT NULL THEN p_stage WHEN v_reset THEN 'current' ELSE stage END,
      stage_cursor=CASE WHEN v_reset_basis OR COALESCE(v_band_changed,false) THEN NULL
        WHEN p_stage='history' THEN
          CASE WHEN v_reset THEN p_cursor
            WHEN p_cursor IS NULL THEN CASE WHEN stage='history' THEN stage_cursor ELSE NULL END
            WHEN stage='history' AND stage_cursor IS NOT NULL AND p_cursor<stage_cursor THEN stage_cursor
            ELSE p_cursor END
        WHEN p_stage='current' THEN NULL
        WHEN v_reset THEN NULL ELSE stage_cursor END,
      changed=stored.changed+v_changed_count,
      priced=stored.priced+v_priced_count,
      validated=CASE WHEN v_reset_basis THEN 0
        WHEN p_validated_override IS NOT NULL THEN GREATEST(p_validated_override,0)
        WHEN p_validated_ids IS NOT NULL THEN cardinality(v_ids)
        WHEN v_reset THEN v_validated_count ELSE stored.validated+v_validated_count END,
      validated_ids=CASE WHEN v_reset_basis THEN '{}'::uuid[] ELSE v_ids END,
      source_version=v_source,
      band_basis=CASE WHEN v_reset_basis THEN 'reset'
        WHEN p_band_basis IS NOT NULL THEN p_band_basis ELSE stored.band_basis END,
      priced_revision_min=CASE WHEN v_reset_basis THEN NULL WHEN p_input_revision IS NULL THEN stored.priced_revision_min
        WHEN v_reset THEN p_input_revision ELSE LEAST(COALESCE(stored.priced_revision_min,p_input_revision),p_input_revision) END,
      priced_revision_max=CASE WHEN v_reset_basis THEN NULL WHEN p_input_revision IS NULL THEN stored.priced_revision_max
        WHEN v_reset THEN p_input_revision ELSE GREATEST(COALESCE(stored.priced_revision_max,p_input_revision),p_input_revision) END,
      defer_stage=CASE WHEN v_advanced THEN NULL ELSE defer_stage END,
      defer_cursor=CASE WHEN v_advanced THEN NULL ELSE defer_cursor END,
      defer_count=CASE WHEN v_advanced THEN 0 ELSE defer_count END,
      defer_until=CASE WHEN v_advanced THEN NULL ELSE defer_until END,
      defer_exhausted=CASE WHEN v_advanced THEN false ELSE defer_exhausted END,
      defer_basis=CASE WHEN v_advanced THEN NULL ELSE defer_basis END,
      recovery_basis=CASE WHEN v_advanced AND recovery_basis IS NOT NULL
        THEN split_part(recovery_basis,'|',1)||'|'||split_part(recovery_basis,'|',2)||'|'||split_part(recovery_basis,'|',3)
        ELSE recovery_basis END,
      updated_at=now()
    WHERE path=v_path AND revision=v_revision AND league_id=p_league_id AND generation=v_generation;
  ELSE
    UPDATE private.work_items SET pick_saved=true WHERE id=p_work_id;
    v_ids:=CASE WHEN p_validated_ids IS NULL THEN '{}'::uuid[]
      ELSE ARRAY(SELECT DISTINCT unnest(p_validated_ids)) END;
    INSERT INTO private.pick_refresh_league_progress(path,revision,generation,source_version,league_id,scanned,saved,changed,priced,validated,
      validated_ids,band_basis,terminal_state,priced_revision_min,priced_revision_max,stage,stage_cursor,updated_at)
    VALUES(v_path,v_revision,v_generation,v_source,p_league_id,true,true,v_changed_count,v_priced_count,
      CASE WHEN p_validated_override IS NOT NULL THEN GREATEST(p_validated_override,0)
        WHEN p_validated_ids IS NOT NULL THEN cardinality(v_ids) ELSE v_validated_count END,
      v_ids,p_band_basis,NULL,p_input_revision,p_input_revision,
      CASE WHEN p_stage IN ('current','history') THEN p_stage ELSE NULL END,
      CASE WHEN p_stage='history' THEN p_cursor ELSE NULL END,now());
  END IF;
  UPDATE private.pick_refresh_runs SET
    picks_changed=picks_changed+v_changed_count,priced=priced+v_priced_count,
    unchanged=unchanged-CASE WHEN v_old_state='processed' AND v_old_changed=0 AND v_changed_count>0 THEN 1 ELSE 0 END,
    updated_at=now()
  WHERE path=v_path AND revision=v_revision AND (v_path<>'source' OR generation=v_generation);
  IF v_reset_basis THEN
    -- A changed pricing basis makes queued history successors obsolete; the running page converges on one
    -- current-stage successor from the start instead of replaying its old cursor.
    UPDATE private.work_items retired SET
      status=CASE WHEN retired.status='succeeded' THEN retired.status ELSE 'dead' END,
      completed_at=CASE WHEN retired.status='succeeded' THEN retired.completed_at ELSE now() END,
      last_error=CASE WHEN retired.status='succeeded' THEN retired.last_error ELSE 'Superseded by pricing basis reset' END,
      payload=CASE WHEN retired.status='succeeded' THEN retired.payload||jsonb_build_object('supersededByReset',true) ELSE retired.payload END
      WHERE retired.kind=CASE WHEN v_path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND retired.league_id=p_league_id AND retired.id<>p_work_id
        AND (retired.status IN ('pending','failed') OR (retired.status='succeeded'
          AND NOT COALESCE((retired.payload->>'supersededByReset')::boolean,false)))
        AND (retired.payload->>'day'=v_revision OR (retired.payload->>'sourceVersion'=v_revision
          AND COALESCE(retired.payload->>'generation','')=v_generation))
        AND (retired.payload->>'historyStage'='history' OR retired.payload ? 'historyAfter');
    UPDATE private.work_items resetting SET payload=resetting.payload||jsonb_build_object('supersededByReset',true)
      WHERE resetting.id=p_work_id;
  END IF;
  IF v_path='daily' AND v_source_changed THEN
    UPDATE private.work_items obsolete SET status='dead',completed_at=now(),
      lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error='Superseded by saved source version'
      WHERE obsolete.kind='pick-slot-projections' AND obsolete.league_id=p_league_id AND obsolete.id<>p_work_id
        AND obsolete.status IN ('pending','failed') AND obsolete.payload->>'day'=v_revision
        AND COALESCE(obsolete.payload->>'sourceVersion','') IS DISTINCT FROM v_source
        AND (obsolete.payload->>'historyStage'='history' OR obsolete.payload ? 'historyAfter');
  END IF;
END;
$$;


-- Canonical SQL source for private.work_claim.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_claim(p_limit integer DEFAULT 64)
RETURNS SETOF private.work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_budget integer; v_count integer:=0; v_expired integer:=0; v_expired_after bigint:=0; v_expired_at timestamptz; v_group record; v_exp record; v_locked private.work_items%ROWTYPE; v_skipped bigint[]:=ARRAY[]::bigint[];
  v_reclaimed bigint[]; v_reclaimed_id bigint; v_superseded boolean;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  -- Retire late wakeups for a superseded publication generation or digest before selecting candidates. Only
  -- pending and failed rows are retired; running rows keep their shared leases until they finish or expire.
  IF EXISTS(SELECT 1 FROM private.work_items item
    WHERE item.status IN ('pending','failed') AND (
      (item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL AND NOT COALESCE(
        (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))
        OR (COALESCE(item.payload->>'generation','')='' AND item.league_id IS NULL
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)),false))
      OR (item.kind='pick-source-completion' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL AND NOT COALESCE(
        (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)),false)))) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
    UPDATE private.work_items item SET status='dead',completed_at=COALESCE(completed_at,now()),
      lease_token=NULL,lease_until=NULL,invocation_key=NULL,last_error='Superseded source publication generation'
    WHERE item.status IN ('pending','failed') AND (
      (item.kind='pick-predictions' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL AND NOT COALESCE(
        (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))
        OR (COALESCE(item.payload->>'generation','')='' AND item.league_id IS NULL
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)),false))
      OR (item.kind='pick-source-completion' AND NULLIF(item.payload->>'sourceVersion','') IS NOT NULL AND NOT COALESCE(
        (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)),false)));
  END IF;
  -- Reclaim expired leases by whole token group, publication state first when any source work is attached, so
  -- every expired owner and child is accounted exactly once in either expiry order.
  LOOP
    v_expired:=v_expired+1; EXIT WHEN v_expired>500;
    SELECT * INTO v_item FROM private.work_items WHERE status='running' AND lease_until<=now()
      AND (v_expired_at IS NULL OR (lease_until,id)>(v_expired_at,v_expired_after))
      ORDER BY lease_until,id LIMIT 1;
    EXIT WHEN NOT FOUND;
    v_expired_after:=v_item.id; v_expired_at:=v_item.lease_until;
    -- Always take the publication lock before expiry finish can lock any pick run/day/admission row, matching the
    -- claim path's order even when this token group currently holds only daily work.
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
    -- Lock only rows that are actually expired under this token, skipping any another transaction holds. Live
    -- siblings whose deadline is close are never reclaimed.
    v_reclaimed:=ARRAY[]::bigint[];
    FOR v_group IN SELECT member.id FROM private.work_items member
      WHERE member.lease_token=v_item.lease_token AND member.status='running' AND member.lease_until<=now()
      ORDER BY (member.invocation_key IS NOT NULL) DESC,member.id
      FOR UPDATE SKIP LOCKED
    LOOP
      v_reclaimed:=array_append(v_reclaimed,v_group.id);
    END LOOP;
    -- Account exactly the locked lost attempts once under the original token before any finish; superseded source
    -- children stay retired without an outcome, matching owner cleanup.
    FOREACH v_reclaimed_id IN ARRAY v_reclaimed LOOP
      SELECT EXISTS(
        SELECT 1 FROM private.work_items member
         WHERE member.id=v_reclaimed_id AND member.kind='pick-predictions'
           AND NULLIF(member.payload->>'sourceVersion','') IS NOT NULL
           AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
                  AND state.content_sha256=member.payload->>'sourceVersion')
             OR (NOT (COALESCE(member.payload->>'generation','')='' AND member.league_id IS NULL)
               AND COALESCE(member.payload->>'generation','')<>private.pick_source_generation()))) INTO v_superseded;
      IF NOT COALESCE(v_superseded,false) THEN
        PERFORM private.record_pick_work_outcome(v_reclaimed_id,0,0,0,NULL,NULL,NULL,'Worker lease expired',0,false,NULL,v_item.lease_token);
      END IF;
    END LOOP;
    UPDATE private.work_items SET lease_until=now()+interval '1 second'
      WHERE id=ANY(v_reclaimed);
    -- Finish keyed owners first so their attached children close through ordinary owner cleanup with backoff and
    -- terminal failure intact; already finished children in the reclaimed set simply return false.
    FOR v_exp IN SELECT member.id FROM private.work_items member
      WHERE member.id=ANY(v_reclaimed)
      ORDER BY (member.invocation_key IS NOT NULL) DESC,member.id
    LOOP
      PERFORM private.work_finish(v_exp.id,v_item.lease_token,'Worker lease expired');
    END LOOP;
  END LOOP;
  v_budget:=greatest(0,least(p_limit,4-(SELECT count(DISTINCT lease_token)::integer FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())));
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
          ELSE item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan',
            'pick-slot-projections','pick-predictions','pick-source-completion') END AS background
      ) priority
    WHERE item.status IN ('pending','failed') AND item.due_at<=now()
      AND NOT (item.id=ANY(v_skipped))
      AND (item.kind<>'pick-predictions' OR (COALESCE(item.payload->>'generation','')=private.pick_source_generation()
        AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        OR (COALESCE(item.payload->>'generation','')='' AND item.league_id IS NULL
          AND item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))))
      AND (item.kind NOT IN('pick-slot-projections','pick-predictions','pick-source-completion') OR NOT EXISTS(
        SELECT 1 FROM private.work_items running_pick WHERE running_pick.kind IN('pick-slot-projections','pick-predictions','pick-source-completion')
          AND running_pick.status='running' AND running_pick.lease_until>clock_timestamp()))
      AND (item.kind NOT IN('forecast-inputs','notification-scan') OR
        (SELECT count(DISTINCT lease_token) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<3)
      AND (item.kind<>'trade-revaluation' OR
        (NOT EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation'
          AND running.status='running' AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM item.league_id)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_leagues pace WHERE pace.league_id=item.league_id AND pace.next_allowed_at>now())))
    ORDER BY CASE WHEN item.kind='live-poll' THEN 0 ELSE 1 END,priority.background,CASE WHEN priority.background THEN kind.last_claimed_at END NULLS FIRST,item.due_at,item.id
    LIMIT 1;
    EXIT WHEN NOT FOUND;
    -- Acquire publication state before locking any source work item, then revalidate the candidate under lock.
    IF v_item.kind IN ('pick-predictions','pick-source-completion')
      OR (v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true') THEN
      PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
      IF v_item.kind='pick-predictions' AND NOT (COALESCE(v_item.payload->>'generation','')=private.pick_source_generation()
        AND v_item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id)
        OR (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL
          AND v_item.payload->>'sourceVersion'=(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id))) THEN
        UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
          last_error='Superseded source publication generation' WHERE id=v_item.id AND status IN ('pending','failed');
        CONTINUE;
      END IF;
    END IF;
    SELECT locked.* INTO v_locked FROM private.work_items locked WHERE locked.id=v_item.id
      AND locked.status IN ('pending','failed') AND locked.due_at<=now() FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      v_skipped:=array_append(v_skipped,v_item.id);
      IF cardinality(v_skipped)>=8 THEN RETURN; END IF;
      CONTINUE;
    END IF;
    v_item:=v_locked;
    IF v_item.kind IN ('pick-slot-projections','pick-predictions','pick-source-completion')
      AND EXISTS(SELECT 1 FROM private.work_items running_pick
        WHERE running_pick.kind IN ('pick-slot-projections','pick-predictions','pick-source-completion')
          AND running_pick.status='running' AND running_pick.lease_until>clock_timestamp()) THEN
      CONTINUE;
    END IF;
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
      invocation_key=NULL,pick_metrics_attempt=NULL,pick_unsupported=false,pick_continued=false,pick_saved=false
      WHERE item.id=v_item.id RETURNING item.* INTO v_item;
    IF FOUND THEN
      IF v_item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan','matchup-forecasts',
        'pick-slot-projections','pick-predictions','pick-source-completion') THEN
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
  v_progress private.pick_refresh_league_progress%ROWTYPE;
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
  IF v_item.kind='trade-revaluation-scan' THEN
    v_payload:=v_payload||jsonb_build_object('workId',p_id,'workLease',v_item.lease_token::text);
  END IF;
  IF v_item.kind IN ('pick-slot-projections','pick-predictions') AND v_item.league_id IS NOT NULL THEN
    -- Resume owners from the durable per-league progress record rather than a stale queued payload cursor.
    SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
      WHERE progress.league_id=v_item.league_id
        AND progress.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
        AND progress.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
        AND progress.generation=CASE WHEN v_item.kind='pick-slot-projections' THEN '' ELSE COALESCE(v_item.payload->>'generation','') END;
    IF FOUND THEN
      v_payload:=v_payload-'historyAfter';
      IF v_progress.stage='history' AND v_progress.source_version IS NOT NULL THEN
        v_payload:=v_payload||jsonb_build_object('historyStage','history','sourceVersion',v_progress.source_version);
        IF v_progress.stage_cursor IS NOT NULL AND v_progress.stage_cursor<>'00000000-0000-0000-0000-000000000000'::uuid THEN
          v_payload:=v_payload||jsonb_build_object('historyAfter',v_progress.stage_cursor);
        END IF;
      ELSE
        IF v_progress.source_version IS NOT NULL THEN
          v_payload:=(v_payload-'sourceVersion')||jsonb_build_object('historyStage','current','sourceVersion',v_progress.source_version);
        ELSE
          v_payload:=v_payload||jsonb_build_object('historyStage','current');
        END IF;
      END IF;
      UPDATE private.work_items SET payload=v_payload WHERE id=p_id;
    END IF;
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
    WHEN 'pick-source-completion' THEN PERFORM private.continue_pick_source_completion((v_payload->>'sourceVersion')::text,p_id);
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
DECLARE v_item private.work_items%ROWTYPE; v_progress private.pick_refresh_league_progress%ROWTYPE; v_scope bigint; v_attempt integer; v_source text; v_selection jsonb; v_revision bigint; v_priced boolean:=false; v_band_basis text; v_saved boolean:=false; v_revision_ok boolean:=false; v_clean boolean:=true; v_cleanup boolean:=false; v_state jsonb; v_decision text;
  v_target record; v_try integer; v_orphan record; v_headers text; v_superseded boolean; v_queued bigint; v_scan_exhausted boolean:=false;
BEGIN
  -- Source barrier mutations take the publication state before any work item, matching admission/save order.
  IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_id
    AND (item.kind IN ('pick-predictions','pick-source-completion')
      OR (item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true')))
    OR EXISTS(SELECT 1 FROM private.work_items child JOIN private.work_items owner ON owner.id=p_id
      WHERE child.lease_token=owner.lease_token AND child.id<>owner.id AND child.status='running'
        AND child.invocation_key IS NULL AND owner.invocation_key IS NOT NULL
        AND (child.kind IN ('pick-predictions','pick-source-completion')
          OR (child.kind='trade-revaluation-scan' AND child.payload->>'sourcePublication'='true'))) THEN
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR UPDATE;
  END IF;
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
  IF v_item.kind='trade-revaluation-scan' AND p_error LIKE 'trade-revaluation-scan-exhausted:%' THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),last_error=left(p_error,4000)
      WHERE id=v_item.id;
    v_item.status:='dead'; v_item.last_error:=left(p_error,4000); v_scan_exhausted:=true;
  END IF;
  IF v_item.kind='trade-revaluation-scan' AND COALESCE((v_item.payload->>'scanExhausted')::boolean,false)
    AND v_item.payload->>'scanExhaustedSeason'=v_item.payload->>'seasonId'
    AND COALESCE((v_item.payload->>'scanExhaustedAttempt')::integer,-1)=v_item.attempts
    AND v_item.payload->>'scanExhaustedLease'=p_token::text
    AND v_item.status IN ('succeeded','failed','dead') THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error=COALESCE(NULLIF(v_item.payload->>'last_error',''),'Trade revaluation scan retry capacity is exhausted')
      WHERE id=v_item.id;
    v_item.status:='dead'; v_item.last_error:=COALESCE(NULLIF(v_item.payload->>'last_error',''),'Trade revaluation scan retry capacity is exhausted');
    v_scan_exhausted:=true;
  END IF;
  IF v_scan_exhausted THEN
    INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
      VALUES('trade-revaluation-scan','failed',now(),now(),0,COALESCE(v_item.last_error,'Trade revaluation scan retry capacity is exhausted'));
    IF v_item.payload->>'sourcePublication'='true' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
      UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),
        alert_notified_at=CASE WHEN run.alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
    END IF;
  END IF;
  -- A keyed owner finishing ends its invocation: attached unkeyed children sharing its token cannot later run
  -- headerless against a lease whose owner is gone. Finish each through the ordinary failure path so it keeps
  -- the three-attempt limit and backoff, records its outcome and, when exhausted, reconciles source coverage.
  IF v_item.invocation_key IS NOT NULL AND p_token IS NOT NULL THEN
    v_headers:=current_setting('request.headers',true);
    -- The attached child no longer has a running keyed owner; authenticate its lost attempt as the lease itself,
    -- then restore request headers for the rest of the finish.
    PERFORM set_config('request.headers','',true);
    FOR v_orphan IN SELECT child.id,child.kind,child.league_id,child.payload FROM private.work_items child
      WHERE child.id<>p_id AND child.lease_token=p_token AND child.invocation_key IS NULL AND child.status='running'
      ORDER BY child.id
    LOOP
      SELECT COALESCE(v_orphan.kind='pick-predictions' AND NULLIF(v_orphan.payload->>'sourceVersion','') IS NOT NULL
        AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_orphan.payload->>'sourceVersion')
          OR (NOT (COALESCE(v_orphan.payload->>'generation','')='' AND v_orphan.league_id IS NULL)
            AND COALESCE(v_orphan.payload->>'generation','')<>private.pick_source_generation())),false) INTO v_superseded;
      UPDATE private.work_items SET payload=payload-'ownerInvocation' WHERE id=v_orphan.id;
      IF NOT v_superseded THEN
        PERFORM private.record_pick_work_outcome(v_orphan.id,0,0,0,NULL,NULL,NULL,
          'Owner finished before attached child',0,false);
      END IF;
      PERFORM private.work_finish(v_orphan.id,p_token,'Owner finished before attached child');
    END LOOP;
    PERFORM set_config('request.headers',COALESCE(v_headers,''),true);
  END IF;
  -- Supersession is classified once under the publication lock, whether the worker succeeded late or failed.
  IF v_item.kind='trade-revaluation-scan' AND v_item.payload->>'sourcePublication'='true'
    AND ((NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
          AND state.content_sha256=v_item.payload->>'sourceVersion'
          AND COALESCE(v_item.payload->>'generation','')=private.pick_source_generation()))
      OR (NULLIF(v_item.payload->>'legacySourceVersion','') IS NOT NULL
        AND (COALESCE(v_item.payload->>'generation','') IS DISTINCT FROM private.pick_source_generation()
          OR NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
            AND state.content_sha256=v_item.payload->>'legacySourceVersion')))
      OR (NULLIF(v_item.payload->>'sourceVersion','') IS NULL
        AND NULLIF(v_item.payload->>'legacySourceVersion','') IS NULL)) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication scan' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication scan';
  END IF;
  IF v_item.kind='pick-predictions' AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL
    AND (NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state WHERE state.id
        AND state.content_sha256=v_item.payload->>'sourceVersion')
      OR (NOT (COALESCE(v_item.payload->>'generation','')='' AND v_item.league_id IS NULL)
        AND COALESCE(v_item.payload->>'generation','')<>private.pick_source_generation())) THEN
    UPDATE private.work_items SET status='dead',completed_at=COALESCE(completed_at,now()),
      last_error='Superseded source publication generation' WHERE id=v_item.id;
    v_item.status:='dead';
    v_item.last_error:='Superseded source publication generation';
  END IF;
  IF v_item.kind IN ('pick-slot-projections','pick-predictions') AND v_item.status IN ('succeeded','dead')
    AND v_item.payload ? 'deferredContinuation'
    AND v_item.payload->>'deferredLease'=p_token::text THEN
    IF v_item.kind='pick-predictions' AND v_item.status='dead'
      AND v_item.last_error LIKE 'Superseded source publication%' THEN
      NULL;
    ELSE
      PERFORM 1 FROM private.pick_refresh_runs run
        WHERE run.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND run.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND (v_item.kind='pick-slot-projections' OR run.generation=COALESCE(v_item.payload->>'generation',''))
        FOR UPDATE;
      -- Revalidate the committed stage, cursor and publication before transferring the deferred successor.
      SELECT * INTO v_progress FROM private.pick_refresh_league_progress progress
        WHERE progress.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
          AND progress.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
          AND progress.generation=COALESCE(v_item.payload->>'generation','')
          AND progress.league_id=v_item.league_id FOR SHARE;
      IF NOT FOUND OR (
          (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')='history'
            AND (COALESCE(v_progress.stage,'current')<>'history'
              OR COALESCE(v_progress.stage_cursor,'00000000-0000-0000-0000-000000000000'::uuid)::text
                <> COALESCE(NULLIF(v_item.payload->'deferredContinuation'->>'historyAfter',''),
                  '00000000-0000-0000-0000-000000000000')))
          OR (COALESCE(v_item.payload->'deferredContinuation'->>'historyStage','current')<>'history'
            AND COALESCE(v_progress.stage,'current')='history')
          OR (v_progress.source_version IS NOT NULL
            AND v_progress.source_version IS DISTINCT FROM COALESCE(v_item.payload->'deferredContinuation'->>'sourceVersion',v_progress.source_version))
          OR COALESCE((v_item.payload->>'deferredRevision')::bigint,-1)<>COALESCE((SELECT rev.revision
            FROM private.pick_refresh_league_revisions rev WHERE rev.league_id=v_progress.league_id),0)
          OR v_item.payload->>'deferredDigest' IS DISTINCT FROM private.pick_band_digest(v_progress.league_id)
          OR v_item.payload->>'deferredSource' IS DISTINCT FROM (SELECT state.content_sha256
            FROM private.trade_value_sync_state state WHERE state.id)
          OR (v_item.payload->'deferredCharge'->>'type'='ordinary'
            AND COALESCE((v_item.payload->'deferredCharge'->>'count')::integer,0)>1
            AND (v_progress.defer_basis IS NULL
              OR v_progress.defer_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'basis'))
          OR (v_item.payload->'deferredCharge'->>'type'='recovered'
            AND v_progress.recovery_basis IS DISTINCT FROM v_item.payload->'deferredCharge'->>'previous')
          OR (v_item.payload->'deferredCharge'->>'type'='defer'
            AND (v_progress.recovery_basis IS NULL
              OR split_part(v_progress.recovery_basis,'|',1)||'|'||split_part(v_progress.recovery_basis,'|',2)||'|'||
                split_part(v_progress.recovery_basis,'|',3)
                IS DISTINCT FROM
                split_part(v_item.payload->'deferredCharge'->>'stored','|',1)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',2)||'|'||
                split_part(v_item.payload->'deferredCharge'->>'stored','|',3)
              OR COALESCE(NULLIF(split_part(v_progress.recovery_basis,'|',4),'')::integer,0)+1
                <> COALESCE(NULLIF(split_part(v_item.payload->'deferredCharge'->>'stored','|',4),'')::integer,0)))
        ) THEN
        NULL;
      ELSE
        v_queued:=private.pick_work_enqueue(v_item.kind,v_item.payload->>'deferredKey',
          COALESCE((v_item.payload->>'deferredDue')::timestamptz,now()),
          v_item.payload->'deferredContinuation',v_item.league_id,v_item.id);
      END IF;
      IF v_queued IS NOT NULL AND v_queued<>v_item.id AND v_item.payload ? 'deferredCharge' THEN
        IF v_item.payload->'deferredCharge'->>'type'='recovered' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_attempts=(v_item.payload->'deferredCharge'->>'attempt')::int,
            recovery_revision=(v_item.payload->'deferredCharge'->>'revision')::bigint,
            recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='defer' THEN
          UPDATE private.pick_refresh_league_progress SET recovery_basis=v_item.payload->'deferredCharge'->>'stored',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        ELSIF v_item.payload->'deferredCharge'->>'type'='ordinary' THEN
          UPDATE private.pick_refresh_league_progress SET defer_stage=v_item.payload->'deferredCharge'->>'stage',
            defer_cursor=(v_item.payload->'deferredCharge'->>'cursor')::uuid,
            defer_count=(v_item.payload->'deferredCharge'->>'count')::int,
            defer_until=(v_item.payload->'deferredCharge'->>'until')::timestamptz,defer_exhausted=false,
            defer_basis=v_item.payload->'deferredCharge'->>'basis',updated_at=now()
            WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
              AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
              AND generation=COALESCE(v_item.payload->>'generation','') AND league_id=v_item.league_id;
        END IF;
      END IF;
      IF v_queued IS NULL THEN
        UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
          WHERE path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
            AND revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
            AND (v_item.kind='pick-slot-projections' OR generation=COALESCE(v_item.payload->>'generation',''));
      END IF;
    END IF;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NOT NULL THEN
    -- One shared completion rule: requeue this league through the effective basis when evidence is missing or stale,
    -- then close the day only after finished admission and a bounded reconciliation page proves every league complete.
    PERFORM private.pick_schedule_recheck('daily',v_item.payload->>'day','',v_item.league_id);
    IF EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily'
        AND run.revision=v_item.payload->>'day' AND run.scan_complete)
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=v_item.payload->>'day') THEN
      IF private.pick_reconcile_page('daily',v_item.payload->>'day','',32) THEN
        UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
          WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
            AND run.scan_complete AND run.completed_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
              AND pending.status IN ('pending','running','failed') AND pending.payload->>'day'=run.revision);
      END IF;
    END IF;
  END IF;
  IF v_item.kind='pick-predictions' THEN
    v_source:=v_item.payload->>'sourceVersion';
    IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL AND v_source IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=v_source
        AND run.generation=COALESCE(v_item.payload->>'generation','')) THEN
      INSERT INTO private.pick_refresh_league_revisions(league_id,revision) VALUES(v_item.league_id,0)
        ON CONFLICT(league_id) DO NOTHING;
      SELECT revision INTO v_revision FROM private.pick_refresh_league_revisions
        WHERE league_id=v_item.league_id FOR UPDATE;
      v_state:=private.pick_league_state('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id);
      v_decision:=CASE WHEN v_state->>'state'='done' THEN
          CASE WHEN (v_state->>'total')::int=0 THEN 'ineligible' ELSE 'priced' END
        ELSE 'unresolved' END;
      INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,eligibility,
        eligibility_revision,unsupported,verified_at)
      VALUES('source',v_source,COALESCE(v_item.payload->>'generation',''),v_item.league_id,true,v_decision,
        v_revision::text,v_revision,(v_state->>'state')='unsupported',now())
      ON CONFLICT(path,revision,generation,league_id) DO UPDATE SET scanned=true,decision=EXCLUDED.decision,
        eligibility=EXCLUDED.eligibility,eligibility_revision=EXCLUDED.eligibility_revision,
        unsupported=EXCLUDED.unsupported,verified_at=now(),updated_at=now(),
        recovery_attempts=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_attempts ELSE 0 END,
        recovery_basis=CASE WHEN EXCLUDED.decision='unresolved' THEN pick_refresh_league_progress.recovery_basis
          WHEN pick_refresh_league_progress.recovery_basis IS NOT NULL
          THEN split_part(pick_refresh_league_progress.recovery_basis,'|',1)||'|'||
            split_part(pick_refresh_league_progress.recovery_basis,'|',2)||'|0'
          ELSE NULL END;
    END IF;
    IF v_item.league_id IS NULL AND v_item.status='dead' THEN
      UPDATE private.pick_refresh_runs run SET
        coordinator_failures=run.coordinator_failures+1,
        coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
        alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN 'coordinator-exhausted' ELSE run.alert_state END,
        alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN now() ELSE run.alerted_at END,
        alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
          THEN NULL ELSE run.alert_notified_at END,
        updated_at=now()
        WHERE run.path='source' AND run.revision=COALESCE(v_source,'') AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND run.scan_complete=false AND run.rearmed_at IS NULL AND run.coordinator_failures<3;
    END IF;
    IF v_source IS NOT NULL AND v_item.status IN ('succeeded','dead') THEN
      PERFORM private.release_pick_prediction_refresh(v_source,false,v_item.id);
    END IF;
  END IF;
  IF NOT v_scan_exhausted AND v_item.status IN ('succeeded','dead') AND v_item.kind='trade-revaluation-scan'
    AND v_item.payload->>'sourcePublication'='true'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    IF v_item.status='succeeded' AND NULLIF(v_item.payload->>'nextSeason','') IS NOT NULL
      AND EXISTS(SELECT 1 FROM private.trade_revaluation_scans scans
        JOIN private.trade_revaluation_scan_consumptions consumed ON consumed.league_season_id=scans.league_season_id
          AND consumed.source_version=scans.source_version AND consumed.model_version IS NOT DISTINCT FROM scans.model_version
          AND consumed.generation=COALESCE(v_item.payload->>'generation','')
          AND consumed.pass=COALESCE(v_item.payload->>'scanPass','')
          AND consumed.model_version=COALESCE(NULLIF(v_item.payload->>'scanModel',''),consumed.model_version)
        WHERE scans.league_season_id=(v_item.payload->>'nextSeason')::uuid
          AND scans.next_change_at>now()
          AND scans.source_version=private.trade_revaluation_source_version((v_item.payload->>'nextSeason')::uuid))
      AND NOT EXISTS(SELECT 1 FROM private.work_items other WHERE other.kind='trade-revaluation-scan'
        AND other.id<>v_item.id AND other.payload->>'sourcePublication'='true'
        AND other.payload->>'sourceVersion'=v_item.payload->>'sourceVersion'
        AND COALESCE(other.payload->>'generation','')=COALESCE(v_item.payload->>'generation','')
        AND other.payload->>'seasonId'=v_item.payload->>'seasonId'
        AND other.status IN ('pending','running','failed')) THEN
      UPDATE private.pick_refresh_runs run SET
        downstream_cursor=(v_item.payload->>'nextSeason')::uuid,
        alert_state=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_state END,
        alerted_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alerted_at END,
        alert_notified_at=CASE WHEN alert_state='source-completion-exhausted' THEN NULL ELSE alert_notified_at END,
        updated_at=now(),last_progress_at=now()
        WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
          AND run.generation=COALESCE(v_item.payload->>'generation','')
          AND (run.downstream_cursor IS NULL OR (v_item.payload->>'nextSeason')::uuid>=run.downstream_cursor);
    END IF;
    IF v_item.status='dead' THEN
      DELETE FROM private.trade_revaluation_scan_progress progress
        WHERE progress.league_season_id=COALESCE(NULLIF(v_item.payload->>'nextSeason','')::uuid,
            NULLIF(v_item.payload->>'seasonId','')::uuid)
          AND progress.generation=COALESCE(v_item.payload->>'generation','')
          AND progress.pass=COALESCE(v_item.payload->>'scanPass','');
    END IF;
    PERFORM private.continue_pick_source_completion(v_item.payload->>'sourceVersion',v_item.id);
  END IF;
  IF v_item.kind='pick-source-completion' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    UPDATE private.pick_refresh_runs run SET alert_state='source-completion-exhausted',alerted_at=now(),alert_notified_at=CASE WHEN alert_state IS DISTINCT FROM 'source-completion-exhausted' THEN NULL ELSE alert_notified_at END,updated_at=now()
      WHERE run.path='source' AND run.revision=v_item.payload->>'sourceVersion'
        AND run.generation=COALESCE(v_item.payload->>'generation','')
        AND run.alert_state IS DISTINCT FROM 'source-completion-exhausted';
  END IF;
  IF v_item.status='dead' AND v_item.kind='pick-slot-projections' AND v_item.league_id IS NULL THEN
    UPDATE private.pick_refresh_runs run SET
      coordinator_failures=run.coordinator_failures+1,
      coordinator_retry_pending=CASE WHEN run.coordinator_failures<2 THEN true ELSE false END,
      alert_state=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN 'coordinator-exhausted' ELSE run.alert_state END,
      alerted_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN now() ELSE run.alerted_at END,
      alert_notified_at=CASE WHEN run.coordinator_failures>=2 AND run.alert_state IS DISTINCT FROM 'coordinator-exhausted'
        THEN NULL ELSE run.alert_notified_at END,
      updated_at=now()
      WHERE run.path='daily' AND run.revision=v_item.payload->>'day'
        AND run.completed_at IS NULL AND run.coordinator_failures<3;
  END IF;
  IF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-slot-projections' THEN
    PERFORM private.flush_pick_refresh_recheck('daily',v_item.payload->>'day','');
  ELSIF v_item.status IN ('succeeded','dead') AND v_item.kind='pick-predictions'
    AND NULLIF(v_item.payload->>'sourceVersion','') IS NOT NULL THEN
    PERFORM private.flush_pick_refresh_recheck('source',v_item.payload->>'sourceVersion',
      COALESCE(v_item.payload->>'generation',''));
  END IF;
  -- A refused coordinator wakeup leaves coordinator_retry_pending set; drain any open run whose space returned.
  IF v_item.status IN ('succeeded','dead') AND v_item.kind IN ('pick-slot-projections','pick-predictions') THEN
    -- Drain pending retry turns in a bounded nonblocking group without waiting on runs held elsewhere.
    PERFORM private.drain_pick_refresh_recheck(4);
  END IF;
  IF v_item.kind='trade-estimate' AND v_item.status='dead'
    AND NULLIF(v_item.payload->>'reanalysisVersion','') IS NOT NULL THEN
    -- Terminal expiry or attempt exhaustion must not strand later missing trades when the worker never reached its
    -- enqueue step; queue the bounded successor and surface total exhaustion durably.
    v_queued:=public.queue_trade_estimate_reanalysis(
      COALESCE(NULLIF(v_item.payload->>'runVersion',''),'onenumber-trade-curve-v6'),v_item.id);
    IF v_queued<0 THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('trade-estimate-reanalysis','failed',now(),now(),0,
          'trade-reanalysis-exhausted: all missing targets retain terminal recovery identities');
    END IF;
  END IF;
  IF v_item.status IN ('succeeded','dead') THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.'||v_item.status,
      v_item.kind||CASE WHEN v_item.status='succeeded' THEN ' completed'
        WHEN v_item.last_error LIKE 'Superseded source publication%' THEN ' superseded'
        ELSE ' failed after '||v_item.attempts||' attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,
        'error',COALESCE(p_error,v_item.last_error)));
  END IF;
  RETURN true;
END;
$$;


-- Bounded operational totals and explicit coverage state; individual simulation draws are never stored.
CREATE OR REPLACE FUNCTION public.pick_refresh_dashboard()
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
  FROM private.pick_refresh_runs run ORDER BY run.completed_at IS NOT NULL,run.created_at DESC LIMIT 100;
$$;


-- Persist one failed monitoring record per newly stale, missed, absent or unsupported coverage state. The minute
-- dispatcher calls this independently of pick coordinators, so paused or shed schedules still raise their alert.
CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0; due_day date; due_at timestamptz; v_zone text; v_offset interval;
BEGIN
  -- Never wait behind dispatch holding run rows: a concurrent poll skips and retries on the next minute tick.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.record_pick_coverage_alerts',0)) THEN RETURN 0; END IF;
  FOR line IN SELECT path,revision,generation,alert FROM public.pick_refresh_dashboard() WHERE alert IS NOT NULL LOOP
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
        OR EXISTS(SELECT 1 FROM public.pick_refresh_dashboard() current_line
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


CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE progress_count bigint:=0; run_count bigint; v_run record; v_deleted bigint; scan_progress_count bigint:=0; scan_pages_count bigint:=0;
BEGIN
  -- Superseded generation progress is drained first in bounded batches, locking its parent run row before rows;
  -- remaining progress of runs completed more than 90 days ago is drained next under the same locked parent.
  -- A parent is deleted only after no progress of any generation remains, so cascades never exceed the count.
  FOR v_run IN SELECT run.path,run.revision FROM private.pick_refresh_runs run
    WHERE EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
      WHERE progress.path=run.path AND progress.revision=run.revision AND progress.generation<>run.generation)
    ORDER BY run.completed_at NULLS FIRST,run.path,run.revision
    LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  LOOP
    EXIT WHEN progress_count>=20000;
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path=v_run.path AND candidate.revision=v_run.revision
          AND candidate.generation<>(SELECT run.generation FROM private.pick_refresh_runs run
            WHERE run.path=v_run.path AND run.revision=v_run.revision)
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 20000-progress_count);
    GET DIAGNOSTICS v_deleted=ROW_COUNT;
    progress_count:=progress_count+v_deleted;
  END LOOP;
  FOR v_run IN SELECT run.path,run.revision FROM private.pick_refresh_runs run
    WHERE run.completed_at IS NOT NULL AND run.completed_at<p_now-interval '90 days'
      AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
        AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
          OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
            AND item.payload->>'sourceVersion'=run.revision)))
    ORDER BY run.completed_at,run.path,run.revision
    LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  LOOP
    EXIT WHEN progress_count>=20000;
    DELETE FROM private.pick_refresh_league_progress progress
      WHERE progress.ctid IN (SELECT candidate.ctid FROM private.pick_refresh_league_progress candidate
        WHERE candidate.path=v_run.path AND candidate.revision=v_run.revision
        ORDER BY candidate.updated_at,candidate.league_id LIMIT 20000-progress_count);
    GET DIAGNOSTICS v_deleted=ROW_COUNT;
    progress_count:=progress_count+v_deleted;
  END LOOP;
  WITH old_runs AS MATERIALIZED (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE run.completed_at IS NOT NULL AND run.completed_at<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion','trade-revaluation-scan')
              AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY run.completed_at,run.path,run.revision
      LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  ), victims AS (
    SELECT run.ctid AS row_id FROM old_runs old
      JOIN private.pick_refresh_runs run ON run.path=old.path AND run.revision=old.revision
      WHERE NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress progress
          WHERE progress.path=run.path AND progress.revision=run.revision)
      LIMIT 1000
  )
  DELETE FROM private.pick_refresh_runs run WHERE run.ctid IN (SELECT row_id FROM victims);
  GET DIAGNOSTICS run_count=ROW_COUNT;
  -- Idle cleanup removes only abandoned scan prefixes; season-lifetime consumption rows are excluded here and
  -- leave through the league_seasons cascade.
  DELETE FROM private.trade_revaluation_scan_progress progress
    WHERE progress.ctid IN (SELECT candidate.ctid FROM private.trade_revaluation_scan_progress candidate
      WHERE candidate.updated_at<p_now-interval '1 day'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
          AND item.status IN ('pending','running','failed')
          AND item.payload->>'seasonId'=candidate.league_season_id::text)
      ORDER BY candidate.updated_at LIMIT 1000);
  GET DIAGNOSTICS scan_progress_count=ROW_COUNT;
  DELETE FROM private.trade_revaluation_scan_pages pages
    WHERE pages.ctid IN (SELECT candidate.ctid FROM private.trade_revaluation_scan_pages candidate
      WHERE candidate.created_at<p_now-interval '1 day'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='trade-revaluation-scan'
          AND item.status IN ('pending','running','failed')
          AND item.payload->>'seasonId'=candidate.league_season_id::text)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_scan_progress progress
          WHERE progress.league_season_id=candidate.league_season_id AND progress.updated_at>=p_now-interval '1 day')
      ORDER BY candidate.created_at LIMIT 1000);
  GET DIAGNOSTICS scan_pages_count=ROW_COUNT;
  -- Scoped scan revisions for removed or deleted leagues do not accumulate forever.
  DELETE FROM private.trade_input_revisions revisions
    WHERE revisions.scope LIKE 'scan:%'
      AND NOT EXISTS(SELECT 1 FROM public.leagues league
        WHERE 'scan:'||league.id::text=revisions.scope AND league.deleted_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM public.league_seasons season JOIN public.leagues league ON league.id=season.league_id
        WHERE 'scan:'||season.id::text=revisions.scope AND league.deleted_at IS NULL);
  -- Consumption rows are season-lifetime evidence and leave only through the league_seasons cascade.
  RETURN jsonb_build_object('private.pick_refresh_runs',run_count,
    'private.pick_refresh_league_progress',progress_count,
    'private.trade_revaluation_scan_progress',scan_progress_count,
    'private.trade_revaluation_scan_pages',scan_pages_count);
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
  -- One daily retention pass must not starve coordinators, history or ordinary terminal work when more than a
  -- full batch is eligible; queue one bounded follow-up run instead of raising the shared 5,000-row allowance.
  IF v_count>=5000
    AND EXISTS(SELECT 1 FROM private.work_items r WHERE (r.status='succeeded' AND r.completed_at<p_now-interval '7 days')
      OR (r.status='dead' AND r.completed_at<p_now-interval '90 days'))
    AND NOT EXISTS(SELECT 1 FROM private.work_items r WHERE r.kind='retention-prune'
      AND r.status IN ('pending','failed') AND r.payload->>'followup'='true') THEN
    PERFORM private.work_enqueue('retention-prune','retention-followup:'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),
      clock_timestamp()+interval '10 minutes',jsonb_build_object('followup',true,'queuedAt',clock_timestamp()));
  END IF;
  RETURN jsonb_build_object('private.work_items',v_count);
END;
$$;


-- Canonical SQL source for public.dispatch_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.dispatch_work()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_count integer:=0;
  v_started timestamptz:=clock_timestamp(); v_level text; v_kinds text[]; v_waiver record; v_floor record; v_day date;
BEGIN
  IF (SELECT paused FROM private.worker_controls WHERE id) THEN
    BEGIN PERFORM public.record_pick_coverage_alerts(clock_timestamp());
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Pick coverage alerts will retry: %',SQLERRM; END;
    RETURN 0;
  END IF;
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
      IF NOT FOUND THEN
        PERFORM private.drain_pick_refresh_recheck(8);
        BEGIN PERFORM public.record_pick_coverage_alerts(clock_timestamp());
        EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Pick coverage alerts will retry: %',SQLERRM; END;
        RETURN v_count;
      END IF;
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
      OR status='running' AND lease_until<=now()) THEN
    -- Evaluate alerts only after admission and before returning, so a freshly queued root has its startup window.
    PERFORM private.drain_pick_refresh_recheck(8);
    BEGIN PERFORM public.record_pick_coverage_alerts(clock_timestamp());
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Pick coverage alerts will retry: %',SQLERRM; END;
    RETURN v_count;
  END IF;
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
          AND (SELECT count(DISTINCT lease_token) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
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
  -- Drain a bounded group of durable corrections and evaluate alerts after every claim has taken publication state.
  PERFORM private.drain_pick_refresh_recheck(8);
  BEGIN PERFORM public.record_pick_coverage_alerts(clock_timestamp());
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Pick coverage alerts will retry: %',SQLERRM; END;
  RETURN v_count;
END;
$$;


-- Canonical SQL source for public.publish_trade_values.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.publish_trade_values(p_rows jsonb,p_picks jsonb,p_source_body text,p_fetched_at timestamptz,p_mode text,p_request_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state private.trade_value_sync_state%ROWTYPE; v_matched integer; v_duplicates integer;
  v_source text; v_generation text; v_work bigint;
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
  v_source:=encode(extensions.digest(p_source_body,'sha256'),'hex');
  v_generation:=to_char(p_fetched_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS');
  UPDATE private.trade_value_sync_state SET fetched_at=p_fetched_at,source_body=p_source_body,mode=p_mode,
    matched=v_matched,content_sha256=v_source WHERE id;
  PERFORM private.start_pick_source_run(v_source);
  INSERT INTO public.league_change_hints AS stored(league_id,topic,revision,scopes,details)
    SELECT id,'resources',1,NULL,NULL FROM public.leagues WHERE deleted_at IS NULL
    ON CONFLICT(league_id,topic) DO UPDATE SET revision=stored.revision+1,scopes=NULL,details=NULL,updated_at=clock_timestamp();
  v_work:=private.pick_work_enqueue('pick-predictions','source:'||v_source||':'||v_generation||':root',now(),
    jsonb_build_object('sourceVersion',v_source,'generation',v_generation),NULL);
  IF v_work IS NULL THEN
    UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
      WHERE path='source' AND revision=v_source AND completed_at IS NULL AND rearmed_at IS NULL;
    PERFORM private.flush_pick_refresh_recheck('source',v_source,v_generation);
  END IF;
  RETURN jsonb_build_object('players',450,'matched',v_matched,'unmatched',450-v_matched,'picks',18,'derivedPicks',9);
END;
$$;


-- Canonical SQL source for private.enqueue_cadenced_work.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.
-- A cadenced root carries the period it was queued for in its payload, so a delayed first invocation
-- resumes that period instead of silently admitting the next day's date.
CREATE OR REPLACE FUNCTION private.enqueue_cadenced_work(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_kind record; v_local timestamp; v_period timestamp; v_key text; v_payload jsonb; v_work bigint;
BEGIN
  FOR v_kind IN SELECT kind,cadence,due_offset,cadence_zone,schedule_payload FROM private.work_kinds
    WHERE cadence IS NOT NULL AND retired_at IS NULL ORDER BY kind LOOP
    v_local:=p_now AT TIME ZONE v_kind.cadence_zone;
    v_period:=date_bin(v_kind.cadence,v_local,timestamp '2000-01-03 00:00');
    IF v_local>=v_period+v_kind.due_offset THEN
      v_payload:=COALESCE(v_kind.schedule_payload,'{}'::jsonb);
      IF v_kind.cadence>=interval '1 day' THEN
        v_key:=v_period::date::text;
        IF v_kind.kind='pick-slot-projections' THEN
          v_payload:=v_payload||jsonb_build_object('day',v_period::date::text);
        END IF;
      ELSE
        v_key:=v_period::text;
        IF v_kind.kind='pick-slot-projections' THEN
          v_payload:=v_payload||jsonb_build_object('period',v_period::text);
        END IF;
      END IF;
      IF v_kind.kind='pick-slot-projections' THEN
        -- A normal minute tick finds the day already queued or completed; it must not take publication or run
        -- locks, so dispatch cannot wait on this tick behind a foreground invalidation.
        IF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
          AND (item.key=v_key OR (item.payload->>'day'=v_key AND item.status IN ('pending','running','failed')))) THEN
          -- Publication state, run, then admission matches publication, recheck and finish lock order. Take the
          -- stronger row lock here because dispatch later claims work in the same transaction and must not upgrade
          -- a held SHARE while an invalidation holds SHARE and waits for this daily run.
          PERFORM 1 FROM private.trade_value_sync_state state WHERE state.id FOR UPDATE;
          PERFORM private.ensure_pick_refresh_run('daily',v_key);
          PERFORM 1 FROM private.pick_refresh_runs run
            WHERE run.path='daily' AND run.revision=v_key FOR UPDATE;
          IF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
            AND (item.key=v_key OR (item.payload->>'day'=v_key AND item.status IN ('pending','running','failed')))) THEN
            v_work:=private.pick_work_enqueue(v_kind.kind,v_key,p_now,v_payload,NULL::uuid);
            IF v_work IS NULL THEN
              UPDATE private.pick_refresh_runs SET coordinator_retry_pending=true,updated_at=now()
                WHERE path='daily' AND revision=v_key;
            END IF;
          END IF;
        END IF;
      ELSE
        PERFORM private.work_enqueue(v_kind.kind,v_key,p_now,v_payload);
      END IF;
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
      AND (SELECT count(DISTINCT lease_token) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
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
    PERFORM 1 FROM private.trade_value_sync_state WHERE id FOR SHARE;
    IF (p_params ? 'sourceVersion' AND (
      p_params->>'sourceVersion' IS NULL OR p_params->>'generation' IS NULL
      OR p_params->>'generation' IS DISTINCT FROM private.pick_source_generation()
      OR NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state
        WHERE state.id AND state.content_sha256=p_params->>'sourceVersion')))
      OR (p_params ? 'legacySourceVersion' AND (
        NULLIF(p_params->>'legacySourceVersion','') IS NULL OR p_params->>'generation' IS NULL
        OR p_params->>'generation' IS DISTINCT FROM private.pick_source_generation()
        OR NOT EXISTS(SELECT 1 FROM private.trade_value_sync_state state
          WHERE state.id AND state.content_sha256=p_params->>'legacySourceVersion')))
      OR (p_params->>'sourcePublication'='true'
        AND NULLIF(p_params->>'sourceVersion','') IS NULL
        AND NULLIF(p_params->>'legacySourceVersion','') IS NULL) THEN
      RETURN jsonb_build_object('queued',0,'hasMore',false,'stale',true);
    END IF;
    RETURN private.refresh_queue_trade_revaluations((p_params->>'seasonId')::uuid,
      (p_params->>'version')::bigint,p_params->>'modelVersion',(p_params->>'after')::uuid,p_params);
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


DROP FUNCTION private.trade_revaluation_input_versions(uuid);

-- Pageable trade input fingerprints. The four-argument form bounds calculation to one ordered season page; the
-- one-argument released form reads every open trade of the league through the same definition.
CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid,p_season_id uuid,
  p_after uuid,p_limit integer)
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
      AND (p_season_id IS NULL OR trade.league_season_id=p_season_id)
      AND (p_after IS NULL OR trade.id>p_after)
    ORDER BY trade.id LIMIT p_limit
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
  LEFT JOIN balance_values balance ON balance.trade_id=trade.id
  ORDER BY trade.id;
$$;
CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid)
RETURNS TABLE(trade_id uuid,input_version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT input.trade_id,input.input_version FROM private.trade_revaluation_input_versions(p_league_id,NULL::uuid,NULL::uuid,NULL::integer) input;
$$;


-- Compact pricing epoch for one season scan. Context, intraday temporal boundaries and recorded input revisions
-- replace the unbounded open-trade/asset aggregation; triggers on trade, pick, member, balance, league and

-- screen inputs advance the existing scoped trade_input_revisions (scan: prefixed scopes for trade tables) so every
-- page and consumption joins one bounded epoch without changing per-trade fingerprints.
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
  ), versions AS MATERIALIZED (
    SELECT jsonb_agg(jsonb_build_array(source,scope,revision) ORDER BY source,scope) AS value FROM (
      SELECT source,scope,sum(revision)+CASE WHEN source='public.players' AND scope=''
        THEN GREATEST(COALESCE(NULLIF(current_setting('pancake.trade_player_revision',true),'')::bigint,0)-1,0) ELSE 0 END AS revision
      FROM private.trade_input_revisions,context
        WHERE scope IN ('',context.league_id::text,context.id::text,
          'scan:'||context.league_id::text,'scan:'||context.id::text)
      GROUP BY source,scope) source
  )
  SELECT md5(jsonb_build_array('trade-scan-v3',to_jsonb(context),temporal.value,
    (now() AT TIME ZONE 'America/New_York')::date,versions.value)::text)::text
  FROM context CROSS JOIN temporal CROSS JOIN versions
  WHERE EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_id=context.league_id
    AND trade.status IN ('pending','accepted'));
$$;


DROP FUNCTION private.refresh_queue_trade_revaluations(uuid,bigint,text,uuid);

-- Bounded trade-scan page: compute fingerprints only for one ordered page of open season trades, queue their
-- revaluation, accumulate page evidence outside the published cache, and enqueue the next page continuation.
-- The complete cache is written only on the final page; a busy trade leaves the page for a bounded retry.
CREATE OR REPLACE FUNCTION private.refresh_queue_trade_revaluations(p_season_id uuid,p_version bigint,p_model text,
  p_after uuid DEFAULT NULL,p_context jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued integer:=0; selected_league uuid; source_version text; page_fingerprints jsonb;
  v_fingerprints jsonb:='{}'; v_after uuid:=p_after; v_limit integer:=100; v_last uuid; v_has_more boolean;
  v_busy boolean:=false; v_progress private.trade_revaluation_scan_progress%ROWTYPE; v_payload jsonb; v_work bigint;
  v_try integer; v_trade_id uuid; v_legacy_cursor boolean:=false; v_coherent boolean:=true; v_found boolean;
  v_generation text:=COALESCE(p_context->>'generation','');
  v_caller bigint:=NULLIF(p_context->>'workId','')::bigint; v_existing_id bigint; v_existing_status text;
  v_busy_existing boolean:=false; v_page_key text; v_marked integer:=0; v_pass text; v_item_pass text:=NULLIF(p_context->>'scanPass',''); v_owner_live boolean; v_consumed_other boolean;
  v_header_key text:=NULLIF(COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-work-key','');
  v_resolved_lease text; v_message text;
BEGIN
  -- A queued worker must present its own live lease before any scan mutation; a pre-upgrade worker carries only
  -- the invocation header, which is resolved and locked to its exact live scan and season before any write.
  IF v_caller IS NULL AND v_header_key IS NOT NULL THEN
    SELECT item.id,item.lease_token::text INTO v_caller,v_resolved_lease
      FROM private.work_items item WHERE item.invocation_key::text=v_header_key
        AND item.kind='trade-revaluation-scan' AND item.status='running'
        AND item.lease_until>clock_timestamp() AND item.payload->>'seasonId'=p_season_id::text
      FOR UPDATE;
    IF v_caller IS NULL THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
  END IF;
  IF v_caller IS NOT NULL THEN
    PERFORM 1 FROM private.work_items item WHERE item.id=v_caller AND item.kind='trade-revaluation-scan'
      AND item.status='running' AND item.lease_until>clock_timestamp()
      AND ((v_resolved_lease IS NOT NULL AND item.lease_token::text=v_resolved_lease)
        OR (v_resolved_lease IS NULL AND item.lease_token::text=COALESCE(p_context->>'workLease','')
          AND (v_header_key IS NULL OR item.invocation_key::text=v_header_key)))
      AND item.payload->>'seasonId'=p_season_id::text FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('private.trade_revaluation_scan:'||p_season_id::text,0));
  v_pass:=COALESCE(NULLIF(p_context->>'scanPass',''),
    CASE WHEN v_caller IS NOT NULL THEN 'work:'||v_caller::text ELSE '' END);
  IF v_caller IS NOT NULL THEN
    UPDATE private.work_items SET payload=payload||jsonb_build_object('scanPass',v_pass)
      ||CASE WHEN p_model IS NOT NULL THEN jsonb_build_object('scanModel',p_model) ELSE '{}'::jsonb END
      WHERE id=v_caller AND (payload->>'scanPass' IS DISTINCT FROM v_pass
        OR (p_model IS NOT NULL AND payload->>'scanModel' IS DISTINCT FROM p_model));
  END IF;
  PERFORM private.compact_trade_input_revisions();
  SELECT league_id INTO selected_league FROM public.league_seasons WHERE id=p_season_id;
  source_version:=private.trade_revaluation_source_version(p_season_id);
  SELECT * INTO v_progress FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
  v_found:=FOUND;
  SELECT EXISTS(SELECT 1 FROM private.work_items active WHERE active.kind='trade-revaluation-scan'
    AND active.status IN ('pending','running','failed') AND active.id IS DISTINCT FROM v_caller
    AND active.payload->>'seasonId'=p_season_id::text
    AND (active.status='running' OR active.payload->>'sourcePublication'='true')) INTO v_owner_live;
  -- One ordered pass owns the season prefix. Another live owner blocks both first pages and displaced tails;
  -- a pending ordinary obligation for a later window is not a live owner.
  IF v_owner_live THEN
    IF v_after IS NOT NULL THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
    IF v_found OR (p_context->>'sourcePublication')='true' THEN
      RAISE EXCEPTION 'Another trade revaluation scan owns the season.' USING ERRCODE='PT409';
    END IF;
  END IF;
  SELECT EXISTS(SELECT 1 FROM private.trade_revaluation_scan_consumptions consumed
    WHERE consumed.league_season_id=p_season_id AND consumed.pass<>'' AND consumed.pass IS DISTINCT FROM v_pass) INTO v_consumed_other;
  IF v_found AND (v_progress.generation IS DISTINCT FROM v_generation
    OR v_progress.model_version IS DISTINCT FROM p_model OR v_progress.source_version IS DISTINCT FROM source_version
    OR v_progress.pass IS DISTINCT FROM v_pass) THEN
    IF v_after IS NOT NULL AND (v_owner_live OR v_consumed_other) THEN
      RETURN jsonb_build_object('queued',0,'busy',false,'stale',true);
    END IF;
    -- A new ordered pass replaces an abandoned or superseded prefix only from its first page.
    DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_pages WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    v_found:=false;
    IF v_after IS NOT NULL THEN v_after:=NULL; v_coherent:=true; v_legacy_cursor:=false; END IF;
  ELSIF v_found AND v_after IS NULL THEN
    -- A first-page replay of this pass restarts it cleanly only when it is this caller's own work.
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_pages WHERE league_season_id=p_season_id;
    v_found:=false;
  END IF;
  IF v_after IS NOT NULL THEN
    IF v_found THEN
      IF v_progress.after_trade IS DISTINCT FROM p_after THEN
        RAISE EXCEPTION 'Trade revaluation scan cursor is out of order.' USING ERRCODE='PT409';
      END IF;
      v_coherent:=v_progress.coherent;
    ELSIF v_generation<>'' OR p_context ? 'sourcePublication' OR v_caller IS NOT NULL THEN
      -- A modern continuation whose prefix is gone is either stale behind another pass or restarts page one.
      IF v_consumed_other THEN RETURN jsonb_build_object('queued',0,'busy',false,'stale',true); END IF;
      v_after:=NULL; v_found:=false; v_coherent:=true; v_legacy_cursor:=false;
      DELETE FROM private.trade_revaluation_scan_pages WHERE league_season_id=p_season_id;
    ELSE
      v_legacy_cursor:=true;
      v_coherent:=false;
    END IF;
  END IF;
  WITH page AS (
    SELECT input.trade_id,input.input_version,row_number() OVER (ORDER BY input.trade_id) AS rn
    FROM private.trade_revaluation_input_versions(selected_league,p_season_id,v_after,v_limit+1) input
  ), selected AS (
    SELECT page.trade_id,page.input_version FROM page WHERE page.rn<=v_limit
  )
  SELECT COALESCE(jsonb_object_agg(selected.trade_id,selected.input_version),'{}'::jsonb),
    (SELECT count(*)>v_limit FROM page),
    (SELECT selected.trade_id FROM selected ORDER BY selected.trade_id DESC LIMIT 1)
    INTO page_fingerprints,v_has_more,v_last FROM selected;
  IF p_model IS NOT NULL AND page_fingerprints<>'{}'::jsonb THEN
    SELECT EXISTS(SELECT 1 FROM jsonb_object_keys(page_fingerprints) AS keys(key_name)
      JOIN private.work_items item ON item.kind='trade-revaluation'
        AND item.key=keys.key_name||':'||p_model||':latest' AND item.status='running') INTO v_busy;
  END IF;
  IF NOT v_busy THEN
  FOR v_trade_id IN SELECT keys.key_name::uuid FROM jsonb_object_keys(page_fingerprints) AS keys(key_name) ORDER BY keys.key_name LOOP
    IF private.refresh_queue_trade_revaluation(v_trade_id,page_fingerprints->>v_trade_id::text,p_model) THEN
      queued:=queued+1;
    ELSIF NOT EXISTS(SELECT 1 FROM private.trade_value_publications published WHERE published.trade_id=v_trade_id
      AND published.input_fingerprint=page_fingerprints->>v_trade_id::text AND published.model_version=p_model) THEN
      v_busy:=true;
      EXIT;
    END IF;
  END LOOP;
  END IF;
  IF v_busy THEN
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt'-'workId'-'workLease'-'scanExhaustedLease')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,'scanPass',v_pass,'scanModel',p_model);
    IF v_after IS NOT NULL THEN v_payload:=v_payload||jsonb_build_object('after',v_after); END IF;
    v_page_key:=p_season_id::text||':busy:'||v_generation||':'||COALESCE(p_model,'')||':'||COALESCE(source_version,'')||':'||v_pass||':'||COALESCE(v_after::text,'start')||':';
    v_work:=NULL; v_busy_existing:=false;
    FOR v_try IN 1..3 LOOP
      SELECT item.id,item.status INTO v_existing_id,v_existing_status FROM private.work_items item
        WHERE item.kind='trade-revaluation-scan' AND item.key=v_page_key||v_try::text;
      IF FOUND THEN
        IF v_existing_id IS DISTINCT FROM v_caller AND v_existing_status IN ('pending','running','failed') THEN
          v_busy_existing:=true; EXIT;
        END IF;
        CONTINUE;
      END IF;
      v_work:=private.work_enqueue('trade-revaluation-scan',v_page_key||v_try::text,
        now()+interval '1 minute',v_payload||jsonb_build_object('busyAttempt',v_try),selected_league);
      EXIT WHEN v_work IS NOT NULL;
    END LOOP;
    IF v_work IS NULL THEN
      IF v_busy_existing THEN
        DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
        RETURN jsonb_build_object('queued',queued,'busy',true);
      END IF;
      v_message:='trade-revaluation-scan-exhausted: season '||p_season_id::text||' has no retry capacity';
      IF v_caller IS NULL THEN
        RAISE EXCEPTION '%',v_message USING ERRCODE='PT409';
      END IF;
      -- Persist attempt-bound exhaustion on the caller before returning so a lost finish acknowledgement still
      -- settles terminally from durable evidence when the lease expires; the Edge worker still raises the error.
      UPDATE private.work_items item SET payload=item.payload||jsonb_build_object('scanExhausted',true,
          'scanExhaustedSeason',p_season_id::text,'scanExhaustedAttempt',item.attempts,
          'scanExhaustedLease',item.lease_token::text,'last_error',v_message)
        WHERE item.id=v_caller;
      RETURN jsonb_build_object('queued',queued,'busy',false,'exhausted',true,'message',v_message);
    END IF;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    RETURN jsonb_build_object('queued',queued,'busy',true);
  END IF;
  IF v_last IS NULL THEN
    DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_pages WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    IF NOT v_legacy_cursor THEN DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id; END IF;
    RETURN jsonb_build_object('queued',queued);
  END IF;
  IF v_has_more THEN
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
    IF v_coherent THEN DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id; END IF;
    INSERT INTO private.trade_revaluation_scan_pages AS stored(league_season_id,after_trade,fingerprints,created_at)
      VALUES(p_season_id,v_last,page_fingerprints,now())
      ON CONFLICT(league_season_id,after_trade) DO UPDATE SET fingerprints=EXCLUDED.fingerprints,created_at=now();
    INSERT INTO private.trade_revaluation_scan_progress AS stored(league_season_id,generation,model_version,source_version,pass,fingerprints,after_trade,coherent,updated_at)
      VALUES(p_season_id,v_generation,p_model,source_version,v_pass,'{}'::jsonb,v_last,v_coherent,now())
      ON CONFLICT(league_season_id) DO UPDATE SET generation=EXCLUDED.generation,model_version=EXCLUDED.model_version,source_version=EXCLUDED.source_version,
        pass=EXCLUDED.pass,fingerprints='{}'::jsonb,after_trade=EXCLUDED.after_trade,coherent=EXCLUDED.coherent,updated_at=now();
    v_payload:=(COALESCE(p_context,'{}'::jsonb)-'operation'-'modelVersion'-'after'-'revaluationScan'-'scanExhausted'-'scanExhaustedSeason'-'scanExhaustedAttempt'-'workId'-'workLease'-'scanExhaustedLease')
      ||jsonb_build_object('revaluationScan',true,'leagueId',selected_league,'seasonId',p_season_id,'version',p_version,'scanPass',v_pass,'scanModel',p_model,'after',v_last);
    FOR v_try IN 1..8 LOOP
      v_work:=private.work_enqueue('trade-revaluation-scan',
        p_season_id::text||':page:'||COALESCE(p_context->>'generation','')||':'||v_last::text||':'||v_try::text||':'||txid_current()::text,
        now(),v_payload,selected_league);
      EXIT WHEN v_work IS NOT NULL;
    END LOOP;
    IF v_work IS NULL THEN
      RAISE EXCEPTION 'Trade revaluation scan continuation is exhausted.' USING ERRCODE='PT409';
    END IF;
    RETURN jsonb_build_object('queued',queued,'hasMore',true,'after',v_last);
  END IF;
  DELETE FROM private.trade_revaluation_scan_progress WHERE league_season_id=p_season_id;
  IF v_coherent AND source_version IS NOT NULL AND p_model IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(entry.key,entry.value),'{}'::jsonb) INTO v_fingerprints
    FROM (
      SELECT page.fingerprints FROM (
        SELECT pages.after_trade,pages.fingerprints FROM private.trade_revaluation_scan_pages pages
        WHERE pages.league_season_id=p_season_id
        UNION ALL
        SELECT v_last,page_fingerprints
      ) page ORDER BY page.after_trade
    ) pages CROSS JOIN LATERAL jsonb_each_text(pages.fingerprints) entry(key,value);
    INSERT INTO private.trade_revaluation_scans AS stored(league_season_id,source_version,model_version,next_change_at,fingerprints)
      VALUES(p_season_id,source_version,p_model,private.trade_revaluation_next_change(),v_fingerprints)
    ON CONFLICT(league_season_id) DO UPDATE SET source_version=EXCLUDED.source_version,model_version=EXCLUDED.model_version,
      next_change_at=EXCLUDED.next_change_at,fingerprints=EXCLUDED.fingerprints;
    INSERT INTO private.trade_revaluation_scan_consumptions(league_season_id,generation,model_version,source_version,pass,consumed_at)
      VALUES(p_season_id,v_generation,p_model,source_version,v_pass,now())
    ON CONFLICT(league_season_id) DO UPDATE SET generation=EXCLUDED.generation,model_version=EXCLUDED.model_version,
      source_version=EXCLUDED.source_version,pass=EXCLUDED.pass,consumed_at=now();
  ELSIF v_coherent THEN
    DELETE FROM private.trade_revaluation_scans WHERE league_season_id=p_season_id;
    DELETE FROM private.trade_revaluation_scan_consumptions WHERE league_season_id=p_season_id;
  END IF;
  DELETE FROM private.trade_revaluation_scan_pages WHERE league_season_id=p_season_id;
  RETURN jsonb_build_object('queued',queued);
END;
$$;


-- Canonical SQL source for private.track_trade_input_revision.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.track_trade_input_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE changed boolean; scope_query text; selected_scope text; scope_value text; columns text:=TG_ARGV[0]; local_revision text;
  scope_prefix text:=CASE WHEN TG_NARGS>=3 AND NULLIF(TG_ARGV[2],'') IS NOT NULL THEN TG_ARGV[2] ELSE '' END;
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
    IF TG_NARGS>=6 THEN
      scope_query:=format('SELECT DISTINCT related.%I::text AS scope FROM %s related WHERE related.%I IN (SELECT scope::uuid FROM (%s) AS affected(scope)) AND related.%I IS NOT NULL'
        ||CASE WHEN TG_NARGS>=7 THEN format(' AND COALESCE(related.%I,false)=false',TG_ARGV[6]) ELSE '' END,
        TG_ARGV[5],TG_ARGV[3],TG_ARGV[4],scope_query,TG_ARGV[5]);
    END IF;
  END IF;
  FOR selected_scope IN EXECUTE 'SELECT DISTINCT scope FROM ('||scope_query||') AS affected(scope) ORDER BY scope' LOOP
    scope_value:=scope_prefix||selected_scope;
    INSERT INTO private.trade_input_revisions AS current(source,scope,writer,revision)
      VALUES(TG_TABLE_SCHEMA||'.'||TG_TABLE_NAME,scope_value,pg_backend_pid(),1)
      ON CONFLICT(source,scope,writer) DO UPDATE SET revision=current.revision+1;
  END LOOP;
  RETURN NULL;
END;
$$;


DO $$
DECLARE target record; arguments text; event_name text; transition text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('public.trades','*','league_id','scan:',NULL,NULL,NULL,NULL),
    ('public.trade_items','*','trade_id','scan:','public.trades','id','league_id',NULL),
    ('public.draft_picks','id,league_id,season_year,round,current_owner_id,original_owner_id,predicted_trade_value,predicted_value_bands,prediction_version,prediction_source_sha256','league_id','scan:',NULL,NULL,NULL,NULL),
    ('public.snake_draft_picks','*','draft_id','scan:','public.drafts','id','league_id','is_mock'),
    ('public.league_members','id,league_id,user_id,team_name','league_id','scan:',NULL,NULL,NULL,NULL),
    ('public.faab_balances','*','league_id','scan:',NULL,NULL,NULL,NULL),
    ('public.leagues','id,roster_size,scoring_settings,faab_starting_budget,future_pick_years,deleted_at','id','scan:',NULL,NULL,NULL,NULL),
    ('public.league_seasons','id,league_id,season_year,is_current','league_id','scan:',NULL,NULL,NULL,NULL),
    ('private.screen_refresh_queue','league_id,league_season_id,averages_initialized','league_id','scan:',NULL,NULL,NULL,NULL)
  ) AS targets(relation,columns,scope,prefix,join_table,join_key,join_value,mock_column) LOOP
    arguments:=quote_literal(target.columns)||','||quote_literal(target.scope)||','||quote_literal(target.prefix)
      ||CASE WHEN target.join_table IS NULL THEN '' ELSE ','||quote_literal(target.join_table)||','||quote_literal(target.join_key)||','||quote_literal(target.join_value)
        ||CASE WHEN target.mock_column IS NULL THEN '' ELSE ','||quote_literal(target.mock_column) END END;
    FOREACH event_name IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      transition:=CASE event_name
        WHEN 'INSERT' THEN 'REFERENCING NEW TABLE AS trade_new'
        WHEN 'UPDATE' THEN 'REFERENCING OLD TABLE AS trade_old NEW TABLE AS trade_new'
        WHEN 'DELETE' THEN 'REFERENCING OLD TABLE AS trade_old' ELSE '' END;
      EXECUTE format('CREATE TRIGGER %I AFTER %s ON %s %s FOR EACH STATEMENT %s EXECUTE FUNCTION private.track_trade_input_revision(%s)',
        'trade_input_'||lower(event_name),event_name,target.relation,transition,'',arguments);
    END LOOP;
  END LOOP;
END;
$$;

CREATE TRIGGER pick_coverage_invalidate_picks_insert AFTER INSERT ON public.draft_picks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_picks_update AFTER UPDATE ON public.draft_picks
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_picks_delete AFTER DELETE ON public.draft_picks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_members_insert AFTER INSERT ON public.league_members
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_members_update AFTER UPDATE ON public.league_members
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_members_delete AFTER DELETE ON public.league_members
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_seasons_insert AFTER INSERT ON public.league_seasons
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_seasons_update AFTER UPDATE ON public.league_seasons
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_seasons_delete AFTER DELETE ON public.league_seasons
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_slots_insert AFTER INSERT ON public.snake_draft_picks
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_slots_update AFTER UPDATE ON public.snake_draft_picks
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_slots_delete AFTER DELETE ON public.snake_draft_picks
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_drafts_insert AFTER INSERT ON public.drafts
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_drafts_update AFTER UPDATE ON public.drafts
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_drafts_delete AFTER DELETE ON public.drafts
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_roster_insert AFTER INSERT ON public.roster_players
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_roster_update AFTER UPDATE ON public.roster_players
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_roster_delete AFTER DELETE ON public.roster_players
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_leagues_insert AFTER INSERT ON public.leagues
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_leagues_update AFTER UPDATE ON public.leagues
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_invalidate_leagues_delete AFTER DELETE ON public.leagues
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION private.invalidate_pick_refresh_coverage();
CREATE TRIGGER pick_coverage_wake_totals_insert AFTER INSERT ON analytics.player_season_totals
  REFERENCING NEW TABLE AS wake_totals_new FOR EACH STATEMENT EXECUTE FUNCTION private.wake_pick_refresh_from_totals();
CREATE TRIGGER pick_coverage_wake_totals_update AFTER UPDATE ON analytics.player_season_totals
  REFERENCING OLD TABLE AS wake_totals_old NEW TABLE AS wake_totals_new
  FOR EACH STATEMENT EXECUTE FUNCTION private.wake_pick_refresh_from_totals();
CREATE TRIGGER pick_coverage_wake_totals_delete AFTER DELETE ON analytics.player_season_totals
  REFERENCING OLD TABLE AS wake_totals_old FOR EACH STATEMENT EXECUTE FUNCTION private.wake_pick_refresh_from_totals();
REVOKE ALL ON FUNCTION public.get_pick_prediction_page(uuid,uuid,integer),public.save_pick_price_page(uuid,jsonb,timestamptz,text,text,bigint,bigint),
  public.enqueue_pick_prediction_refresh(text),public.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint),
  public.claim_pick_work_batch(bigint),public.continue_pick_history(bigint,uuid,text,text,integer),
  public.finish_pick_batch_item(bigint,bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint),
  public.defer_pick_batch_item(bigint,bigint),public.pick_refresh_dashboard(),public.record_pick_coverage_alerts(timestamptz),
  public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint,bigint),
  public.queue_trade_estimate_reanalysis(text,bigint,uuid)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_prediction_page(uuid,uuid,integer),public.save_pick_price_page(uuid,jsonb,timestamptz,text,text,bigint,bigint),
  public.enqueue_pick_prediction_refresh(text),public.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint),
  public.claim_pick_work_batch(bigint),public.continue_pick_history(bigint,uuid,text,text,integer),
  public.finish_pick_batch_item(bigint,bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint),
  public.defer_pick_batch_item(bigint,bigint),public.pick_refresh_dashboard(),public.record_pick_coverage_alerts(timestamptz),
  public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint,bigint),
  public.queue_trade_estimate_reanalysis(text,bigint,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_pick_prediction_inputs(uuid,text),public.get_pick_slot_inputs(uuid,boolean),
  public.complete_pick_prediction_refresh(text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_prediction_inputs(uuid,text),public.get_pick_slot_inputs(uuid,boolean),
  public.complete_pick_prediction_refresh(text,bigint) TO service_role;
REVOKE ALL ON FUNCTION private.pick_pricing_inputs(uuid,uuid,integer,text),private.ensure_pick_refresh_run(text,text),
  private.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text,integer,boolean,bigint,uuid),
  private.continue_pick_source_completion(text,bigint),private.pick_work_lease_current(bigint,uuid,boolean,boolean),
  private.retain_pick_refresh_runs(timestamptz),private.pick_source_generation(),private.pick_pricing_page_membership(uuid,uuid[]),
  private.start_pick_source_run(text),private.pick_source_coverage(uuid,text),private.release_pick_prediction_refresh(text,boolean,bigint),
  private.invalidate_pick_refresh_coverage(),private.pick_refresh_next_page(text,text,text,integer),
  private.note_pick_save(bigint,uuid,bigint,integer,integer,integer,uuid[],text,text,text,uuid,integer,text),
  private.pick_dynasty_values(uuid),private.pick_band_digest(uuid),private.pick_cleanup_gap(uuid),
  private.pick_league_state(text,text,text,uuid),
  private.pick_recovery_allowance(text,text,text,uuid),
  private.pick_schedule_recheck(text,text,text,uuid),private.pick_reconcile_page(text,text,text,integer),
  private.pick_work_enqueue(text,text,timestamptz,jsonb,uuid,bigint),private.flush_pick_refresh_recheck(text,text,text),
  private.wake_pick_refresh_recheck(),private.drain_pick_refresh_recheck(integer),private.wake_pick_refresh_from_totals(),private.reserve_trade_reanalysis_day(uuid),
  private.trade_revaluation_input_versions(uuid),private.trade_revaluation_input_versions(uuid,uuid,uuid,integer),private.refresh_queue_trade_revaluations(uuid,bigint,text,uuid,jsonb)
FROM PUBLIC,anon,authenticated,service_role;
-- Ambiguous unlabelled sourcePublication scans from older workers cannot prove which publication finished;
-- retire them and bootstrap runnable pick verification for the current source through the normal once-only
-- release. The ordered completion owner then issues owed trade scans in order after verification.
DO $$
DECLARE current_source text; current_generation text;
BEGIN
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  current_generation:=private.pick_source_generation();
  IF current_source IS NOT NULL THEN
    INSERT INTO private.pick_refresh_runs(path,revision,generation)
      VALUES('source',current_source,current_generation)
      ON CONFLICT(path,revision) DO NOTHING;
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.league_id IS NULL AND item.payload->>'sourceVersion'=current_source
      AND NULLIF(item.payload->>'generation','') IS NULL AND item.status IN ('pending','running','failed')) THEN
      -- Bind the released generation-less root to the current run generation so its lease stays valid for every
      -- league save and terminal retry/expiry finds this exact run, without letting it recover a later publication.
      UPDATE private.work_items item SET payload=item.payload||jsonb_build_object('generation',current_generation)
        WHERE item.kind='pick-predictions' AND item.league_id IS NULL
          AND item.payload->>'sourceVersion'=current_source
          AND NULLIF(item.payload->>'generation','') IS NULL AND item.status IN ('pending','running','failed');
    ELSIF NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.payload->>'sourceVersion'=current_source
      AND COALESCE(item.payload->>'generation','')=current_generation
      AND item.status IN ('pending','running','failed')) THEN
      IF private.pick_work_enqueue('pick-predictions',
        'source:'||current_source||':'||current_generation||':upgrade-verify',now(),
        jsonb_build_object('sourceVersion',current_source,'generation',current_generation,'coordinator',true),NULL::uuid) IS NULL THEN
        UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,updated_at=now()
          WHERE path='source' AND revision=current_source AND generation=current_generation;
      END IF;
    END IF;
  END IF;
END $$;
-- Retained bare day keys from the released coordinator already carry leaves; create their daily run and a bounded
-- adoption coordinator so first saves are not dropped and finish can close the day.
DO $$
DECLARE day_row record;
BEGIN
  FOR day_row IN SELECT DISTINCT day_key FROM (
      SELECT CASE WHEN item.league_id IS NULL AND item.key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN item.key
        ELSE NULLIF(item.payload->>'day','') END AS day_key
      FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.status IN ('pending','running','failed')
    ) days
    WHERE day_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs run WHERE run.path='daily' AND run.revision=day_key)
  LOOP
    INSERT INTO private.pick_refresh_runs(path,revision,generation) VALUES('daily',day_row.day_key,'');
    IF private.pick_work_enqueue('pick-slot-projections',day_row.day_key||':upgrade-adopt',now(),
      jsonb_build_object('day',day_row.day_key,'coordinator',true),NULL::uuid) IS NULL THEN
      UPDATE private.pick_refresh_runs SET recheck_seq=recheck_seq+1,updated_at=now()
        WHERE path='daily' AND revision=day_row.day_key;
    END IF;
  END LOOP;
END $$;
UPDATE private.work_items item SET status='dead',completed_at=now(),lease_token=NULL,lease_until=NULL,invocation_key=NULL,
    last_error='Ambiguous unlabelled source publication scan retired at upgrade'
WHERE item.kind='trade-revaluation-scan' AND item.payload->>'sourcePublication'='true'
  AND NULLIF(item.payload->>'sourceVersion','') IS NULL
  AND NULLIF(item.payload->>'legacySourceVersion','') IS NULL
  AND item.status IN ('pending','running','failed');
DO $$
DECLARE run record;
BEGIN
  SELECT current_run.revision,current_run.generation INTO run
  FROM private.pick_refresh_runs current_run
  JOIN private.trade_value_sync_state state ON state.id AND state.content_sha256=current_run.revision
  WHERE current_run.path='source' AND current_run.scan_complete AND current_run.rearmed_at IS NOT NULL
    AND current_run.generation=private.pick_source_generation()
  ORDER BY current_run.updated_at DESC LIMIT 1;
  IF FOUND AND NOT EXISTS(SELECT 1 FROM private.work_items item
    WHERE item.kind='pick-source-completion' AND item.payload->>'sourceVersion'=run.revision
      AND COALESCE(item.payload->>'generation','')=run.generation
      AND item.status IN ('pending','running','failed')) THEN
    PERFORM private.work_enqueue('pick-source-completion',run.revision||':'||run.generation||':upgrade',now(),
      jsonb_build_object('sourceVersion',run.revision,'generation',run.generation));
  END IF;
END $$;
COMMIT;
