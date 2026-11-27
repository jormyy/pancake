CREATE OR REPLACE FUNCTION private.is_official_rookie_timer_league(p_league_id uuid)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT p_league_id IS NOT DISTINCT FROM 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid
$$;

REVOKE ALL ON FUNCTION private.is_official_rookie_timer_league(uuid) FROM PUBLIC, anon, authenticated;

ALTER TABLE public.leagues
  ADD COLUMN rookie_pick_timer_seconds integer CHECK (rookie_pick_timer_seconds IS NULL OR rookie_pick_timer_seconds BETWEEN 60 AND 1209600),
  ADD COLUMN rookie_pick_timer_unlimited boolean NOT NULL DEFAULT false;
ALTER TABLE public.leagues ADD CONSTRAINT leagues_rookie_pick_timer_official_only CHECK (
  id = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid OR (rookie_pick_timer_seconds IS NULL AND NOT rookie_pick_timer_unlimited)
);

ALTER TABLE public.drafts ADD COLUMN opening_night_completion boolean NOT NULL DEFAULT true;
ALTER TABLE public.drafts ALTER COLUMN pick_timer_seconds DROP NOT NULL;
ALTER TABLE public.drafts DROP CONSTRAINT drafts_pick_timer_seconds_range;
ALTER TABLE public.drafts ADD CONSTRAINT drafts_pick_timer_seconds_range CHECK (
  (draft_type = 'snake' AND pick_timer_seconds BETWEEN 60 AND CASE
    WHEN NOT is_mock AND league_id = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid THEN 1209600 ELSE 604800 END)
  OR (draft_type <> 'snake' AND pick_timer_seconds BETWEEN 5 AND 3600)
);
ALTER TABLE public.drafts ADD CONSTRAINT drafts_pick_timer_unlimited_scope CHECK (
  pick_timer_seconds IS NOT NULL OR (draft_type = 'snake' AND NOT is_mock AND league_id = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'::uuid)
);

CREATE OR REPLACE FUNCTION private.league_rookie_pick_timer_seconds(p_league_id uuid)
RETURNS int
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN NOT private.is_official_rookie_timer_league(p_league_id) THEN 60
              WHEN league.rookie_pick_timer_unlimited IS TRUE THEN NULL
              ELSE COALESCE(league.rookie_pick_timer_seconds, 1209600) END
    FROM (SELECT p_league_id AS id) AS requested
    LEFT JOIN public.leagues AS league ON league.id = requested.id
$$;

REVOKE ALL ON FUNCTION private.league_rookie_pick_timer_seconds(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.arm_next_snake_pick_timer(
  p_draft_id uuid,
  p_expires_at timestamptz
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_timer_expires_at timestamptz;
BEGIN
  UPDATE snake_draft_picks
     SET timer_expires_at = CASE
           WHEN (SELECT draft.pick_timer_seconds FROM drafts AS draft WHERE draft.id = p_draft_id) IS NULL THEN NULL
           ELSE p_expires_at
         END
   WHERE id = (
     SELECT id
       FROM snake_draft_picks
      WHERE draft_id = p_draft_id
        AND player_id IS NULL
        AND skipped_at IS NULL
      ORDER BY overall_pick
      LIMIT 1
   )
   RETURNING timer_expires_at INTO v_timer_expires_at;

  RETURN v_timer_expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_rookie_draft_atomic(p_league_id uuid, p_rounds integer DEFAULT 3, p_is_mock boolean DEFAULT false, p_pick_timer_seconds integer DEFAULT NULL::integer, p_timer_expiry_behavior text DEFAULT 'auto_pick'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_league leagues%ROWTYPE;
  v_season league_seasons%ROWTYPE;
  v_draft drafts%ROWTYPE;
  v_member_count int;
  v_order_count int;
  v_last_season_id uuid;
  v_pick_count int;
  v_is_mock boolean := COALESCE(p_is_mock, false);
  v_timer_expiry_behavior text := COALESCE(p_timer_expiry_behavior, 'auto_pick');
  v_official_timer boolean := NOT COALESCE(p_is_mock, false) AND private.is_official_rookie_timer_league(p_league_id);
  v_max_timer_seconds int := CASE WHEN v_official_timer THEN 1209600 ELSE 604800 END;
  v_pick_timer_seconds int := COALESCE(p_pick_timer_seconds, CASE WHEN v_official_timer THEN private.league_rookie_pick_timer_seconds(p_league_id) ELSE 60 END);
BEGIN
  IF p_rounds < 1 OR p_rounds > 3 THEN
    RAISE EXCEPTION 'Rookie draft rounds must be between 1 and 3.';
  END IF;
  IF v_pick_timer_seconds < 60 OR v_pick_timer_seconds > v_max_timer_seconds THEN
    RAISE EXCEPTION 'Draft timer seconds must be between 60 and %.', v_max_timer_seconds
      USING ERRCODE = 'P0001';
  END IF;
  IF v_timer_expiry_behavior NOT IN ('auto_pick', 'skip_pick', 'pause_draft', 'commissioner_pick') THEN
    RAISE EXCEPTION 'Invalid rookie draft timeout behavior: %', v_timer_expiry_behavior
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_league
    FROM leagues
   WHERE id = p_league_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found';
  END IF;

  IF NOT v_is_mock AND v_league.status <> 'offseason' THEN
    RAISE EXCEPTION 'League must be in offseason to start rookie draft';
  END IF;

  SELECT * INTO v_season
    FROM league_seasons
   WHERE league_id = p_league_id
     AND is_current = true
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active season for this league';
  END IF;

  IF NOT v_is_mock THEN
    PERFORM 1
      FROM drafts
     WHERE league_id = p_league_id
       AND league_season_id = v_season.id
       AND draft_type = 'snake'
       AND is_mock = false
       AND status IN ('pending', 'in_progress', 'paused')
     FOR UPDATE;

    IF FOUND THEN
      RAISE EXCEPTION 'A rookie draft already exists for this season';
    END IF;
  END IF;

  IF NOT v_is_mock AND EXISTS (
    SELECT 1
      FROM draft_picks AS pick
     WHERE pick.league_id = p_league_id
       AND pick.season_year = private.draft_year_for_season(v_season.season_year)
       AND pick.is_used = false
       AND private.is_reserved_trade_asset(pick.league_id, NULL, pick.current_owner_id, NULL, pick.id)
  ) THEN
    RAISE EXCEPTION 'A pick in this draft class is reserved by an accepted trade. Complete or veto that trade before starting the rookie draft.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)
    INTO v_member_count
    FROM league_members
   WHERE league_id = p_league_id;

  IF v_member_count < 2 THEN
    RAISE EXCEPTION 'Need at least 2 managers to start a draft';
  END IF;

  IF NOT v_is_mock THEN
    PERFORM private.league_playoff_round_plan(v_league.id, v_member_count);
  END IF;

  SELECT id
    INTO v_last_season_id
    FROM league_seasons
   WHERE league_id = p_league_id
     AND is_current = false
   ORDER BY season_year DESC
   LIMIT 1;

  INSERT INTO drafts (
    league_id,
    league_season_id,
    draft_type,
    status,
    started_at,
    is_mock,
    pick_timer_seconds,
    rounds,
    timer_expiry_behavior,
    rookie_draft_order,
    opening_night_completion
  )
  VALUES (
    p_league_id,
    v_season.id,
    'snake',
    'in_progress',
    now(),
    v_is_mock,
    v_pick_timer_seconds,
    p_rounds,
    v_timer_expiry_behavior,
    v_league.rookie_draft_order,
    NOT v_official_timer
  )
  RETURNING * INTO v_draft;

  v_order_count := public.generate_linear_draft_order(v_draft.id);
  IF v_order_count < 2 THEN
    RAISE EXCEPTION 'Need at least 2 managers to start a draft';
  END IF;
  IF v_order_count <> v_member_count THEN
    RAISE EXCEPTION 'Failed to build a complete rookie draft order';
  END IF;

  IF v_is_mock THEN
    WITH pick_slots AS (
      SELECT
        rounds.round,
        ordered.member_id,
        CASE
          WHEN v_draft.rookie_draft_order = 'snake' AND rounds.round % 2 = 0 THEN v_order_count - ordered.position + 1
          ELSE ordered.position
        END AS pick_in_round
      FROM generate_series(1, p_rounds) AS rounds(round)
      CROSS JOIN draft_orders AS ordered
     WHERE ordered.draft_id = v_draft.id
    )
    INSERT INTO snake_draft_picks (
      draft_id,
      overall_pick,
      round,
      pick_in_round,
      member_id,
      draft_pick_id
    )
    SELECT
      v_draft.id,
      ((round - 1) * v_order_count) + pick_in_round,
      round,
      pick_in_round,
      member_id,
      NULL
    FROM pick_slots
    ORDER BY round, pick_in_round;
  ELSE
    WITH pick_slots AS (
      SELECT
        rounds.round,
        ordered.member_id AS original_owner_id,
        CASE
          WHEN v_draft.rookie_draft_order = 'snake' AND rounds.round % 2 = 0 THEN v_order_count - ordered.position + 1
          ELSE ordered.position
        END AS pick_in_round
      FROM generate_series(1, p_rounds) AS rounds(round)
      CROSS JOIN draft_orders AS ordered
     WHERE ordered.draft_id = v_draft.id
    ),
    resolved AS (
      SELECT
        pick_slots.round,
        pick_slots.pick_in_round,
        pick_slots.original_owner_id,
        dp.id AS draft_pick_id,
        dp.current_owner_id AS member_id
      FROM pick_slots
      JOIN LATERAL (
        SELECT id, current_owner_id
          FROM draft_picks
         WHERE league_id = p_league_id
           AND season_year = private.draft_year_for_season(v_season.season_year)
           AND round = pick_slots.round
           AND original_owner_id = pick_slots.original_owner_id
           AND is_used = false
         ORDER BY id
         LIMIT 1
         FOR UPDATE
      ) AS dp ON true
    )
    INSERT INTO snake_draft_picks (
      draft_id,
      overall_pick,
      round,
      pick_in_round,
      member_id,
      draft_pick_id
    )
    SELECT
      v_draft.id,
      ((round - 1) * v_order_count) + pick_in_round,
      round,
      pick_in_round,
      member_id,
      draft_pick_id
    FROM resolved
    ORDER BY round, pick_in_round;
  END IF;

  GET DIAGNOSTICS v_pick_count = ROW_COUNT;
  IF v_pick_count <> v_order_count * p_rounds THEN
    RAISE EXCEPTION 'Failed to create every rookie draft pick slot';
  END IF;

  IF NOT v_is_mock THEN
    PERFORM private.resolve_rookie_pick_swaps(v_draft.id);
  END IF;

  PERFORM private.arm_next_snake_pick_timer(
    v_draft.id,
    clock_timestamp() + make_interval(secs => v_pick_timer_seconds)
  );

  IF NOT v_is_mock THEN
    UPDATE draft_picks SET is_used=true,used_at=now()
      WHERE league_id=p_league_id AND season_year=private.draft_year_for_season(v_season.season_year) AND round>p_rounds AND NOT is_used;
    UPDATE leagues
       SET status = 'drafting'
     WHERE id = p_league_id
       AND status = 'offseason';

    GET DIAGNOSTICS v_pick_count = ROW_COUNT;
    IF v_pick_count <> 1 THEN
      RAISE EXCEPTION 'Failed to mark league as drafting';
    END IF;
  END IF;

  RETURN to_jsonb(v_draft);
END;
$function$;

CREATE OR REPLACE FUNCTION public.draft_timer_start_warning(
  p_league_id uuid,
  p_rounds int DEFAULT 3,
  p_pick_timer_seconds int DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_season_year int;
  v_picks int;
  v_cutoff timestamptz;
  v_finish timestamptz;
  v_official_timer boolean := private.is_official_rookie_timer_league(p_league_id);
  v_max_timer_seconds int := CASE WHEN v_official_timer THEN 1209600 ELSE 604800 END;
  v_timer_seconds int := COALESCE(p_pick_timer_seconds, private.league_rookie_pick_timer_seconds(p_league_id));
BEGIN
  IF p_rounds IS NULL OR p_rounds < 1 OR p_rounds > 3 THEN
    RAISE EXCEPTION 'Rookie draft rounds must be between 1 and 3.';
  END IF;
  IF v_timer_seconds < 60 OR v_timer_seconds > v_max_timer_seconds THEN
    RAISE EXCEPTION 'Draft timer seconds must be between 60 and %.', v_max_timer_seconds;
  END IF;
  SELECT season_year INTO v_season_year FROM league_seasons WHERE league_id = p_league_id AND is_current;
  IF NOT FOUND THEN RAISE EXCEPTION 'No active season for this league'; END IF;
  SELECT count(*) * p_rounds INTO v_picks FROM league_members WHERE league_id = p_league_id;
  v_cutoff := private.draft_timer_opening_night_cutoff(v_season_year);
  v_finish := clock_timestamp() + make_interval(secs => v_picks::double precision * v_timer_seconds);
  RETURN jsonb_build_object(
    'code', CASE WHEN v_official_timer THEN NULL
                 WHEN v_cutoff IS NULL THEN 'opening_night_unpublished'
                 WHEN v_finish >= v_cutoff THEN 'opening_night_overrun' ELSE NULL END,
    'openingNightCutoff', v_cutoff,
    'estimatedFinishAt', v_finish,
    'remainingPicks', v_picks,
    'timerSeconds', v_timer_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_league_settings_atomic(
  p_league_id uuid,
  p_settings jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  __request_context jsonb;
BEGIN
  __request_context := private.request_begin('public.update_league_settings_atomic', jsonb_build_array(p_league_id, p_settings), NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN; END IF;
  <<request_write>>
DECLARE
  v_league public.leagues%ROWTYPE;
  v_user_id uuid := (SELECT auth.uid());
  v_touches_structural boolean;
  v_key text;
  v_skip int[];
  v_current public.league_seasons%ROWTYPE;
  v_scoring_settings jsonb;
  v_roster_size int;
  v_ir_slots int;
  v_taxi_slots int;
  v_auction_budget int;
  v_playoff_start_week int;
  v_playoff_total_weeks int;
  v_playoff_round_weeks int[];
  v_trade_deadline date;
  v_trade_deadline_set boolean := false;
  v_trade_deadline_text text;
  v_season_year int;
  v_weekly_add_limit int;
  v_weekly_add_unlimited boolean;
  v_waiver_mode text;
  v_faab_starting_budget int;
  v_trade_veto_mode text;
  v_trade_veto_window_hours int;
  v_trade_veto_threshold_percent int;
  v_future_pick_years int;
  v_required_pick_years int;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.'
      USING ERRCODE = '42501';
  END IF;

  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN
    RAISE EXCEPTION 'p_settings must be a JSON object.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_league
    FROM public.leagues
   WHERE id = p_league_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT private.is_commissioner(p_league_id) THEN
    RAISE EXCEPTION 'Only the league commissioner can change settings.'
      USING ERRCODE = '42501';
  END IF;

  IF p_settings ? 'future_pick_years' THEN
    IF jsonb_typeof(p_settings->'future_pick_years') <> 'number'
      OR (p_settings->>'future_pick_years') !~ '^[0-9]+$'
      OR (p_settings->>'future_pick_years')::numeric NOT BETWEEN 1 AND 10 THEN
      RAISE EXCEPTION 'Future draft years must be a whole number between 1 and 10.' USING ERRCODE='22023';
    END IF;
    v_future_pick_years := (p_settings->>'future_pick_years')::int;
    IF v_future_pick_years < v_league.future_pick_years THEN
      SELECT max(pick.season_year-private.draft_year_for_season(season.season_year)) INTO v_required_pick_years
      FROM public.draft_picks pick JOIN public.league_seasons season ON season.league_id=pick.league_id AND season.is_current
      WHERE pick.league_id=p_league_id AND (
        pick.current_owner_id<>pick.original_owner_id
        OR EXISTS (SELECT 1 FROM public.trade_items item WHERE item.pick_id=pick.id));
      IF v_future_pick_years < v_required_pick_years THEN
        RAISE EXCEPTION 'Future draft years cannot be lower than % because a pick in that year has been traded or included in a trade.',v_required_pick_years USING ERRCODE='22023';
      END IF;
    END IF;
  END IF;

  IF p_settings ? 'timezone' AND (jsonb_typeof(p_settings->'timezone')<>'string' OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=p_settings->>'timezone')) THEN
    RAISE EXCEPTION 'Choose a valid IANA timezone.' USING ERRCODE='22023';
  END IF;
  IF (p_settings ? 'rookie_pick_timer_unlimited' OR p_settings ? 'rookie_pick_timer_seconds')
      AND NOT private.is_official_rookie_timer_league(p_league_id) THEN
    RAISE EXCEPTION 'Pick timer settings are only available in the Official League.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'rookie_pick_timer_unlimited' AND jsonb_typeof(p_settings->'rookie_pick_timer_unlimited')<>'boolean' THEN
    RAISE EXCEPTION 'Rookie pick timer unlimited must be true or false.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'rookie_pick_timer_seconds' AND (jsonb_typeof(p_settings->'rookie_pick_timer_seconds')<>'number'
      OR (p_settings->>'rookie_pick_timer_seconds')!~'^[0-9]+$'
      OR (p_settings->>'rookie_pick_timer_seconds')::numeric NOT BETWEEN 60 AND 1209600) THEN
    RAISE EXCEPTION 'Rookie pick timer must be between 1 minute and 14 days.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'rookie_draft_order' AND (jsonb_typeof(p_settings->'rookie_draft_order')<>'string' OR p_settings->>'rookie_draft_order' NOT IN ('linear','snake')) THEN
    RAISE EXCEPTION 'Rookie draft order must be linear or snake.' USING ERRCODE='22023';
  END IF;
  FOREACH v_key IN ARRAY ARRAY['team_limit','playoff_entrants','taxi_max_seasons'] LOOP
    IF p_settings ? v_key AND (jsonb_typeof(p_settings->v_key)<>'number' OR (p_settings->>v_key)!~'^[0-9]+$') THEN
      RAISE EXCEPTION '% must be a positive whole number.',v_key USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF p_settings ? 'team_limit' AND ((p_settings->>'team_limit')::int < 2 OR
      (p_settings->>'team_limit')::int < (SELECT count(*) FROM public.league_members WHERE league_id=p_league_id)) THEN
    RAISE EXCEPTION 'Team limit must be at least 2 and include every current team.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'playoff_entrants' AND (p_settings->>'playoff_entrants')::int < 2 THEN
    RAISE EXCEPTION 'Playoffs require at least 2 entrants.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'taxi_max_seasons' AND (p_settings->>'taxi_max_seasons')::int NOT BETWEEN 1 AND 2 THEN
    RAISE EXCEPTION 'Taxi tenure must be 1 or 2 seasons.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'allow_inactive_trades' AND jsonb_typeof(p_settings->'allow_inactive_trades')<>'boolean' THEN
    RAISE EXCEPTION 'Allow IR and taxi trades must be true or false.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'playoff_round_lengths' AND (jsonb_typeof(p_settings->'playoff_round_lengths')<>'array'
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_settings->'playoff_round_lengths') value
        WHERE jsonb_typeof(value)<>'number' OR value::text!~'^[0-9]+$')) THEN
    RAISE EXCEPTION 'Enter positive whole weeks for each playoff round.' USING ERRCODE='22023';
  END IF;
  IF p_settings ? 'scoring_settings' AND jsonb_typeof(p_settings -> 'scoring_settings') = 'object' THEN
    v_scoring_settings := p_settings -> 'scoring_settings';
  END IF;

  IF p_settings ? 'roster_size' AND jsonb_typeof(p_settings -> 'roster_size') = 'number' THEN
    v_roster_size := (p_settings ->> 'roster_size')::int;
    IF v_roster_size <= 0 THEN
      RAISE EXCEPTION 'roster_size must be a positive integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'ir_slots' AND jsonb_typeof(p_settings -> 'ir_slots') = 'number' THEN
    v_ir_slots := (p_settings ->> 'ir_slots')::int;
    IF v_ir_slots < 0 THEN
      RAISE EXCEPTION 'ir_slots must be a non-negative integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'taxi_slots' AND jsonb_typeof(p_settings -> 'taxi_slots') = 'number' THEN
    v_taxi_slots := (p_settings ->> 'taxi_slots')::int;
    IF v_taxi_slots < 0 THEN
      RAISE EXCEPTION 'taxi_slots must be a non-negative integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'auction_budget' AND jsonb_typeof(p_settings -> 'auction_budget') = 'number' THEN
    v_auction_budget := (p_settings ->> 'auction_budget')::int;
    IF v_auction_budget <= 0 THEN
      RAISE EXCEPTION 'auction_budget must be a positive integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'playoff_start_week' THEN
    IF jsonb_typeof(p_settings -> 'playoff_start_week') <> 'number'
       OR (p_settings ->> 'playoff_start_week') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Playoff start week must be a positive whole number.' USING ERRCODE = '22023';
    END IF;
    v_playoff_start_week := (p_settings ->> 'playoff_start_week')::int;
    IF v_playoff_start_week <= 0 THEN
      RAISE EXCEPTION 'playoff_start_week must be a positive integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'playoff_total_weeks' THEN
    IF jsonb_typeof(p_settings -> 'playoff_total_weeks') <> 'number'
       OR (p_settings ->> 'playoff_total_weeks') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Total playoff weeks must be a positive whole number.' USING ERRCODE = '22023';
    END IF;
    v_playoff_total_weeks := (p_settings ->> 'playoff_total_weeks')::int;
    IF v_playoff_total_weeks < 1 THEN
      RAISE EXCEPTION 'Total playoff weeks must be a positive whole number.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_settings ? 'playoff_round_weeks' THEN
    IF jsonb_typeof(p_settings -> 'playoff_round_weeks') <> 'array' THEN
      RAISE EXCEPTION 'Enter positive whole weeks for each playoff round.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_settings -> 'playoff_round_weeks') AS value
      WHERE jsonb_typeof(value) <> 'number' OR value::text !~ '^[0-9]+$') THEN
      RAISE EXCEPTION 'Enter positive whole weeks for each playoff round.' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(value::text::int ORDER BY ordinality) INTO v_playoff_round_weeks
      FROM jsonb_array_elements(p_settings -> 'playoff_round_weeks') WITH ORDINALITY AS entry(value, ordinality);
    IF v_playoff_round_weeks IS NULL THEN
      RAISE EXCEPTION 'Enter positive whole weeks for each playoff round.' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'trade_deadline' THEN
    v_trade_deadline_set := true;
    IF jsonb_typeof(p_settings -> 'trade_deadline') = 'string' THEN
      v_trade_deadline_text := trim(p_settings ->> 'trade_deadline');
      BEGIN
        IF v_trade_deadline_text ~ '^[0-9]{1,2}-[0-9]{1,2}$' THEN
          v_trade_deadline := make_date(
            2000,
            split_part(v_trade_deadline_text, '-', 1)::int,
            split_part(v_trade_deadline_text, '-', 2)::int
          );
        ELSE
          v_trade_deadline := v_trade_deadline_text::date;
        END IF;
      EXCEPTION WHEN data_exception THEN
        RAISE EXCEPTION 'trade_deadline must be a month and day such as 02-11.'
          USING ERRCODE = '22023';
      END;

      SELECT season.season_year
        INTO v_season_year
        FROM public.league_seasons AS season
       WHERE season.league_id = p_league_id
         AND season.is_current;
      v_trade_deadline := private.trade_deadline_for_season(
        v_trade_deadline,
        COALESCE(v_season_year, private.setup_season_year_et())
      );
    ELSIF jsonb_typeof(p_settings -> 'trade_deadline') <> 'null' THEN
      RAISE EXCEPTION 'trade_deadline must be a month and day such as 02-11, or null.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'weekly_add_unlimited' THEN
    IF jsonb_typeof(p_settings -> 'weekly_add_unlimited') <> 'boolean' THEN
      RAISE EXCEPTION 'weekly_add_unlimited must be a boolean.'
        USING ERRCODE = '22023';
    END IF;
    v_weekly_add_unlimited := (p_settings ->> 'weekly_add_unlimited')::boolean;
  END IF;

  IF p_settings ? 'weekly_add_limit' AND jsonb_typeof(p_settings -> 'weekly_add_limit') = 'number' THEN
    v_weekly_add_limit := (p_settings ->> 'weekly_add_limit')::int;
    IF v_weekly_add_limit < 1 THEN
      RAISE EXCEPTION 'weekly_add_limit must be at least 1, or use unlimited mode.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'waiver_mode' AND jsonb_typeof(p_settings -> 'waiver_mode') = 'string' THEN
    v_waiver_mode := p_settings ->> 'waiver_mode';
    IF v_waiver_mode NOT IN ('rolling', 'faab') THEN
      RAISE EXCEPTION 'waiver_mode must be rolling or faab.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'faab_starting_budget' AND jsonb_typeof(p_settings -> 'faab_starting_budget') = 'number' THEN
    v_faab_starting_budget := (p_settings ->> 'faab_starting_budget')::int;
    IF v_faab_starting_budget < 0 THEN
      RAISE EXCEPTION 'faab_starting_budget must be a non-negative integer.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'trade_veto_mode' AND jsonb_typeof(p_settings -> 'trade_veto_mode') = 'string' THEN
    v_trade_veto_mode := p_settings ->> 'trade_veto_mode';
    IF v_trade_veto_mode NOT IN ('disabled', 'commissioner', 'member_vote') THEN
      RAISE EXCEPTION 'trade_veto_mode must be disabled, commissioner, or member_vote.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'trade_veto_window_hours' AND jsonb_typeof(p_settings -> 'trade_veto_window_hours') = 'number' THEN
    v_trade_veto_window_hours := (p_settings ->> 'trade_veto_window_hours')::int;
    IF v_trade_veto_window_hours < 0 OR v_trade_veto_window_hours > 168 THEN
      RAISE EXCEPTION 'trade_veto_window_hours must be between 0 and 168.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_settings ? 'trade_veto_threshold_percent' AND jsonb_typeof(p_settings -> 'trade_veto_threshold_percent') = 'number' THEN
    v_trade_veto_threshold_percent := (p_settings ->> 'trade_veto_threshold_percent')::int;
    IF v_trade_veto_threshold_percent < 1 OR v_trade_veto_threshold_percent > 100 THEN
      RAISE EXCEPTION 'trade_veto_threshold_percent must be between 1 and 100.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_touches_structural :=
       v_scoring_settings IS NOT NULL
    OR v_roster_size IS NOT NULL
    OR v_ir_slots IS NOT NULL
    OR v_taxi_slots IS NOT NULL
    OR v_auction_budget IS NOT NULL
    OR p_settings ? 'team_limit';

  IF v_touches_structural
     AND v_league.status IS DISTINCT FROM 'setup'::public.league_status
  THEN
    RAISE EXCEPTION
      'Structural league settings (scoring_settings, roster_size, ir_slots, taxi_slots, auction_budget) can only be changed before the draft starts.'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.leagues
     SET future_pick_years = COALESCE(v_future_pick_years, future_pick_years),
         timezone = CASE WHEN p_settings ? 'timezone' THEN p_settings->>'timezone' ELSE timezone END,
         rookie_draft_order = CASE WHEN p_settings ? 'rookie_draft_order' THEN p_settings->>'rookie_draft_order' ELSE rookie_draft_order END,
         rookie_pick_timer_seconds = CASE WHEN p_settings ? 'rookie_pick_timer_seconds' THEN (p_settings->>'rookie_pick_timer_seconds')::int ELSE rookie_pick_timer_seconds END,
         rookie_pick_timer_unlimited = CASE
           WHEN p_settings ? 'rookie_pick_timer_unlimited' THEN (p_settings->>'rookie_pick_timer_unlimited')::boolean
           WHEN p_settings ? 'rookie_pick_timer_seconds' THEN false
           ELSE rookie_pick_timer_unlimited
         END,
         team_limit = CASE WHEN p_settings ? 'team_limit' THEN (p_settings->>'team_limit')::int ELSE team_limit END,
         taxi_rule = 'rookies_or_64_games',
         taxi_max_seasons = CASE WHEN p_settings ? 'taxi_max_seasons' THEN (p_settings->>'taxi_max_seasons')::int ELSE taxi_max_seasons END,
         allow_inactive_trades = CASE WHEN p_settings ? 'allow_inactive_trades' THEN (p_settings->>'allow_inactive_trades')::boolean ELSE allow_inactive_trades END,
         playoff_entrants = CASE WHEN p_settings ? 'playoff_entrants' THEN (p_settings->>'playoff_entrants')::int ELSE playoff_entrants END,
         playoff_round_lengths = CASE WHEN p_settings ? 'playoff_round_lengths' THEN ARRAY(SELECT jsonb_array_elements_text(p_settings->'playoff_round_lengths'))::int[] ELSE playoff_round_lengths END,
         scoring_settings = CASE WHEN v_scoring_settings IS NULL THEN scoring_settings ELSE scoring_settings || v_scoring_settings END,
         roster_size = COALESCE(v_roster_size, roster_size),
         ir_slots = COALESCE(v_ir_slots, ir_slots),
         taxi_slots = COALESCE(v_taxi_slots, taxi_slots),
         auction_budget = COALESCE(v_auction_budget, auction_budget),
         playoff_start_week = COALESCE(v_playoff_start_week, playoff_start_week),
         playoff_total_weeks = COALESCE(v_playoff_total_weeks, playoff_total_weeks),
         playoff_round_weeks = COALESCE(v_playoff_round_weeks, playoff_round_weeks),
         trade_deadline = CASE WHEN v_trade_deadline_set THEN v_trade_deadline ELSE trade_deadline END,
         weekly_add_limit = CASE
           WHEN v_weekly_add_unlimited IS TRUE THEN NULL
           WHEN v_weekly_add_limit IS NOT NULL THEN v_weekly_add_limit
           ELSE weekly_add_limit
         END,
         waiver_mode = COALESCE(v_waiver_mode, waiver_mode),
         faab_starting_budget = COALESCE(v_faab_starting_budget, faab_starting_budget),
         trade_veto_mode = COALESCE(v_trade_veto_mode, trade_veto_mode),
         trade_veto_window_hours = COALESCE(v_trade_veto_window_hours, trade_veto_window_hours),
         trade_veto_threshold_percent = COALESCE(v_trade_veto_threshold_percent, trade_veto_threshold_percent)
   WHERE id = p_league_id;

  IF v_future_pick_years IS NOT NULL AND v_future_pick_years <> v_league.future_pick_years THEN
    PERFORM private.reconcile_future_picks(p_league_id);
  END IF;

  IF p_settings ? 'skipped_weeks' THEN
    IF jsonb_typeof(p_settings->'skipped_weeks')<>'array' OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_settings->'skipped_weeks') value
        WHERE jsonb_typeof(value)<>'number' OR value::text!~'^[0-9]+$') THEN
      RAISE EXCEPTION 'Skipped weeks must be positive whole week numbers.' USING ERRCODE='22023';
    END IF;
    SELECT ARRAY(SELECT DISTINCT value::int FROM jsonb_array_elements_text(p_settings->'skipped_weeks') value ORDER BY value::int) INTO v_skip;
    SELECT * INTO v_current FROM public.league_seasons WHERE league_id=p_league_id AND is_current FOR UPDATE;
    PERFORM pg_advisory_xact_lock(hashtext('regular-season-matchups'),hashtext(v_current.id::text));
    PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'),hashtext(v_current.id::text));
    IF NOT v_current.skipped_weeks <@ v_skip THEN
      RAISE EXCEPTION 'Skipped weeks cannot be restored. Contact the commissioner before skipping a week.';
    END IF;
    IF v_skip IS DISTINCT FROM v_current.skipped_weeks THEN
      IF EXISTS (SELECT 1 FROM unnest(v_skip) week WHERE week<1 OR week>=COALESCE(v_playoff_start_week,v_league.playoff_start_week)
        OR NOT EXISTS (SELECT 1 FROM public.season_weeks WHERE season_year=v_current.season_year AND week_number=week)) THEN
        RAISE EXCEPTION 'Only calendar weeks before playoffs can be skipped.' USING ERRCODE='22023';
      END IF;
      IF EXISTS (SELECT 1 FROM public.matchups WHERE league_season_id=v_current.id AND matchup_type<>'regular_season') THEN
        RAISE EXCEPTION 'Weeks cannot be voided after playoff seeds are frozen.';
      END IF;
      UPDATE public.league_seasons SET skipped_weeks=v_skip WHERE id=v_current.id;
      UPDATE public.matchups SET is_voided=true WHERE league_season_id=v_current.id AND week_number=ANY(v_skip);
      IF EXISTS (SELECT 1 FROM public.matchups WHERE league_season_id=v_current.id AND NOT is_voided)
        AND NOT EXISTS (
          SELECT 1 FROM public.matchups m
          LEFT JOIN public.season_weeks w ON w.season_year=v_current.season_year AND w.week_number=m.week_number
          WHERE m.league_season_id=v_current.id AND (
            w.id IS NULL OR w.week_start<=(now() AT TIME ZONE 'America/New_York')::date
            OR m.is_finalized OR m.winner_member_id IS NOT NULL
            OR COALESCE(m.home_points,0)<>0 OR COALESCE(m.away_points,0)<>0)) THEN
        DELETE FROM public.matchups WHERE league_season_id=v_current.id AND matchup_type='regular_season' AND NOT is_voided;
        INSERT INTO public.matchups(league_id,league_season_id,week_number,matchup_type,home_member_id,away_member_id)
          SELECT p_league_id,v_current.id,r.week_number,'regular_season',r.home_member_id,r.away_member_id
          FROM jsonb_to_recordset(private.regular_season_matchup_payload(
            p_league_id,v_current.id,COALESCE(v_playoff_start_week,v_league.playoff_start_week)-1))
          AS r(week_number int,home_member_id uuid,away_member_id uuid);
      END IF;
      PERFORM private.rebuild_regular_standings(p_league_id,v_current.id);
    END IF;
  END IF;

  IF v_faab_starting_budget IS NOT NULL THEN
    UPDATE public.faab_balances AS balance
       SET balance = v_faab_starting_budget,
           updated_at = now()
      FROM public.league_seasons AS season
     WHERE balance.league_id = p_league_id
       AND balance.league_season_id = season.id
       AND season.is_current = true
       AND balance.balance = v_league.faab_starting_budget;
  END IF;
