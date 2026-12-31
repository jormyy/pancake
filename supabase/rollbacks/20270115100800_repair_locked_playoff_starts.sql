BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

-- Restoring the old generators would lose reserved dates and could strand a
-- championship again. A populated repair needs a reviewed forward migration,
-- never a reversal of matchup dates or results.
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.playoff_round_moves) THEN
    RAISE EXCEPTION 'Playoff dates were reserved. Preserve them in a separate forward migration.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.generate_playoff_round(p_league_id uuid,p_season_id uuid,p_round int)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE v_season league_seasons%ROWTYPE; v_order bigint[]; v_seeds uuid[]; v_slots uuid[]; v_next uuid[];
  v_round int; v_pair int; v_index int; v_home uuid; v_away uuid; v_winner uuid;
  v_start int; v_end int; v_type matchup_type; v_inserted int:=0; v_rows int;
BEGIN
  SELECT * INTO v_season FROM league_seasons WHERE id=p_season_id AND league_id=p_league_id;
  v_seeds:=COALESCE(v_season.playoff_bracket_seed_ids,v_season.playoff_seed_member_ids);
  IF v_seeds IS NULL THEN
    RAISE EXCEPTION 'Original playoff seed order is missing. Existing results are unchanged.';
  END IF;
  IF p_round<1 OR p_round>cardinality(v_season.playoff_round_weeks) THEN
    RAISE EXCEPTION 'Requested playoff round is outside the saved elimination plan.' USING ERRCODE='22023';
  END IF;
  v_order:=private.playoff_seed_order(power(2::numeric,cardinality(v_season.playoff_round_weeks))::bigint);
  v_slots:=array_fill(NULL::uuid,ARRAY[cardinality(v_order)]);
  FOR v_index IN 1..cardinality(v_order) LOOP
    IF v_order[v_index]<=cardinality(v_seeds) THEN
      v_slots[v_index]:=v_seeds[v_order[v_index]::int];
    END IF;
  END LOOP;
  FOR v_round IN 1..p_round-1 LOOP
    v_next:='{}';
    FOR v_pair IN 1..cardinality(v_slots)/2 LOOP
      v_home:=v_slots[v_pair*2-1]; v_away:=v_slots[v_pair*2];
      IF v_home IS NULL OR v_away IS NULL THEN
        v_winner:=COALESCE(v_home,v_away);
      ELSE
        SELECT winner_member_id INTO v_winner FROM matchups WHERE league_season_id=p_season_id
          AND playoff_round=v_round AND playoff_position=v_pair AND is_finalized AND winner_member_id IS NOT NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'Playoff round % is not yet finalized.',v_round; END IF;
      END IF;
      v_next:=array_append(v_next,v_winner);
    END LOOP;
    v_slots:=v_next;
  END LOOP;
  v_start:=v_season.playoff_start_week+COALESCE((SELECT sum(length) FROM unnest(v_season.playoff_round_weeks[1:p_round-1]) length),0);
  v_end:=v_start+v_season.playoff_round_weeks[p_round]-1;
  PERFORM private.assert_playoff_window(v_season.season_year,v_start,v_season.playoff_round_weeks[p_round:cardinality(v_season.playoff_round_weeks)]);
  v_type:=CASE cardinality(v_season.playoff_round_weeks)-p_round WHEN 0 THEN 'playoff_final'::matchup_type
    WHEN 1 THEN 'playoff_semifinal'::matchup_type ELSE 'playoff_quarterfinal'::matchup_type END;
  FOR v_pair IN 1..cardinality(v_slots)/2 LOOP
    IF v_slots[v_pair*2-1] IS NOT NULL AND v_slots[v_pair*2] IS NOT NULL THEN
      INSERT INTO matchups(league_id,league_season_id,week_number,end_week_number,matchup_type,
        home_member_id,away_member_id,playoff_round,playoff_position)
      VALUES(p_league_id,p_season_id,v_start,v_end,v_type,v_slots[v_pair*2-1],v_slots[v_pair*2],p_round,v_pair)
      ON CONFLICT (league_id,league_season_id,week_number,home_member_id,away_member_id) DO NOTHING;
      GET DIAGNOSTICS v_rows=ROW_COUNT;
      v_inserted:=v_inserted+v_rows;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('inserted',v_inserted,'skipped',v_inserted=0,'round',p_round);
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_playoff_bracket_atomic(
  p_league_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_season_id uuid;
  v_season_year int;
  v_playoff_start_week int;
  v_skipped_weeks int[];
  v_member_count int;
  v_playoff_size int;
  v_numbered_rounds boolean;
  v_rounds int[];
  v_league public.leagues%ROWTYPE;
  v_seed_ids uuid[];
  v_inserted_count int := 0;
  v_seed int;
  v_size int;
  v_type public.matchup_type;
BEGIN
  SELECT * INTO v_league FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  SELECT id, season_year, COALESCE(playoff_start_week, v_league.playoff_start_week), skipped_weeks
    INTO v_season_id, v_season_year, v_playoff_start_week, v_skipped_weeks
    FROM public.league_seasons WHERE league_id = p_league_id AND is_current FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current league season not found for playoff generation.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(v_season_id::text));

  PERFORM 1
    FROM public.matchups AS matchup
   WHERE matchup.league_season_id = v_season_id
     AND matchup.matchup_type <> 'regular_season'
   FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object('inserted', 0, 'skipped', true);
  END IF;

  PERFORM 1
    FROM public.matchups AS matchup
   WHERE matchup.league_season_id = v_season_id
     AND matchup.matchup_type = 'regular_season'::public.matchup_type
     AND matchup.week_number < v_playoff_start_week
     AND matchup.is_finalized = false AND NOT matchup.is_voided
   FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'Regular season matchups must be finalized before generating playoffs.';
  END IF;

  PERFORM 1
    FROM public.matchups AS matchup
   WHERE matchup.league_season_id = v_season_id
     AND matchup.matchup_type = 'regular_season'::public.matchup_type
     AND matchup.week_number < v_playoff_start_week
     AND matchup.is_finalized = true AND NOT matchup.is_voided
   FOR UPDATE;

  IF NOT FOUND AND EXISTS (
    SELECT 1 FROM generate_series(1, v_playoff_start_week - 1) AS week
     WHERE NOT (week = ANY(v_skipped_weeks))
  ) THEN
    RAISE EXCEPTION 'Generate the regular season schedule and finish the games before creating the playoff bracket.'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*)
    INTO v_member_count
    FROM public.league_members AS member
   WHERE member.league_id = p_league_id;

  IF v_member_count < COALESCE(v_league.playoff_entrants, 2) THEN
    RAISE EXCEPTION 'Not enough teams to seed playoffs (need %).', COALESCE(v_league.playoff_entrants, 2);
  END IF;

  v_playoff_size := LEAST(v_member_count, COALESCE(v_league.playoff_entrants, CASE WHEN v_member_count >= 10 THEN 6 ELSE 4 END));
  -- The legacy seed snapshot only accepts fields of four or six.
  v_numbered_rounds := v_league.playoff_entrants IS NOT NULL OR v_playoff_size < 4;
  v_rounds := private.league_playoff_round_plan(v_league.id, v_member_count);
  IF v_league.playoff_entrants IS NULL AND v_playoff_size = 2 THEN
    -- Keep the entire scheduled window for the championship when there is no semifinal.
    v_rounds := ARRAY[v_rounds[1] + v_rounds[2]];
  END IF;
  PERFORM private.assert_playoff_window(v_season_year, v_playoff_start_week, v_rounds, v_league.playoff_entrants IS NOT NULL);
  UPDATE public.league_seasons
     SET playoff_start_week = v_playoff_start_week, playoff_round_weeks = v_rounds
   WHERE id = v_season_id;

  SELECT array_agg(seed.member_id ORDER BY seed.seed_rank)
    INTO v_seed_ids
    FROM private.playoff_seed_rankings(p_league_id, v_season_id, v_playoff_start_week) AS seed;

  UPDATE public.league_seasons
     SET playoff_seed_member_ids = CASE WHEN v_playoff_size IN (4,6) THEN v_seed_ids[1:v_playoff_size] END,
         playoff_bracket_seed_ids = CASE WHEN v_numbered_rounds THEN v_seed_ids[1:v_playoff_size] END
   WHERE id = v_season_id;

  IF v_numbered_rounds THEN
    RETURN private.generate_playoff_round(p_league_id,v_season_id,1);
  END IF;

  v_size := power(2,cardinality(v_rounds))::int;
  v_type := CASE cardinality(v_rounds) WHEN 3 THEN 'playoff_quarterfinal'::public.matchup_type
    WHEN 2 THEN 'playoff_semifinal'::public.matchup_type ELSE 'playoff_final'::public.matchup_type END;
  FOR v_seed IN 1..(v_size/2) LOOP
    IF v_size+1-v_seed <= v_playoff_size THEN
      INSERT INTO public.matchups(league_id,league_season_id,week_number,end_week_number,matchup_type,home_member_id,away_member_id)
      VALUES(p_league_id,v_season_id,v_playoff_start_week,v_playoff_start_week+v_rounds[1]-1,v_type,
        v_seed_ids[v_seed],v_seed_ids[v_size+1-v_seed])
      ON CONFLICT (league_id,league_season_id,week_number,home_member_id,away_member_id) DO NOTHING;
      v_inserted_count := v_inserted_count+1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('inserted',v_inserted_count,'skipped',false);
