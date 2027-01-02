BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

-- Keep expired setup games under their original year without making that
-- year eligible for a rookie draft when a manager subsequently joins.
ALTER TABLE public.league_seasons ADD COLUMN setup_preview boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION private.future_pick_window(p_league_id uuid, OUT first_draft_year int, OUT last_draft_year int)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    CASE WHEN EXISTS (
      SELECT 1 FROM public.league_seasons earlier
      WHERE earlier.league_id=season.league_id AND earlier.season_year<season.season_year
        AND NOT earlier.setup_preview
    ) THEN private.draft_year_for_season(season.season_year) ELSE season.season_year END,
    season.season_year+league.future_pick_years-1
  FROM public.leagues league
  JOIN public.league_seasons season ON season.league_id=league.id AND season.is_current
  WHERE league.id=p_league_id
$$;

CREATE OR REPLACE FUNCTION private.roll_setup_league_season(p_league_id uuid, p_target_year int)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_season public.league_seasons%ROWTYPE;
  v_new_id uuid;
  v_shift int;
BEGIN
  -- The sweep can race a join or a draft. Recheck eligibility after taking
  -- the same league, season and schedule locks as the commissioner actions.
  PERFORM 1 FROM public.leagues
   WHERE id = p_league_id AND status = 'setup' AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_season FROM public.league_seasons
   WHERE league_id = p_league_id AND is_current AND season_year < p_target_year FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('regular-season-matchups'), hashtext(v_season.id::text));
  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(v_season.id::text));
  IF v_season.playoff_seed_member_ids IS NOT NULL OR v_season.playoff_bracket_seed_ids IS NOT NULL
     OR EXISTS (SELECT FROM public.league_seasons WHERE league_id = p_league_id AND id <> v_season.id AND NOT setup_preview)
     OR EXISTS (SELECT FROM public.drafts WHERE league_season_id = v_season.id AND NOT is_mock)
     OR EXISTS (SELECT FROM public.roster_players WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.roster_transactions WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.weekly_lineups WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.waiver_claims WHERE league_season_id = v_season.id AND status = 'pending')
     OR EXISTS (SELECT FROM public.waiver_wire_log WHERE league_season_id = v_season.id AND cleared_at IS NULL)
     OR EXISTS (SELECT FROM public.draft_picks WHERE league_id = p_league_id AND (is_used OR used_at IS NOT NULL OR rookie_draft_id IS NOT NULL))
     OR EXISTS (SELECT FROM public.standings WHERE league_season_id = v_season.id
                 AND (wins <> 0 OR losses <> 0 OR points_for <> 0 OR points_against <> 0 OR max_possible_points <> 0)) THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.matchups WHERE league_season_id = v_season.id FOR UPDATE;
  IF FOUND THEN
    -- The score worker also finalizes empty setup schedules. Only a certified
    -- scoreless tie with no possible points can be a setup result. Keep the
    -- old games, standings and certificates together under their original year.
    IF EXISTS (
      SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
        m.matchup_type <> 'regular_season' OR m.winner_member_id IS NOT NULL
        OR COALESCE(m.home_points,0) <> 0 OR COALESCE(m.away_points,0) <> 0
        OR COALESCE(m.home_max_possible_points,0) <> 0 OR COALESCE(m.away_max_possible_points,0) <> 0
        OR ((m.is_finalized OR m.finalized_at IS NOT NULL) AND NOT EXISTS (
          SELECT FROM private.score_week_certificates c
           WHERE c.league_season_id = m.league_season_id AND c.week_number = m.week_number
        ))
      )
    ) THEN RETURN false; END IF;

    UPDATE public.league_seasons SET is_current = false, setup_preview = true WHERE id = v_season.id;
    INSERT INTO public.league_seasons(league_id, season_year, is_current, playoff_start_week, skipped_weeks)
    VALUES (p_league_id, p_target_year, true, v_season.playoff_start_week, v_season.skipped_weeks)
    RETURNING id INTO v_new_id;

    INSERT INTO public.waiver_priorities(league_id, league_season_id, member_id, priority)
    SELECT p_league_id, v_new_id, member_id, priority FROM public.waiver_priorities WHERE league_season_id = v_season.id;
    UPDATE public.faab_balances fresh SET balance = old.balance
      FROM public.faab_balances old
     WHERE fresh.league_season_id = v_new_id AND old.league_season_id = v_season.id
       AND fresh.member_id = old.member_id AND fresh.balance <> old.balance;
    UPDATE public.drafts SET league_season_id = v_new_id WHERE league_season_id = v_season.id AND is_mock;
  ELSE
    UPDATE public.league_seasons SET season_year = p_target_year WHERE id = v_season.id;
  END IF;

  -- Shift in two passes to avoid collisions on (league, year, round, owner).
  v_shift := p_target_year - v_season.season_year;
  UPDATE public.draft_picks SET season_year = season_year + v_shift + 10000 WHERE league_id = p_league_id;
  UPDATE public.draft_picks SET season_year = season_year - 10000 WHERE league_id = p_league_id;
  UPDATE public.leagues SET trade_deadline = private.trade_deadline_for_season(trade_deadline, p_target_year)
   WHERE id = p_league_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION private.roll_setup_league_season(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.roll_setup_league_seasons(p_now timestamptz DEFAULT now())
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_target_year int := private.setup_season_year_et(p_now);
  v_league_id uuid;
  v_rolled int := 0;
BEGIN
  FOR v_league_id IN
    SELECT season.league_id
      FROM public.league_seasons AS season
      JOIN public.leagues AS league ON league.id = season.league_id
     WHERE season.is_current AND season.season_year < v_target_year
       AND league.status = 'setup' AND league.deleted_at IS NULL
     ORDER BY season.league_id
  LOOP
    IF private.roll_setup_league_season(v_league_id, v_target_year) THEN
      v_rolled := v_rolled + 1;
    END IF;
  END LOOP;
  RETURN v_rolled;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_league_by_invite_code(p_invite_code text, p_team_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  __request_context jsonb;
  __request_result jsonb;
BEGIN
  __request_context := private.request_begin('public.join_league_by_invite_code', jsonb_build_array(p_invite_code, p_team_name), NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN __request_context->'result'; END IF;
  <<request_write>>
DECLARE
  v_league           public.leagues%ROWTYPE;
  v_user_id          uuid := (SELECT auth.uid());
  v_team_name        text := regexp_replace(p_team_name, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_invite_code      text := upper(trim(coalesce(p_invite_code, '')));
  v_existing         uuid;
  v_member_id        uuid;
  v_member_count     int;
  v_league_season_id uuid;
  v_priority         int;
  v_has_schedule     boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_team_name IS NULL OR v_team_name = '' OR char_length(v_team_name) > 40 THEN
    RAISE EXCEPTION 'Team name must contain 1 to 40 characters.';
  END IF;

  IF v_invite_code !~ '^[A-Z0-9]{16}$' THEN
    RAISE EXCEPTION 'League not found. Check your invite code.';
  END IF;

  SELECT *
  INTO   v_league
  FROM   public.leagues
  WHERE  invite_code = v_invite_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found. Check your invite code.';
  END IF;

  IF v_league.status IS DISTINCT FROM 'setup'::public.league_status THEN
    RAISE EXCEPTION 'This league is no longer accepting new members.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT id
  INTO   v_existing
  FROM   public.league_members
  WHERE  league_id = v_league.id
    AND  user_id   = v_user_id;

  IF FOUND THEN
    RAISE EXCEPTION 'You are already in this league.';
  END IF;

  PERFORM v_existing;

  SELECT count(*)
  INTO   v_member_count
  FROM   public.league_members
  WHERE  league_id = v_league.id;

  IF v_member_count >= v_league.team_limit THEN
    RAISE EXCEPTION 'This league is full.'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM private.roll_setup_league_season(v_league.id, private.setup_season_year_et());
  SELECT id
  INTO   v_league_season_id
  FROM   public.league_seasons
  WHERE  league_id = v_league.id
    AND  is_current = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League has no active season.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('regular-season-matchups'), hashtext(v_league_season_id::text));
  PERFORM 1 FROM public.matchups WHERE league_season_id = v_league_season_id FOR UPDATE;
  v_has_schedule := FOUND;
  IF v_has_schedule THEN
    BEGIN
      PERFORM private.assert_schedule_not_started(v_league_season_id);
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      RAISE EXCEPTION 'This league’s schedule is locked. You can’t join this season.';
    END;
    IF EXISTS (SELECT FROM public.matchups WHERE league_season_id = v_league_season_id AND matchup_type <> 'regular_season') THEN
      RAISE EXCEPTION 'This league’s playoff bracket is set. You can’t join this season.';
    END IF;

    -- A tenth team can require another playoff round. Retire only the
    -- unlocked preview if the new field no longer fits; the commissioner
    -- must still repair the plan before generating games or drafting.
    BEGIN
      PERFORM private.league_playoff_round_plan(v_league.id, v_member_count + 1);
    EXCEPTION WHEN invalid_parameter_value THEN
      DELETE FROM public.matchups WHERE league_season_id = v_league_season_id AND matchup_type = 'regular_season';
      v_has_schedule := false;
    END;
  END IF;

  INSERT INTO public.league_members (league_id, user_id, role, team_name)
  VALUES (v_league.id, v_user_id, 'manager', v_team_name)
  RETURNING id INTO v_member_id;

  IF v_has_schedule THEN
    PERFORM public.replace_regular_season_matchups_atomic(v_league.id, v_league_season_id, true);
  END IF;

  SELECT COALESCE(max(wp.priority), 0) + 1
  INTO   v_priority
  FROM   public.waiver_priorities AS wp
  WHERE  wp.league_id = v_league.id
    AND  wp.league_season_id = v_league_season_id;

  INSERT INTO public.waiver_priorities (league_id, league_season_id, member_id, priority)
  VALUES (v_league.id, v_league_season_id, v_member_id, v_priority);

  PERFORM private.reconcile_future_picks(v_league.id);

  __request_result := jsonb_build_object(
    'id',     v_league.id,
    'name',   v_league.name,
    'status', v_league.status
  ); EXIT request_write;
END request_write;
  PERFORM private.request_finish(__request_context, to_jsonb(__request_result));
  RETURN __request_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.start_auction_draft_atomic(
  p_league_id uuid,
  p_nomination_order_mode text DEFAULT 'user_nominated',
  p_is_mock boolean DEFAULT false,
  p_pick_timer_seconds int DEFAULT 30,
  p_budget_per_team int DEFAULT NULL,
  p_timer_expiry_behavior text DEFAULT 'auction_no_bid'
)
RETURNS drafts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_league leagues%ROWTYPE;
  v_season league_seasons%ROWTYPE;
  v_draft drafts%ROWTYPE;
  v_member_count int;
  v_scheduled_members int;
  v_scheduled_weeks int;
  v_target_year int;
  v_budget int;
  v_is_mock boolean := COALESCE(p_is_mock, false);
BEGIN
  IF p_nomination_order_mode NOT IN ('user_nominated', 'by_projection', 'alphabetical') THEN
    RAISE EXCEPTION 'Invalid nomination order mode: %', p_nomination_order_mode;
  END IF;
  IF p_pick_timer_seconds IS NULL OR p_pick_timer_seconds < 5 OR p_pick_timer_seconds > 3600 THEN
    RAISE EXCEPTION 'Draft timer seconds must be between 5 and 3600.'
      USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(p_timer_expiry_behavior, 'auction_no_bid') <> 'auction_no_bid' THEN
    RAISE EXCEPTION 'Auction drafts use auction_no_bid timeout behavior.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_league
    FROM leagues
   WHERE id = p_league_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found';
  END IF;

  IF NOT v_is_mock AND v_league.status IS DISTINCT FROM 'setup'::league_status THEN
    RAISE EXCEPTION 'Auction draft can only start while league is setup';
  END IF;

  v_budget := COALESCE(p_budget_per_team, v_league.auction_budget);
  IF v_budget IS NULL OR v_budget <= 0 THEN
    RAISE EXCEPTION 'Auction budget must be a positive integer before starting a draft.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_is_mock THEN
    v_target_year := private.setup_season_year_et();
    PERFORM private.roll_setup_league_season(p_league_id, v_target_year);
  END IF;

  SELECT * INTO v_season
    FROM league_seasons
   WHERE league_id = p_league_id
     AND is_current = true
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active season for this league';
  END IF;

  IF NOT v_is_mock AND v_season.season_year < v_target_year THEN
    RAISE EXCEPTION 'This season has ended. Check the league’s results before starting a new season.';
  END IF;

  IF NOT v_is_mock AND EXISTS (
    SELECT 1
      FROM drafts
     WHERE league_id = p_league_id
       AND league_season_id = v_season.id
       AND draft_type = 'auction'
       AND is_mock = false
       AND status <> 'cancelled'::draft_status
  ) THEN
    RAISE EXCEPTION 'A draft already exists for this league season';
  END IF;

  SELECT count(*) INTO v_member_count
    FROM league_members
   WHERE league_id = p_league_id;
  IF v_member_count < 2 THEN
    RAISE EXCEPTION 'Need at least 2 managers to start a draft';
  END IF;

  IF NOT v_is_mock THEN
    PERFORM private.league_playoff_round_plan(v_league.id, v_member_count);

    -- A join may have committed before the invite guard was installed.
    -- A one-week odd league legitimately has one team on a bye.
    SELECT count(DISTINCT m.week_number), count(DISTINCT team.id)
      INTO v_scheduled_weeks, v_scheduled_members
      FROM matchups m CROSS JOIN LATERAL (VALUES (m.home_member_id), (m.away_member_id)) team(id)
     WHERE m.league_season_id = v_season.id AND m.matchup_type = 'regular_season' AND NOT m.is_voided;
    IF v_scheduled_weeks > 0 AND v_scheduled_members < v_member_count
       AND NOT (v_scheduled_weeks = 1 AND v_member_count % 2 = 1 AND v_scheduled_members = v_member_count - 1) THEN
      BEGIN
        PERFORM private.assert_schedule_not_started(v_season.id);
      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        RAISE EXCEPTION 'A team is missing from the locked schedule. Start the auction next season.';
      END;
      PERFORM public.replace_regular_season_matchups_atomic(p_league_id, v_season.id, true);
    END IF;
  END IF;

  INSERT INTO drafts (
    league_id,
    league_season_id,
    draft_type,
    status,
    budget_per_team,
    started_at,
    current_nomination_order,
    nomination_order_mode,
    is_mock,
    pick_timer_seconds,
    timer_expiry_behavior
  )
  VALUES (
    p_league_id,
    v_season.id,
    'auction',
    'in_progress',
    v_budget,
    now(),
    1,
    p_nomination_order_mode,
    v_is_mock,
    p_pick_timer_seconds,
    'auction_no_bid'
  )
  RETURNING * INTO v_draft;

  INSERT INTO draft_orders (draft_id, member_id, position)
  SELECT v_draft.id, lm.id, row_number() OVER (ORDER BY lm.joined_at ASC, lm.id ASC)::int
    FROM league_members lm
   WHERE lm.league_id = p_league_id
   ORDER BY lm.joined_at ASC, lm.id ASC;

  INSERT INTO draft_budgets (draft_id, member_id, initial_budget, remaining)
  SELECT v_draft.id, lm.id, v_budget, v_budget
    FROM league_members lm
   WHERE lm.league_id = p_league_id
   ORDER BY lm.joined_at ASC, lm.id ASC;

  IF NOT v_is_mock THEN
    UPDATE leagues
       SET status = 'drafting'
     WHERE id = p_league_id;
  END IF;

  RETURN v_draft;
END;
$$;

COMMIT;
