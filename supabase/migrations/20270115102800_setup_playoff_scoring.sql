BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE OR REPLACE FUNCTION private.score_week_is_excluded(p_season_id uuid, p_week int)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Both writers hold the league and season locks. An older worker can reach
  -- either one after a preview has been archived and the next draft started.
  SELECT p_week = ANY(s.skipped_weeks) OR s.setup_preview OR (
    s.is_current AND l.status = 'setup' AND s.playoff_round_weeks IS NOT NULL
    AND s.playoff_start_week = 1 + cardinality(s.skipped_weeks)
  )
  FROM public.league_seasons s JOIN public.leagues l ON l.id = s.league_id
  WHERE s.id = p_season_id;
$$;
REVOKE ALL ON FUNCTION private.score_week_is_excluded(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_score_points_atomic(
  p_league_id uuid,
  p_league_season_id uuid,
  p_week_number int,
  p_matchups jsonb
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requested int;
  v_distinct int;
  v_locked int;
  v_updated int;
  v_input_token jsonb;
BEGIN
  IF p_matchups IS NULL OR jsonb_typeof(p_matchups) <> 'array' THEN
    RAISE EXCEPTION 'p_matchups must be a JSON array.' USING ERRCODE = '22023';
  END IF;
  SELECT count(*), count(DISTINCT id) INTO v_requested, v_distinct
    FROM jsonb_to_recordset(p_matchups) AS requested(id uuid);
  IF v_requested = 0 THEN RETURN 0; END IF;
  IF v_requested <> v_distinct THEN
    RAISE EXCEPTION 'p_matchups contains duplicate or missing matchup ids.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  PERFORM 1 FROM public.league_seasons WHERE id = p_league_season_id AND league_id = p_league_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'League season not found.' USING ERRCODE = '22023'; END IF;
  IF private.score_week_is_excluded(p_league_season_id, p_week_number) THEN RETURN 0; END IF;
  IF EXISTS(SELECT 1 FROM private.retired_score_inputs WHERE league_season_id = p_league_season_id) THEN
    RAISE EXCEPTION 'Historical score inputs have been retired. Existing results are preserved.' USING ERRCODE = '55000';
  END IF;
  PERFORM private.assert_score_game_identity(p_league_season_id,p_week_number);
  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(p_league_season_id::text));

  WITH locked AS (
    SELECT matchup.id FROM public.matchups AS matchup
    JOIN jsonb_to_recordset(p_matchups) AS requested(id uuid) ON requested.id = matchup.id
    WHERE matchup.league_id = p_league_id AND matchup.league_season_id = p_league_season_id
      AND matchup.week_number = p_week_number
    ORDER BY matchup.id FOR UPDATE OF matchup
  ) SELECT count(*) INTO v_locked FROM locked;
  IF v_locked <> v_requested THEN
    RAISE EXCEPTION 'p_matchups contains rows outside the target league season week.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_matchups) item WHERE item ? 'input_token') THEN
    v_input_token := p_matchups->0->'input_token';
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_matchups) item WHERE item->'input_token' IS DISTINCT FROM v_input_token)
      OR NOT private.lock_current_score_inputs(p_league_season_id, p_week_number, v_input_token) THEN
      RAISE EXCEPTION 'Score inputs changed or were not certified. Retry scoring.' USING ERRCODE = 'PT409';
    END IF;
  END IF;

  UPDATE public.matchups AS matchup SET home_points = requested.home_points, away_points = requested.away_points
    FROM jsonb_to_recordset(p_matchups) AS requested(id uuid, home_points numeric, away_points numeric)
    WHERE matchup.id = requested.id
      AND NOT private.playoff_matchup_is_consumed(matchup.id)
      AND (matchup.matchup_type = 'regular_season' OR matchup.is_finalized IS NOT TRUE)
      AND (matchup.home_points IS DISTINCT FROM requested.home_points OR matchup.away_points IS DISTINCT FROM requested.away_points);
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_score_week_atomic(
  p_league_id uuid,
  p_league_season_id uuid,
  p_week_number int,
  p_matchups jsonb,
  p_standings jsonb,
  p_finalized_at timestamptz DEFAULT now(),
  p_reconciliation_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requested_count int;
  v_distinct_count int;
  v_locked_count int;
  v_notifications jsonb := '[]'::jsonb;
  v_input_token jsonb;
BEGIN
  IF p_matchups IS NULL OR jsonb_typeof(p_matchups) <> 'array' THEN
    RAISE EXCEPTION 'p_matchups must be a JSON array.'
      USING ERRCODE = '22023';
  END IF;

  IF p_standings IS NULL OR jsonb_typeof(p_standings) <> 'array' THEN
    RAISE EXCEPTION 'p_standings must be a JSON array.'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*), count(DISTINCT requested.id)
    INTO v_requested_count, v_distinct_count
    FROM jsonb_to_recordset(p_matchups) AS requested(
      id uuid,
      winner_member_id uuid,
      home_max_possible_points numeric,
      away_max_possible_points numeric
    );

  IF v_requested_count = 0 THEN
    RETURN v_notifications;
  END IF;

  IF v_distinct_count <> v_requested_count THEN
    RAISE EXCEPTION 'p_matchups contains duplicate matchup ids.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  PERFORM 1 FROM public.league_seasons WHERE id = p_league_season_id AND league_id = p_league_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'League season not found.' USING ERRCODE = '22023'; END IF;
  IF private.score_week_is_excluded(p_league_season_id, p_week_number) THEN RETURN '[]'::jsonb; END IF;
  IF EXISTS(SELECT 1 FROM private.retired_score_inputs WHERE league_season_id = p_league_season_id) THEN
    RAISE EXCEPTION 'Historical score inputs have been retired. Existing results are preserved.' USING ERRCODE = '55000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(p_league_season_id::text));

  v_input_token := p_matchups->0->'input_token';
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_matchups) item WHERE item->'input_token' IS DISTINCT FROM v_input_token)
      OR NOT private.lock_current_score_inputs(p_league_season_id, p_week_number, v_input_token) THEN
    RAISE EXCEPTION 'Score inputs changed or were not certified. Retry scoring.' USING ERRCODE = 'PT409';
  END IF;

  WITH requested AS (
    SELECT *
      FROM jsonb_to_recordset(p_matchups) AS requested(
        id uuid,
        winner_member_id uuid,
        home_points numeric,
        away_points numeric,
        home_max_possible_points numeric,
        away_max_possible_points numeric,
        score_read_started_at timestamptz
      )
  ),
  locked AS (
    SELECT
      matchup.*,
      requested.winner_member_id AS requested_winner_member_id,
      requested.home_points AS requested_home_points,
      requested.away_points AS requested_away_points,
      requested.home_max_possible_points AS requested_home_max_possible_points,
      requested.away_max_possible_points AS requested_away_max_possible_points,
      requested.score_read_started_at AS requested_score_read_started_at
    FROM public.matchups AS matchup
    JOIN requested
      ON requested.id = matchup.id
    WHERE matchup.league_id = p_league_id
      AND matchup.league_season_id = p_league_season_id
      AND matchup.week_number = p_week_number
    FOR UPDATE
  )
  SELECT count(*)
    INTO v_locked_count
    FROM locked;

  IF v_locked_count <> v_requested_count THEN
    RAISE EXCEPTION 'p_matchups contains rows outside the target league season week.'
      USING ERRCODE = '22023';
  END IF;

  WITH requested AS (
    SELECT *
      FROM jsonb_to_recordset(p_matchups) AS requested(
        id uuid,
        winner_member_id uuid,
        home_points numeric,
        away_points numeric,
        home_max_possible_points numeric,
        away_max_possible_points numeric,
        score_read_started_at timestamptz
      )
  ),
  locked AS (
    SELECT
      matchup.*,
      requested.winner_member_id AS requested_winner_member_id,
      requested.home_points AS requested_home_points,
      requested.away_points AS requested_away_points,
      requested.home_max_possible_points AS requested_home_max_possible_points,
      requested.away_max_possible_points AS requested_away_max_possible_points,
      requested.score_read_started_at AS requested_score_read_started_at
    FROM public.matchups AS matchup
    JOIN requested
      ON requested.id = matchup.id
    WHERE matchup.league_id = p_league_id
      AND matchup.league_season_id = p_league_season_id
      AND matchup.week_number = p_week_number
    FOR UPDATE
  ),
  updated AS (
    UPDATE public.matchups AS matchup
       SET winner_member_id = locked.requested_winner_member_id,
           home_points = COALESCE(locked.requested_home_points, locked.home_points),
           away_points = COALESCE(locked.requested_away_points, locked.away_points),
           home_max_possible_points = locked.requested_home_max_possible_points,
           away_max_possible_points = locked.requested_away_max_possible_points,
           is_finalized = true,
           score_read_started_at = COALESCE(locked.requested_score_read_started_at, p_finalized_at),
           finalized_at = CASE
             WHEN locked.is_finalized IS FALSE THEN p_finalized_at
             WHEN locked.matchup_type IN (
               'playoff_quarterfinal'::matchup_type,
               'playoff_semifinal'::matchup_type,
               'playoff_final'::matchup_type
             ) AND (locked.winner_member_id IS DISTINCT FROM locked.requested_winner_member_id
               OR locked.home_max_possible_points IS DISTINCT FROM locked.requested_home_max_possible_points
               OR locked.away_max_possible_points IS DISTINCT FROM locked.requested_away_max_possible_points) THEN p_reconciliation_at
             ELSE matchup.finalized_at
           END
      FROM locked
     WHERE matchup.id = locked.id
       AND NOT private.playoff_matchup_is_consumed(locked.id)
       AND (locked.is_finalized IS DISTINCT FROM true
         OR (locked.winner_member_id, locked.home_points, locked.away_points,
             locked.home_max_possible_points, locked.away_max_possible_points)
           IS DISTINCT FROM
            (locked.requested_winner_member_id,
             COALESCE(locked.requested_home_points, locked.home_points),
             COALESCE(locked.requested_away_points, locked.away_points),
             locked.requested_home_max_possible_points, locked.requested_away_max_possible_points))
     RETURNING
       matchup.id,
       locked.is_finalized AS was_finalized,
       matchup.home_member_id,
       matchup.away_member_id,
       matchup.home_points,
       matchup.away_points,
       matchup.winner_member_id
  ),
  notification_rows AS (
    SELECT *
      FROM updated
     WHERE was_finalized IS FALSE
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'home_member_id', home_member_id,
        'away_member_id', away_member_id,
        'home_points', home_points,
        'away_points', away_points,
        'winner_member_id', winner_member_id
      )
      ORDER BY id
    ),
    '[]'::jsonb
  )
    INTO v_notifications
    FROM notification_rows;


  INSERT INTO public.notification_outbox(dedupe_key,member_id,event_type,title,body,data,category)
  SELECT 'matchup:'||result.id||':final:'||recipient.member_id,
    recipient.member_id,'matchup_final',
    CASE WHEN COALESCE(matchup.end_week_number,p_week_number)=p_week_number
      THEN 'Week '||p_week_number ELSE 'Weeks '||p_week_number||'–'||matchup.end_week_number END||' Final',
    CASE WHEN result.winner_member_id IS NULL THEN 'You tied '
      WHEN result.winner_member_id=recipient.member_id THEN 'You won '
      ELSE 'You lost ' END
      ||round(COALESCE(recipient.points,0),2)::text||'–'||round(COALESCE(recipient.opponent_points,0),2)::text
      ||CASE WHEN result.winner_member_id=recipient.member_id THEN '! 🏆' ELSE '.' END,
    jsonb_build_object('type','matchup_final','leagueId',p_league_id,'leagueSeasonId',p_league_season_id,
      'matchupId',result.id,'weekNumber',p_week_number,'endWeekNumber',COALESCE(matchup.end_week_number,p_week_number)),
    'activity'
  FROM jsonb_to_recordset(v_notifications) result(id uuid,home_member_id uuid,away_member_id uuid,
    home_points numeric,away_points numeric,winner_member_id uuid)
  JOIN public.matchups matchup ON matchup.id=result.id
  CROSS JOIN LATERAL (VALUES(result.home_member_id,result.home_points,result.away_points),
    (result.away_member_id,result.away_points,result.home_points)) recipient(member_id,points,opponent_points)
  ON CONFLICT(dedupe_key) DO NOTHING;

  INSERT INTO public.standings (
    league_id,
    league_season_id,
    member_id,
    week_number,
    created_at,
    wins,
    losses,
    ties,
    points_for,
    points_against,
    max_possible_points
  )
  SELECT
    p_league_id,
    p_league_season_id,
    standing.member_id,
    p_week_number,
    COALESCE(standing.created_at, p_finalized_at),
    standing.wins,
    standing.losses,
    standing.ties,
    standing.points_for,
    standing.points_against,
    standing.max_possible_points
  FROM jsonb_to_recordset(p_standings) AS standing(
    member_id uuid,
    created_at timestamptz,
    wins int,
    losses int,
    ties int,
    points_for numeric,
    points_against numeric,
    max_possible_points numeric
  )
  ON CONFLICT (league_id, league_season_id, member_id, week_number)
  DO UPDATE SET
    created_at = EXCLUDED.created_at,
    wins = EXCLUDED.wins,
    losses = EXCLUDED.losses,
    ties = EXCLUDED.ties,
    points_for = EXCLUDED.points_for,
    points_against = EXCLUDED.points_against,
    max_possible_points = EXCLUDED.max_possible_points
  WHERE (standings.wins, standings.losses, standings.ties,
         standings.points_for, standings.points_against, standings.max_possible_points)
    IS DISTINCT FROM
        (EXCLUDED.wins, EXCLUDED.losses, EXCLUDED.ties,
         EXCLUDED.points_for, EXCLUDED.points_against, EXCLUDED.max_possible_points);

  IF EXISTS (SELECT 1 FROM public.league_seasons WHERE id=p_league_season_id AND cardinality(skipped_weeks)>0) THEN
    PERFORM private.rebuild_regular_standings(p_league_id,p_league_season_id);
  END IF;

  INSERT INTO private.score_week_certificates(league_season_id, week_number, input_token)
    VALUES(p_league_season_id, p_week_number, private.score_input_token(p_league_season_id, p_week_number))
    ON CONFLICT(league_season_id, week_number) DO UPDATE SET input_token = EXCLUDED.input_token
    WHERE score_week_certificates.input_token IS DISTINCT FROM EXCLUDED.input_token;

  RETURN '[]'::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION private.roll_setup_league_season(p_league_id uuid, p_target_year int)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_season public.league_seasons%ROWTYPE;
  v_seeded boolean;
  v_empty_final uuid;
  v_revisions jsonb;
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
  v_seeded := v_season.playoff_seed_member_ids IS NOT NULL OR v_season.playoff_bracket_seed_ids IS NOT NULL;
  IF EXISTS (SELECT FROM public.league_seasons WHERE league_id = p_league_id AND id <> v_season.id AND NOT setup_preview)
     OR EXISTS (SELECT FROM public.drafts WHERE league_season_id = v_season.id AND NOT is_mock)
     OR EXISTS (SELECT FROM public.roster_players WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.roster_transactions WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.weekly_lineups WHERE league_season_id = v_season.id)
     OR EXISTS (SELECT FROM public.waiver_claims WHERE league_season_id = v_season.id AND status = 'pending')
     OR EXISTS (SELECT FROM public.waiver_wire_log WHERE league_season_id = v_season.id AND cleared_at IS NULL)
     OR EXISTS (SELECT FROM public.draft_picks WHERE league_id = p_league_id AND (is_used OR used_at IS NOT NULL OR rookie_draft_id IS NOT NULL))
     OR EXISTS (SELECT FROM public.standings WHERE league_season_id = v_season.id
                 AND (v_seeded OR wins <> 0 OR losses <> 0 OR points_for <> 0 OR points_against <> 0 OR max_possible_points <> 0)) THEN
    RETURN false;
  END IF;

  PERFORM 1 FROM public.matchups WHERE league_season_id = v_season.id FOR UPDATE;
  IF FOUND THEN
    IF v_seeded THEN
      -- Only explicit breaks can put a preview after week one. A missing
      -- schedule or a later round is not evidence of an unplayed season.
      IF v_season.playoff_start_week IS DISTINCT FROM 1 + cardinality(v_season.skipped_weeks)
         OR EXISTS (SELECT FROM unnest(v_season.skipped_weeks) WITH ORDINALITY skipped(week, n)
                     WHERE week IS DISTINCT FROM n)
         OR EXISTS (SELECT FROM private.retired_score_inputs WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.lineup_player_pins WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
           m.matchup_type = 'regular_season' OR m.week_number <> v_season.playoff_start_week
           OR COALESCE(m.playoff_round, 1) <> 1 OR m.is_voided
         )) THEN RETURN false; END IF;

      IF EXISTS (SELECT FROM private.score_week_certificates WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
           m.is_finalized OR m.finalized_at IS NOT NULL OR m.winner_member_id IS NOT NULL
           OR m.score_read_started_at IS NOT NULL OR m.home_points IS NOT NULL OR m.away_points IS NOT NULL
           OR m.home_max_possible_points IS NOT NULL OR m.away_max_possible_points IS NOT NULL
         )) THEN
        -- A zero alone can be a real tiebreak. Require the complete empty-worker
        -- trace: two priorities and one pairing; insert, live totals, then final;
        -- no lineup edits even if the rows have since disappeared. Calendar and
        -- NBA revisions can change independently of play in this league.
        IF (SELECT count(*) FROM public.league_members WHERE league_id = p_league_id) <> 2
           OR (SELECT count(*) FROM public.waiver_priorities WHERE league_season_id = v_season.id) <> 2
           OR (SELECT count(*) FROM public.matchups WHERE league_season_id = v_season.id) <> 1
           OR (SELECT count(*) FROM private.score_week_certificates WHERE league_season_id = v_season.id) <> 1
           OR EXISTS (SELECT FROM public.waiver_claims WHERE league_season_id = v_season.id)
           OR EXISTS (SELECT FROM public.waiver_wire_log WHERE league_season_id = v_season.id)
           OR EXISTS (SELECT FROM public.trades WHERE league_id = p_league_id)
           OR EXISTS (SELECT FROM public.draft_pick_swaps WHERE league_id = p_league_id)
           OR EXISTS (SELECT FROM public.draft_picks WHERE league_id = p_league_id AND current_owner_id <> original_owner_id)
           OR EXISTS (SELECT FROM private.score_input_revisions WHERE scope LIKE 'lineup:' || v_season.id || ':%'
                       AND revision <> 0) THEN RETURN false; END IF;

        SELECT m.id, jsonb_build_object('season:' || v_season.id, '3', 'result:' || v_season.id || ':' || m.week_number, '3')
          || (SELECT jsonb_object_agg('lineup:' || v_season.id || ':' || w, '0'::text)
                FROM generate_series(m.week_number, m.end_week_number) w)
          INTO v_empty_final, v_revisions
          FROM public.matchups m
         WHERE m.league_season_id = v_season.id AND m.matchup_type = 'playoff_final'
           AND m.playoff_round = 1 AND m.playoff_position = 1 AND m.is_finalized
           AND v_season.playoff_seed_member_ids IS NULL
           AND v_season.playoff_bracket_seed_ids = ARRAY[m.home_member_id, m.away_member_id]
           AND v_season.playoff_round_weeks = ARRAY[m.end_week_number - m.week_number + 1]
           AND (SELECT count(*) FROM public.season_weeks WHERE season_year = v_season.season_year
                 AND week_number BETWEEN m.week_number AND m.end_week_number) = v_season.playoff_round_weeks[1]
           AND m.winner_member_id = m.home_member_id AND m.finalized_at IS NOT NULL AND m.score_read_started_at IS NOT NULL
           AND m.home_points = 0 AND m.away_points = 0 AND m.home_max_possible_points = 0 AND m.away_max_possible_points = 0;
        IF NOT FOUND OR NOT EXISTS (
          SELECT FROM private.score_week_certificates c
           WHERE c.league_season_id = v_season.id AND c.week_number = v_season.playoff_start_week
             AND c.input_token @> v_revisions AND private.score_input_token(v_season.id, c.week_number) @> v_revisions
             AND c.input_token ?& ARRAY(SELECT scope FROM private.score_input_keys(v_season.id, c.week_number))
             AND NOT EXISTS (SELECT FROM jsonb_object_keys(c.input_token) k WHERE k LIKE 'player:%')
        ) THEN RETURN false; END IF;

        -- Keep the original winner, scores, timestamps and certificate for audit,
        -- but exclude the proven preview from History's list of championships.
        UPDATE public.matchups SET is_voided = true WHERE id = v_empty_final;
      END IF;
    -- The worker can certify scoreless ties on an empty regular schedule.
    ELSIF EXISTS (
      SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
        m.matchup_type <> 'regular_season' OR m.winner_member_id IS NOT NULL
        OR COALESCE(m.home_points,0) <> 0 OR COALESCE(m.away_points,0) <> 0
        OR COALESCE(m.home_max_possible_points,0) <> 0 OR COALESCE(m.away_max_possible_points,0) <> 0
      )
    ) THEN RETURN false;
    ELSIF EXISTS (
      SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id
        AND (m.is_finalized OR m.finalized_at IS NOT NULL) AND NOT EXISTS (
          SELECT FROM private.score_week_certificates c
           WHERE c.league_season_id = m.league_season_id AND c.week_number = m.week_number
        )
    ) THEN
      -- Version 0 marks an existing schedule at the order migration. It is
      -- not sufficient alone: certificates and revision triggers came first.
      -- They did not backfill, but even deleted inputs leave revision keys.
      IF v_season.matchup_order_version <> 0 OR v_season.playoff_round_weeks IS NOT NULL
         OR EXISTS (SELECT FROM private.retired_score_inputs WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM private.score_week_certificates WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM private.score_input_revisions
                     WHERE scope = 'season:' || v_season.id
                        OR scope LIKE 'lineup:' || v_season.id || ':%'
                        OR scope LIKE 'result:' || v_season.id || ':%')
         OR EXISTS (SELECT FROM public.lineup_player_pins WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.waiver_claims WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.waiver_wire_log WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM public.trades WHERE league_id = p_league_id)
         OR EXISTS (SELECT FROM public.draft_pick_swaps WHERE league_id = p_league_id)
         OR EXISTS (SELECT FROM public.draft_picks WHERE league_id = p_league_id AND current_owner_id <> original_owner_id)
         OR EXISTS (
           SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
             m.is_voided OR m.playoff_round IS NOT NULL OR m.playoff_position IS NOT NULL
             OR m.is_finalized <> (m.finalized_at IS NOT NULL)
             OR num_nonnulls(m.home_points, m.away_points, m.home_max_possible_points, m.away_max_possible_points)
                <> CASE WHEN m.is_finalized THEN 4 ELSE 0 END
             OR (NOT m.is_finalized AND m.score_read_started_at IS NOT NULL)
           )
         ) OR EXISTS (
           SELECT FROM public.matchups WHERE league_season_id = v_season.id
            GROUP BY week_number HAVING bool_or(is_finalized) <> bool_and(is_finalized)
         ) THEN RETURN false; END IF;

      -- The old worker counted one tie per empty pairing. An incomplete
      -- snapshot or any additional result cannot be explained by the preview.
      IF EXISTS (
        WITH expected AS (
          SELECT member_id, week_number, row_number() OVER (PARTITION BY member_id ORDER BY week_number) AS ties
            FROM public.matchups m CROSS JOIN LATERAL (VALUES (m.home_member_id), (m.away_member_id)) team(member_id)
           WHERE m.league_season_id = v_season.id AND m.is_finalized
        )
        SELECT FROM expected FULL JOIN (
          SELECT member_id, week_number, ties FROM public.standings WHERE league_season_id = v_season.id
        ) saved USING (member_id, week_number)
        WHERE expected.ties IS DISTINCT FROM saved.ties
      ) THEN RETURN false; END IF;
    END IF;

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
  ELSIF v_seeded THEN
    -- Never relabel a frozen snapshot in place, even if its games are missing.
    RETURN false;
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

COMMIT;