END request_write;
  PERFORM private.request_finish(__request_context, 'null'::jsonb);
  RETURN;
END;
$$;

CREATE OR REPLACE FUNCTION public.resume_draft_atomic(
  p_draft_id uuid,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft drafts%ROWTYPE;
  v_remaining_seconds int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_draft_id::text), 0);

  SELECT * INTO v_draft FROM drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft not found.';
  END IF;
  IF v_draft.status <> 'paused' THEN
    RAISE EXCEPTION 'Only a paused draft can be resumed.';
  END IF;
  IF v_draft.pause_reason = 'timer_expired_commissioner_pick' THEN
    RAISE EXCEPTION 'Draft is waiting for a commissioner pick.'
      USING ERRCODE = 'P0001';
  END IF;

  v_remaining_seconds := CASE
    WHEN v_draft.draft_type = 'snake' AND v_draft.pick_timer_seconds IS NULL THEN NULL
    ELSE COALESCE(v_draft.timer_paused_remaining_seconds, v_draft.pick_timer_seconds, CASE WHEN v_draft.draft_type = 'snake' THEN 60 ELSE 30 END)
  END;

  IF v_draft.draft_type = 'auction' THEN
    UPDATE nominations
       SET countdown_expires_at = clock_timestamp() + make_interval(secs => v_remaining_seconds)
     WHERE draft_id = p_draft_id
       AND status = 'open';
  ELSE
    PERFORM private.arm_next_snake_pick_timer(
      p_draft_id,
      clock_timestamp() + make_interval(secs => v_remaining_seconds)
    );
  END IF;

  UPDATE drafts
     SET status = 'in_progress',
         paused_at = NULL,
         timer_paused_remaining_seconds = NULL,
         pause_reason = NULL
   WHERE id = p_draft_id;

  INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
  VALUES (
    p_draft_id,
    v_draft.league_id,
    p_actor_user_id,
    'resume',
    jsonb_build_object('previousStatus', v_draft.status, 'remainingSeconds', v_remaining_seconds, 'isMock', v_draft.is_mock)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.process_expired_snake_pick_atomic(
  p_draft_id uuid
)
RETURNS TABLE (
  pick_id uuid,
  draft_id uuid,
  member_id uuid,
  player_id uuid,
  picked boolean,
  error_code text,
  error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft drafts%ROWTYPE;
  v_pick snake_draft_picks%ROWTYPE;
  v_player_id uuid;
  v_result jsonb;
  v_remaining int;
  v_rows int;
  v_now timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_draft_id::text), 0);

  SELECT *
    INTO v_draft
    FROM drafts
   WHERE id = p_draft_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draft not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_draft.draft_type <> 'snake'::draft_type
     OR v_draft.status <> 'in_progress'::draft_status
     OR v_draft.pick_timer_seconds IS NULL THEN
    RETURN;
  END IF;

  v_now := clock_timestamp();

  SELECT pick.*
    INTO v_pick
    FROM snake_draft_picks AS pick
   WHERE pick.draft_id = p_draft_id
     AND pick.player_id IS NULL
     AND pick.skipped_at IS NULL
     AND pick.timer_expires_at IS NOT NULL
     AND pick.timer_expires_at <= v_now
     AND NOT EXISTS (
       SELECT 1
         FROM snake_draft_picks AS earlier
        WHERE earlier.draft_id = pick.draft_id
          AND earlier.player_id IS NULL
          AND earlier.skipped_at IS NULL
          AND earlier.overall_pick < pick.overall_pick
     )
   ORDER BY pick.overall_pick, pick.id
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  BEGIN
    IF v_draft.timer_expiry_behavior = 'skip_pick' THEN
      UPDATE snake_draft_picks AS pick
         SET skipped_at = v_now,
             skip_reason = 'timer_expired',
             timer_expires_at = NULL
       WHERE pick.id = v_pick.id
         AND pick.player_id IS NULL
         AND pick.skipped_at IS NULL;

      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'Expired snake pick was already resolved'
          USING ERRCODE = 'P0001';
      END IF;

      IF NOT v_draft.is_mock AND v_pick.draft_pick_id IS NOT NULL THEN
        UPDATE draft_picks
           SET is_used = true,
               used_at = v_now,
               rookie_draft_id = v_pick.draft_id
         WHERE id = v_pick.draft_pick_id
           AND league_id = v_draft.league_id
           AND current_owner_id = v_pick.member_id
           AND round = v_pick.round
           AND is_used = false;

        GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows <> 1 THEN
          RAISE EXCEPTION 'Draft-pick asset is no longer owned by the manager on the clock'
            USING ERRCODE = 'P0001';
        END IF;
      END IF;

      INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
      VALUES (
        v_pick.draft_id,
        v_draft.league_id,
        NULL,
        'skip_pick',
        jsonb_build_object(
          'reason', 'timer_expired',
          'memberId', v_pick.member_id,
          'pickId', v_pick.id,
          'behavior', v_draft.timer_expiry_behavior
        )
      );

      SELECT count(*)
        INTO v_remaining
        FROM snake_draft_picks AS pick
       WHERE pick.draft_id = v_pick.draft_id
         AND pick.player_id IS NULL
         AND pick.skipped_at IS NULL;

      IF v_remaining > 0 THEN
        PERFORM private.arm_next_snake_pick_timer(
          v_pick.draft_id,
          v_now + make_interval(secs => v_draft.pick_timer_seconds)
        );
      ELSE
        PERFORM private.complete_rookie_draft_if_ready(v_pick.draft_id, v_now);
      END IF;

      RETURN QUERY
      SELECT
        v_pick.id,
        v_pick.draft_id,
        v_pick.member_id,
        NULL::uuid,
        false,
        NULL::text,
        NULL::text;

    ELSIF v_draft.timer_expiry_behavior IN ('pause_draft', 'commissioner_pick') THEN
      UPDATE snake_draft_picks AS pick
         SET timer_expires_at = NULL
       WHERE pick.id = v_pick.id
         AND pick.player_id IS NULL
         AND pick.skipped_at IS NULL;

      UPDATE drafts
         SET status = 'paused',
             paused_at = v_now,
             timer_paused_remaining_seconds = NULL,
             pause_reason = CASE
               WHEN v_draft.timer_expiry_behavior = 'commissioner_pick' THEN 'timer_expired_commissioner_pick'
               ELSE 'timer_expired_pause'
             END
       WHERE id = v_pick.draft_id
         AND status = 'in_progress';

      INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
      VALUES (
        v_pick.draft_id,
        v_draft.league_id,
        NULL,
        CASE
          WHEN v_draft.timer_expiry_behavior = 'commissioner_pick' THEN 'timer_expired_commissioner_pick'
          ELSE 'timer_expired_pause'
        END,
        jsonb_build_object(
          'memberId', v_pick.member_id,
          'pickId', v_pick.id,
          'behavior', v_draft.timer_expiry_behavior
        )
      );

      RETURN QUERY
      SELECT
        v_pick.id,
        v_pick.draft_id,
        v_pick.member_id,
        NULL::uuid,
        false,
        NULL::text,
        NULL::text;

    ELSE
      v_result := public.auto_pick_snake_pick_atomic(v_pick.draft_id, v_pick.member_id, 'timer_expired');
      v_player_id := (v_result->>'player_id')::uuid;

      RETURN QUERY
      SELECT
        v_pick.id,
        v_pick.draft_id,
        v_pick.member_id,
        v_player_id,
        true,
        NULL::text,
        NULL::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RETURN QUERY
    SELECT
      v_pick.id,
      v_pick.draft_id,
      v_pick.member_id,
      v_player_id,
      false,
      SQLSTATE::text,
      SQLERRM::text;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_expired_snake_picks_atomic(
  p_limit int DEFAULT 100
)
RETURNS TABLE (
  pick_id uuid,
  draft_id uuid,
  member_id uuid,
  player_id uuid,
  picked boolean,
  error_code text,
  error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 100), 0), 500);
  v_candidate record;
  v_pick snake_draft_picks%ROWTYPE;
  v_draft drafts%ROWTYPE;
  v_player_id uuid;
  v_result jsonb;
  v_remaining int;
  v_rows int;
  v_now timestamptz;
