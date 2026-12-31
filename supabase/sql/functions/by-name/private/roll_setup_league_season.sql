-- Canonical SQL source for private.roll_setup_league_season.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.roll_setup_league_season(p_league_id uuid, p_target_year int)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_season public.league_seasons%ROWTYPE;
  v_seeded boolean;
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
    -- A week-one bracket can be seeded without any games. Unlike a regular
    -- tie, even a 0-0 playoff can decide a winner, so require untouched rows.
    IF v_seeded THEN
      IF v_season.playoff_start_week IS DISTINCT FROM 1 OR cardinality(v_season.skipped_weeks) <> 0
         OR EXISTS (SELECT FROM private.score_week_certificates WHERE league_season_id = v_season.id)
         OR EXISTS (SELECT FROM private.retired_score_inputs WHERE league_season_id = v_season.id)
         OR EXISTS (
           SELECT FROM public.matchups m WHERE m.league_season_id = v_season.id AND (
             m.matchup_type = 'regular_season' OR m.week_number <> 1 OR COALESCE(m.playoff_round, 1) <> 1
             OR m.is_voided OR m.is_finalized OR m.finalized_at IS NOT NULL OR m.winner_member_id IS NOT NULL
             OR m.score_read_started_at IS NOT NULL OR m.home_points IS NOT NULL OR m.away_points IS NOT NULL
             OR m.home_max_possible_points IS NOT NULL OR m.away_max_possible_points IS NOT NULL
           )
         ) THEN RETURN false; END IF;
    -- The worker can certify scoreless ties on an empty regular schedule.
    ELSIF EXISTS (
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