END;
$$;

CREATE OR REPLACE FUNCTION public.advance_playoff_bracket_atomic(
  p_league_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_season_id uuid;
  v_season_year int;
  v_rounds int[];
  v_next_start int;
  v_next_end int;
  v_quarterfinal_count int;
  v_quarterfinal_week int;
  v_quarterfinal_winners uuid[];
  v_quarterfinals_ready boolean;
  v_semifinal_count int;
  v_semifinal_week int;
  v_semifinal_winners uuid[];
  v_semifinals_ready boolean;
  v_seed_ids uuid[];
  v_branches uuid[];
  v_seed int;
  v_byes int;
  v_winner uuid;
  v_inserted_count int := 0;
  v_current_round int;
BEGIN
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR UPDATE;
  SELECT id, season_year, playoff_round_weeks, playoff_seed_member_ids INTO v_season_id, v_season_year, v_rounds, v_seed_ids
    FROM public.league_seasons WHERE league_id = p_league_id AND is_current FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current league season not found for playoff advancement.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('playoff-bracket'), hashtext(v_season_id::text));

  PERFORM 1
    FROM public.matchups AS matchup
   WHERE matchup.league_season_id = v_season_id
     AND matchup.matchup_type = 'playoff_final'::public.matchup_type
   FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object('inserted', 0, 'skipped', true);
  END IF;

  SELECT max(playoff_round) INTO v_current_round FROM matchups WHERE league_season_id=v_season_id;
  IF v_current_round IS NOT NULL THEN
    RETURN private.generate_playoff_round(p_league_id,v_season_id,v_current_round+1);
  END IF;

  SELECT count(*), min(week_number), array_agg(winner_member_id ORDER BY created_at, id), bool_and(is_finalized AND winner_member_id IS NOT NULL)
    INTO v_quarterfinal_count, v_quarterfinal_week, v_quarterfinal_winners, v_quarterfinals_ready
    FROM (
      SELECT *
        FROM public.matchups AS matchup
       WHERE matchup.league_season_id = v_season_id
         AND matchup.matchup_type = 'playoff_quarterfinal'::public.matchup_type
       ORDER BY matchup.created_at, matchup.id
       FOR UPDATE
    ) AS quarterfinals;

  PERFORM 1
    FROM public.matchups AS matchup
   WHERE matchup.league_season_id = v_season_id
     AND matchup.matchup_type = 'playoff_semifinal'::public.matchup_type
   FOR UPDATE;

  IF v_quarterfinal_count > 0 AND NOT FOUND THEN
    IF v_quarterfinals_ready IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Quarterfinals are not yet finalized.';
    END IF;

    PERFORM 1
      FROM public.matchups AS matchup
     WHERE matchup.league_season_id = v_season_id
       AND matchup.matchup_type = 'regular_season'::public.matchup_type
       AND matchup.week_number < v_quarterfinal_week
       AND matchup.is_finalized = true
     FOR UPDATE;

    IF v_seed_ids IS NULL THEN
      RAISE EXCEPTION 'Original playoff seed order is missing. Semifinals cannot be generated until verified original seeds are restored. Existing results are unchanged.';
    END IF;

    v_branches := array_fill(NULL::uuid,ARRAY[4]);
    v_byes := 8-cardinality(v_seed_ids);
    FOR v_seed IN 1..4 LOOP
      IF v_seed<=v_byes THEN
        v_branches[v_seed] := v_seed_ids[v_seed];
      ELSE
        SELECT winner_member_id INTO v_winner FROM public.matchups
          WHERE league_season_id=v_season_id AND matchup_type='playoff_quarterfinal'
            AND home_member_id=v_seed_ids[v_seed];
        v_branches[v_seed] := v_winner;
      END IF;
    END LOOP;

    SELECT max(COALESCE(end_week_number, week_number)) + 1 INTO v_next_start
      FROM public.matchups WHERE league_season_id = v_season_id AND matchup_type = 'playoff_quarterfinal';
    v_next_end := v_next_start + COALESCE(v_rounds[2], 1) - 1;
    PERFORM private.assert_playoff_window(v_season_year, v_next_start, ARRAY[COALESCE(v_rounds[2], 1), COALESCE(v_rounds[3], 1)]);

    WITH inserted AS (
      INSERT INTO public.matchups (
        league_id,
        league_season_id,
        week_number,
        end_week_number,
        matchup_type,
        home_member_id,
        away_member_id
      )
      VALUES
        (p_league_id, v_season_id, v_next_start, v_next_end, 'playoff_semifinal'::public.matchup_type, v_branches[1], v_branches[4]),
        (p_league_id, v_season_id, v_next_start, v_next_end, 'playoff_semifinal'::public.matchup_type, v_branches[2], v_branches[3])
      ON CONFLICT (league_id, league_season_id, week_number, home_member_id, away_member_id)
      DO NOTHING
      RETURNING 1
    )
    SELECT count(*) INTO v_inserted_count FROM inserted;

    RETURN jsonb_build_object('inserted', v_inserted_count, 'skipped', false);
  END IF;

  SELECT count(*), max(week_number), array_agg(winner_member_id ORDER BY created_at, id), bool_and(is_finalized AND winner_member_id IS NOT NULL)
    INTO v_semifinal_count, v_semifinal_week, v_semifinal_winners, v_semifinals_ready
    FROM (
      SELECT *
        FROM public.matchups AS matchup
       WHERE matchup.league_season_id = v_season_id
         AND matchup.matchup_type = 'playoff_semifinal'::public.matchup_type
       ORDER BY matchup.created_at, matchup.id
       FOR UPDATE
    ) AS semifinals;

  IF v_semifinal_count < (CASE WHEN cardinality(v_seed_ids)=3 THEN 1 ELSE 2 END) THEN
    RAISE EXCEPTION 'Semifinals not found.';
  END IF;

  IF v_semifinals_ready IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Semifinals are not yet finalized.';
  END IF;

  IF cardinality(v_seed_ids)=3 THEN
    v_semifinal_winners := ARRAY[v_seed_ids[1],v_semifinal_winners[1]];
  END IF;
  SELECT max(COALESCE(end_week_number, week_number)) + 1 INTO v_next_start
    FROM public.matchups WHERE league_season_id = v_season_id AND matchup_type = 'playoff_semifinal';
  v_next_end := v_next_start + COALESCE(v_rounds[cardinality(v_rounds)], 1) - 1;
  PERFORM private.assert_playoff_window(v_season_year, v_next_start, ARRAY[COALESCE(v_rounds[cardinality(v_rounds)], 1)]);

  WITH inserted AS (
    INSERT INTO public.matchups (
      league_id,
      league_season_id,
      week_number,
      end_week_number,
      matchup_type,
      home_member_id,
      away_member_id
    )
    VALUES (
      p_league_id,
      v_season_id,
      v_next_start,
      v_next_end,
      'playoff_final'::public.matchup_type,
      v_semifinal_winners[1],
      v_semifinal_winners[2]
    )
    ON CONFLICT (league_id, league_season_id, week_number, home_member_id, away_member_id)
    DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted_count FROM inserted;

  RETURN jsonb_build_object('inserted', v_inserted_count, 'skipped', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_league_schedule(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH context AS MATERIALIZED (
    SELECT public.view_context(p_league_id, p_member_id, p_params - ARRAY['weekNumber', 'seasonYear', 'date']) AS value
  ), settings AS (
    SELECT value,
      COALESCE(value->'season'->'skipped_weeks', '[]'::jsonb) AS skipped_weeks,
      COALESCE((value->'season'->>'playoff_start_week')::integer, (value->'league'->>'playoff_start_week')::integer) AS playoff_start,
      COALESCE((SELECT sum(weeks::integer) FROM jsonb_array_elements_text(NULLIF(value->'season'->'playoff_round_weeks', 'null')) weeks),
        CASE WHEN value->'league'->>'playoff_entrants' IS NOT NULL THEN
          (SELECT sum(weeks::integer) FROM jsonb_array_elements_text(NULLIF(value->'league'->'playoff_round_lengths', 'null')) weeks) END,
        (value->'league'->>'playoff_total_weeks')::integer,
        (SELECT CASE WHEN count(*) >= 10 THEN 3 ELSE 2 END FROM public.league_members WHERE league_id = p_league_id)) AS playoff_weeks
    FROM context
  ), matchups AS MATERIALIZED (
    SELECT m.week_number, COALESCE(m.end_week_number, m.week_number) AS end_week, m.id,
      CASE WHEN m.home_member_id = p_member_id THEN m.away_member_id ELSE m.home_member_id END AS opponent_id,
      CASE WHEN m.home_member_id = p_member_id THEN m.home_points ELSE m.away_points END AS my_points,
      CASE WHEN m.home_member_id = p_member_id THEN m.away_points ELSE m.home_points END AS opponent_points,
      m.is_finalized, m.winner_member_id
    FROM public.matchups m CROSS JOIN context
    WHERE m.league_id = p_league_id AND m.league_season_id = (context.value->>'seasonId')::uuid
      AND NOT m.is_voided AND p_member_id IN (m.home_member_id, m.away_member_id)
  ), weeks AS (
    SELECT DISTINCT ON (week.week_number) week.week_number, matchup.id AS matchup_id, member.team_name,
      (settings.value->>'today')::date BETWEEN week.week_start AND week.week_end AS is_current,
      CASE WHEN settings.skipped_weeks @> jsonb_build_array(week.week_number) THEN 'skipped'
        WHEN matchup.is_finalized THEN
          CASE WHEN matchup.winner_member_id = p_member_id THEN 'win'
            WHEN matchup.winner_member_id IS NOT NULL THEN 'loss'
            WHEN matchup.my_points > matchup.opponent_points THEN 'win'
            WHEN matchup.my_points < matchup.opponent_points THEN 'loss' ELSE 'tie' END
        WHEN matchup.id IS NULL AND week.week_number >= settings.playoff_start THEN 'playoffs'
        WHEN (settings.value->>'today')::date BETWEEN week.week_start AND week.week_end AND matchup.id IS NOT NULL THEN 'live'
        WHEN week.week_end < (settings.value->>'today')::date THEN 'pending'
        ELSE 'upcoming' END AS status,
      CASE WHEN matchup.is_finalized OR (settings.value->>'today')::date BETWEEN week.week_start AND week.week_end
        THEN matchup.my_points END AS my_points,
      CASE WHEN matchup.is_finalized OR (settings.value->>'today')::date BETWEEN week.week_start AND week.week_end
        THEN matchup.opponent_points END AS opponent_points
    FROM public.season_weeks week CROSS JOIN settings
    LEFT JOIN matchups matchup ON week.week_number BETWEEN matchup.week_number AND matchup.end_week
      AND NOT (settings.skipped_weeks @> jsonb_build_array(week.week_number))
    LEFT JOIN public.league_members member ON member.id = matchup.opponent_id
    WHERE week.season_year = (settings.value->>'seasonYear')::integer
      AND week.week_number < settings.playoff_start + settings.playoff_weeks
    ORDER BY week.week_number, matchup.week_number DESC, matchup.id
  )
  SELECT jsonb_build_object('context', jsonb_build_object(
      'leagueId', value->'leagueId', 'memberId', value->'memberId', 'seasonId', value->'seasonId',
      'seasonYear', value->'seasonYear', 'weekNumber', value->'weekNumber', 'today', value->'today',
      'pendingIncomingExpiries', value->'pendingIncomingExpiries', 'tradeCountAt', value->'tradeCountAt',
      'pendingIncomingCount', value->'pendingIncomingCount', 'version', (SELECT version::text FROM public.league_versions WHERE league_id = p_league_id), 'stale', false, 'league', jsonb_build_object('timezone', value->'league'->'timezone')),
    'schedule', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekNumber', week_number, 'matchupId', matchup_id,
      'opponentTeamName', team_name, 'isCurrent', is_current, 'status', status,
      'myPoints', my_points, 'opponentPoints', opponent_points) ORDER BY week_number) FROM weeks), '[]'::jsonb))
  FROM context;
$$;

DROP FUNCTION private.playoff_round_start(uuid,int,int);
DELETE FROM private.retention_status WHERE relation_name = 'private.playoff_round_moves';
DELETE FROM private.retention_rules WHERE relation_name = 'private.playoff_round_moves';
DROP TABLE private.playoff_round_moves;
COMMIT;