BEGIN
  RETURN QUERY SELECT * FROM private.draft_timer_complete_opening_night(v_limit);

  FOR v_candidate IN
    SELECT
      pick.id AS pick_id,
      pick.draft_id,
      pick.member_id
    FROM snake_draft_picks AS pick
    JOIN drafts AS draft
      ON draft.id = pick.draft_id
     AND draft.draft_type = 'snake'
     AND draft.status = 'in_progress'
     AND draft.pick_timer_seconds IS NOT NULL
   WHERE pick.player_id IS NULL
     AND pick.skipped_at IS NULL
     AND pick.timer_expires_at IS NOT NULL
     AND pick.timer_expires_at <= clock_timestamp()
     AND NOT EXISTS (
       SELECT 1
         FROM snake_draft_picks AS earlier
        WHERE earlier.draft_id = pick.draft_id
          AND earlier.player_id IS NULL
          AND earlier.skipped_at IS NULL
          AND earlier.overall_pick < pick.overall_pick
     )
   ORDER BY pick.timer_expires_at, pick.overall_pick, pick.id
   LIMIT v_limit
  LOOP
    BEGIN
      v_player_id := NULL;
      v_now := clock_timestamp();

      IF NOT pg_try_advisory_xact_lock(hashtext(v_candidate.draft_id::text), 0) THEN
        CONTINUE;
      END IF;

      SELECT *
        INTO v_draft
        FROM drafts
       WHERE id = v_candidate.draft_id
       FOR UPDATE;

      IF NOT FOUND
         OR v_draft.status <> 'in_progress'::draft_status
         OR v_draft.draft_type <> 'snake'::draft_type
         OR v_draft.pick_timer_seconds IS NULL THEN
        CONTINUE;
      END IF;

      SELECT pick.*
        INTO v_pick
        FROM snake_draft_picks AS pick
       WHERE pick.id = v_candidate.pick_id
         AND pick.draft_id = v_candidate.draft_id
         AND pick.player_id IS NULL
         AND pick.skipped_at IS NULL
         AND pick.timer_expires_at IS NOT NULL
         AND pick.timer_expires_at <= v_now
         AND NOT EXISTS (
           SELECT 1
             FROM snake_draft_picks AS earlier
            WHERE earlier.draft_id = pick.draft_id
              AND earlier.player_id IS NULL
              AND earlier.skipped_at IS NULL
              AND earlier.overall_pick < pick.overall_pick
         )
       FOR UPDATE;

      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      IF v_draft.timer_expiry_behavior = 'skip_pick' THEN
        UPDATE snake_draft_picks AS pick
           SET skipped_at = v_now,
               skip_reason = 'timer_expired',
               timer_expires_at = NULL
         WHERE pick.id = v_pick.id
           AND pick.player_id IS NULL
           AND pick.skipped_at IS NULL;

        GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows <> 1 THEN
          RAISE EXCEPTION 'Expired snake pick was already resolved'
            USING ERRCODE = 'P0001';
        END IF;

        IF NOT v_draft.is_mock AND v_pick.draft_pick_id IS NOT NULL THEN
          UPDATE draft_picks
             SET is_used = true,
                 used_at = v_now,
                 rookie_draft_id = v_pick.draft_id
           WHERE id = v_pick.draft_pick_id
             AND league_id = v_draft.league_id
             AND current_owner_id = v_pick.member_id
             AND round = v_pick.round
             AND is_used = false;

          GET DIAGNOSTICS v_rows = ROW_COUNT;
          IF v_rows <> 1 THEN
            RAISE EXCEPTION 'Draft-pick asset is no longer owned by the manager on the clock'
              USING ERRCODE = 'P0001';
          END IF;
        END IF;

        INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
        VALUES (
          v_pick.draft_id,
          v_draft.league_id,
          NULL,
          'skip_pick',
          jsonb_build_object(
            'reason', 'timer_expired',
            'memberId', v_pick.member_id,
            'pickId', v_pick.id,
            'behavior', v_draft.timer_expiry_behavior
          )
        );

        SELECT count(*)
          INTO v_remaining
          FROM snake_draft_picks AS pick
         WHERE pick.draft_id = v_pick.draft_id
           AND pick.player_id IS NULL
           AND pick.skipped_at IS NULL;

        IF v_remaining > 0 THEN
          PERFORM private.arm_next_snake_pick_timer(
            v_pick.draft_id,
            v_now + make_interval(secs => v_draft.pick_timer_seconds)
          );
        ELSE
          PERFORM private.complete_rookie_draft_if_ready(v_pick.draft_id, v_now);
        END IF;

        RETURN QUERY
        SELECT
          v_pick.id,
          v_pick.draft_id,
          v_pick.member_id,
          NULL::uuid,
          false,
          NULL::text,
          NULL::text;

      ELSIF v_draft.timer_expiry_behavior IN ('pause_draft', 'commissioner_pick') THEN
        UPDATE snake_draft_picks AS pick
           SET timer_expires_at = NULL
         WHERE pick.id = v_pick.id
           AND pick.player_id IS NULL
           AND pick.skipped_at IS NULL;

        UPDATE drafts
           SET status = 'paused',
               paused_at = v_now,
               timer_paused_remaining_seconds = NULL,
               pause_reason = CASE
                 WHEN v_draft.timer_expiry_behavior = 'commissioner_pick' THEN 'timer_expired_commissioner_pick'
                 ELSE 'timer_expired_pause'
               END
         WHERE id = v_pick.draft_id
           AND status = 'in_progress';

        INSERT INTO draft_audit_logs (draft_id, league_id, actor_user_id, action, metadata)
        VALUES (
          v_pick.draft_id,
          v_draft.league_id,
          NULL,
          CASE
            WHEN v_draft.timer_expiry_behavior = 'commissioner_pick' THEN 'timer_expired_commissioner_pick'
            ELSE 'timer_expired_pause'
          END,
          jsonb_build_object(
            'memberId', v_pick.member_id,
            'pickId', v_pick.id,
            'behavior', v_draft.timer_expiry_behavior
          )
        );

        RETURN QUERY
        SELECT
          v_pick.id,
          v_pick.draft_id,
          v_pick.member_id,
          NULL::uuid,
          false,
          NULL::text,
          NULL::text;

      ELSE
        v_result := public.auto_pick_snake_pick_atomic(v_pick.draft_id, v_pick.member_id, 'timer_expired');
        v_player_id := (v_result->>'player_id')::uuid;

        RETURN QUERY
        SELECT
          v_pick.id,
          v_pick.draft_id,
          v_pick.member_id,
          v_player_id,
          true,
          NULL::text,
          NULL::text;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RETURN QUERY
      SELECT
        v_candidate.pick_id,
        v_candidate.draft_id,
        v_candidate.member_id,
        v_player_id,
        false,
        SQLSTATE::text,
        SQLERRM::text;
    END;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION private.draft_timer_complete_opening_night(
  p_limit int DEFAULT 100,
  p_at timestamptz DEFAULT clock_timestamp()
)
RETURNS TABLE (
  pick_id uuid, draft_id uuid, member_id uuid, player_id uuid,
  picked boolean, error_code text, error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft record;
  v_pick record;
  v_result jsonb;
  v_results jsonb;
BEGIN
  IF NOT private.draft_timer_opening_night_completion_enabled() THEN RETURN; END IF;
  FOR v_draft IN
    SELECT draft.id
      FROM drafts AS draft
      JOIN league_seasons AS season ON season.id = draft.league_season_id AND season.is_current
     WHERE draft.draft_type = 'snake' AND NOT draft.is_mock AND draft.pick_timer_seconds IS NOT NULL AND draft.opening_night_completion
       AND (draft.status IN ('in_progress', 'paused') OR (draft.status = 'completed' AND EXISTS (
         SELECT 1 FROM snake_draft_picks AS unmade WHERE unmade.draft_id=draft.id
           AND unmade.player_id IS NULL AND unmade.skipped_at IS NOT NULL)))
       AND private.draft_timer_opening_night_cutoff(season.season_year) <= p_at
     ORDER BY draft.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 0), 500)
  LOOP
    BEGIN
      v_results := '[]'::jsonb;
      IF NOT pg_try_advisory_xact_lock(hashtext(v_draft.id::text), 0) THEN CONTINUE; END IF;
      PERFORM 1 FROM drafts AS current_draft WHERE current_draft.id=v_draft.id
        AND current_draft.pick_timer_seconds IS NOT NULL AND current_draft.opening_night_completion
        AND (current_draft.status IN ('in_progress','paused') OR (current_draft.status='completed' AND EXISTS (
          SELECT 1 FROM snake_draft_picks AS unmade WHERE unmade.draft_id=current_draft.id
            AND unmade.player_id IS NULL AND unmade.skipped_at IS NOT NULL))) FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      UPDATE draft_picks AS asset
         SET is_used=false, used_at=NULL, rookie_draft_id=NULL
        FROM snake_draft_picks AS skipped
       WHERE skipped.draft_id=v_draft.id AND skipped.player_id IS NULL AND skipped.skipped_at IS NOT NULL
         AND asset.id=skipped.draft_pick_id AND asset.rookie_draft_id=v_draft.id;
      UPDATE snake_draft_picks SET skipped_at=NULL, skip_reason=NULL
       WHERE snake_draft_picks.draft_id=v_draft.id AND snake_draft_picks.player_id IS NULL
         AND snake_draft_picks.skipped_at IS NOT NULL;
      UPDATE drafts SET status='in_progress', completed_at=NULL
       WHERE id=v_draft.id AND status='completed';
      FOR v_pick IN
        SELECT pick.id, pick.member_id FROM snake_draft_picks AS pick
         WHERE pick.draft_id = v_draft.id AND pick.player_id IS NULL AND pick.skipped_at IS NULL
         ORDER BY pick.overall_pick
      LOOP
        v_result := public.auto_pick_snake_pick_atomic(v_draft.id, v_pick.member_id, 'season_boundary_backstop');
        v_results := v_results || jsonb_build_array(jsonb_build_object('pick_id',v_pick.id,
          'draft_id',v_draft.id,'member_id',v_pick.member_id,'player_id',v_result->>'player_id'));
      END LOOP;
      PERFORM private.complete_rookie_draft_if_ready(v_draft.id, p_at);
      INSERT INTO draft_audit_logs(draft_id, league_id, action, metadata)
        SELECT id, league_id, 'opening_night_completion', jsonb_build_object('cutoff', p_at)
          FROM drafts WHERE id = v_draft.id;
      RETURN QUERY SELECT result.pick_id, result.draft_id, result.member_id, result.player_id,
        true, NULL::text, NULL::text
        FROM jsonb_to_recordset(v_results) AS result(pick_id uuid, draft_id uuid, member_id uuid, player_id uuid);
    EXCEPTION WHEN OTHERS THEN
      RETURN QUERY SELECT NULL::uuid, v_draft.id, NULL::uuid, NULL::uuid, false, SQLSTATE::text, SQLERRM::text;
    END;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_close_expired_nominations(p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_horizon timestamptz := p_now + interval '1 minute';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.drafts AS draft
     WHERE draft.status IN ('in_progress'::public.draft_status, 'paused'::public.draft_status)
        OR (draft.draft_type='snake' AND NOT draft.is_mock AND draft.status='completed' AND EXISTS (
          SELECT 1 FROM public.snake_draft_picks AS unmade WHERE unmade.draft_id=draft.id
            AND unmade.player_id IS NULL AND unmade.skipped_at IS NOT NULL))
  ) THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.drafts AS draft
    JOIN public.league_seasons AS season ON season.id = draft.league_season_id AND season.is_current
    WHERE draft.draft_type = 'snake' AND NOT draft.is_mock AND draft.pick_timer_seconds IS NOT NULL AND draft.opening_night_completion
      AND (draft.status IN ('in_progress', 'paused') OR (draft.status='completed' AND EXISTS (
        SELECT 1 FROM public.snake_draft_picks AS unmade WHERE unmade.draft_id=draft.id
          AND unmade.player_id IS NULL AND unmade.skipped_at IS NOT NULL)))
      AND private.draft_timer_opening_night_completion_enabled()
      AND private.draft_timer_opening_night_cutoff(season.season_year) < v_horizon
  ) OR EXISTS (
    SELECT 1
      FROM public.nominations AS nomination
      JOIN public.drafts AS draft
        ON draft.id = nomination.draft_id
     WHERE nomination.status = 'open'::public.nomination_status
       AND nomination.countdown_expires_at < v_horizon
       AND draft.status = 'in_progress'::public.draft_status
  ) OR EXISTS (
    SELECT 1
      FROM public.snake_draft_picks AS pick
      JOIN public.drafts AS draft
        ON draft.id = pick.draft_id
     WHERE pick.player_id IS NULL
       AND pick.skipped_at IS NULL
       AND pick.timer_expires_at IS NOT NULL
       AND pick.timer_expires_at < v_horizon
       AND draft.draft_type = 'snake'
       AND draft.status = 'in_progress'
  ) THEN
    PERFORM private.work_enqueue('close-expired-nominations',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_draft_clock(p_draft_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.drafts%ROWTYPE;
  p public.snake_draft_picks%ROWTYPE;
  n public.snake_draft_picks%ROWTYPE;
  seats int;
  nominator uuid;
  next_nominator uuid;
  resets int;
BEGIN
  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id;
  IF d.status <> 'in_progress' OR d.is_mock THEN RETURN; END IF;
  IF d.draft_type = 'auction' THEN
    SELECT count(*) INTO seats FROM public.draft_orders WHERE draft_id = d.id;
    IF seats = 0 OR EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = d.id AND status = 'open') THEN RETURN; END IF;
    SELECT member_id INTO nominator FROM public.draft_orders
      WHERE draft_id = d.id AND position = ((d.current_nomination_order - 1) % seats) + 1;
    SELECT member_id INTO next_nominator FROM public.draft_orders
      WHERE draft_id = d.id AND position = (d.current_nomination_order % seats) + 1;
    -- A reset restarts the order on the same draft, so turns are keyed per reset.
    SELECT count(*) INTO resets FROM public.draft_audit_logs WHERE draft_id = d.id AND action = 'reset';
    PERFORM private.notif_enqueue('draft_on_clock',d.id::text || ':nomination:' || resets || ':' || d.current_nomination_order,d.league_id,nominator,
      jsonb_build_object('draftId',d.id,'resets',resets,'nominationOrder',d.current_nomination_order,'body','You are on the clock to nominate a player.'));
    IF next_nominator IS DISTINCT FROM nominator THEN
      PERFORM private.notif_enqueue('draft_coming_soon',d.id::text || ':nomination:' || resets || ':' || (d.current_nomination_order + 1),d.league_id,next_nominator,
        jsonb_build_object('draftId',d.id,'resets',resets,'nominationOrder',d.current_nomination_order + 1));
    END IF;
    RETURN;
  END IF;
  SELECT * INTO p FROM public.snake_draft_picks WHERE draft_id = d.id AND picked_at IS NULL AND skipped_at IS NULL
    ORDER BY overall_pick LIMIT 1;
  IF p.id IS NULL OR (p.timer_expires_at IS NULL AND d.pick_timer_seconds IS NOT NULL) THEN RETURN; END IF;
  PERFORM private.notif_enqueue('draft_on_clock',p.id::text,d.league_id,p.member_id,
    jsonb_build_object('draftId',d.id,'pickId',p.id,'body',format('You are on the clock for pick %s.',p.overall_pick)));
  SELECT * INTO n FROM public.snake_draft_picks WHERE draft_id = d.id AND overall_pick > p.overall_pick
    AND picked_at IS NULL AND skipped_at IS NULL ORDER BY overall_pick LIMIT 1;
  IF n.id IS NOT NULL THEN
    PERFORM private.notif_enqueue('draft_coming_soon',n.id::text,d.league_id,n.member_id,
      jsonb_build_object('draftId',d.id,'pickId',n.id));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_is_stale(p_event text, p_data jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.drafts%ROWTYPE;
  p public.snake_draft_picks%ROWTYPE;
  deadline timestamptz;
BEGIN
  IF p_event IN ('lineup_inactive','lineup_empty') THEN
    IF NOT coalesce(pg_input_is_valid(p_data->>'leagueId','uuid'),false)
      OR NOT coalesce(pg_input_is_valid(p_data->>'memberId','uuid'),false) THEN RETURN true; END IF;
    RETURN NOT EXISTS(SELECT 1 FROM private.notif_lineup_candidates_scoped(clock_timestamp(),(p_data->>'leagueId')::uuid,(p_data->>'memberId')::uuid) c
      WHERE c.event_type=p_event AND c.league_id::text=p_data->>'leagueId'
        AND c.member_id::text=p_data->>'memberId' AND c.game_date::text=p_data->>'gameDate'
        AND (p_event='lineup_empty' OR c.player_id::text=p_data->>'playerId'));
  END IF;
  IF p_event='matchup_close' THEN
    RETURN NOT EXISTS(SELECT 1 FROM public.matchups m
      JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
      JOIN public.season_weeks ending ON ending.season_year=s.season_year AND ending.week_number=COALESCE(m.end_week_number,m.week_number)
      WHERE m.id::text=p_data->>'matchupId' AND NOT m.is_finalized AND NOT m.is_voided AND m.winner_member_id IS NULL
        AND NOT m.week_number=ANY(s.skipped_weeks)
        AND (clock_timestamp() AT TIME ZONE 'America/New_York')::date=ending.week_end
        AND m.home_points IS NOT NULL AND m.away_points IS NOT NULL
        AND abs(m.home_points-m.away_points)<=greatest(10,(m.home_points+m.away_points)*0.025));
  END IF;
  IF p_event NOT IN ('draft_on_clock','draft_coming_soon','draft_timer_expiring') THEN RETURN false; END IF;
  IF p_data ? 'draftId' AND p_data ? 'nominationOrder' THEN
    SELECT * INTO d FROM public.drafts WHERE id::text = p_data->>'draftId';
    IF d.id IS NULL OR d.is_mock OR d.draft_type <> 'auction' OR d.status NOT IN ('in_progress','paused')
      OR p_event = 'draft_timer_expiring'
      OR (SELECT count(*) FROM public.draft_audit_logs WHERE draft_id = d.id AND action = 'reset')::text IS DISTINCT FROM p_data->>'resets'
      THEN RETURN true; END IF;
    IF p_event = 'draft_coming_soon' THEN
      RETURN (d.current_nomination_order + 1)::text IS DISTINCT FROM p_data->>'nominationOrder';
    END IF;
    RETURN d.current_nomination_order::text IS DISTINCT FROM p_data->>'nominationOrder'
      OR EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = d.id AND status = 'open');
  END IF;
  IF NOT (p_data ? 'draftId' AND p_data ? 'pickId') THEN RETURN true; END IF;
  SELECT * INTO d FROM public.drafts WHERE id::text = p_data->>'draftId';
  IF d.id IS NULL OR d.is_mock OR d.status NOT IN ('in_progress','paused') THEN RETURN true; END IF;
  SELECT * INTO p FROM public.snake_draft_picks WHERE id::text = p_data->>'pickId' AND draft_id = d.id;
  IF p.id IS NULL OR p.picked_at IS NOT NULL OR p.skipped_at IS NOT NULL THEN RETURN true; END IF;
  IF d.status = 'paused' THEN RETURN false; END IF;
  IF d.pick_timer_seconds IS NULL THEN RETURN p_event = 'draft_timer_expiring'; END IF;
  SELECT timer_expires_at INTO deadline FROM public.snake_draft_picks
    WHERE draft_id = d.id AND picked_at IS NULL AND skipped_at IS NULL ORDER BY overall_pick LIMIT 1;
  RETURN deadline IS NULL OR deadline <= clock_timestamp();
END;
$$;
