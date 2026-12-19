-- Regression for waiver priority shown as a team's rank from 1 to league size.
-- A 10-team league after 55 successful claims stores priorities 56..65; the
-- roster and claim screens must show ranks 1..10 without changing those values,
-- the stored waiver order, tie-breaking, or the public API's raw priority.
\set ON_ERROR_STOP on
BEGIN;
\ir ../rules-support.sql

CREATE TEMP TABLE fixture AS SELECT * FROM pg_temp.rules_fixture(10, 9619);
UPDATE public.leagues SET waiver_mode = 'rolling' WHERE id = (SELECT league_id FROM fixture);

CREATE FUNCTION pg_temp.roster_for(p_league_id uuid, p_member_id uuid, p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
  v := public.view_roster(p_league_id, p_member_id);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v;
END $$;

CREATE FUNCTION pg_temp.editor_for(p_league_id uuid, p_member_id uuid, p_user_id uuid, p_player_id uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user_id::text, true);
  v := public.view_claim_editor(p_league_id, p_member_id, jsonb_build_object('playerId', p_player_id));
  PERFORM set_config('request.jwt.claim.sub', '', true);
  RETURN v;
END $$;

CREATE TEMP TABLE claim_players AS
  SELECT gen_random_uuid() AS id, n FROM generate_series(1, 55) n;
INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, years_exp)
  SELECT id, 'Priority', 'Regression ' || n, 'PG', ARRAY['PG'], 3 FROM claim_players;
INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id,
  priority_at_submission, process_date, bid_amount, claim_order)
SELECT f.league_id, f.season_id, f.member_ids[((p.n - 1) % 10) + 1], p.id,
  ((p.n - 1) % 10) + 1, (now() AT TIME ZONE 'America/Los_Angeles')::date - 2, 0, (p.n - 1) / 10 + 1
FROM fixture f, claim_players p;

DO $$
DECLARE v_rows int;
BEGIN
  LOOP
    SELECT count(*) INTO v_rows
      FROM public.process_next_waiver_claim_atomic((now() AT TIME ZONE 'America/Los_Angeles')::date);
    EXIT WHEN v_rows = 0;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT count(*) = 55 FROM public.waiver_claims
    WHERE league_id = (SELECT league_id FROM fixture) AND status = 'succeeded'),
  'fixture processes 55 successful claims');

SELECT pg_temp.check_rules(
  (SELECT array_agg(priority ORDER BY priority) FROM public.waiver_priorities
    WHERE league_id = (SELECT league_id FROM fixture)) = ARRAY(SELECT generate_series(56, 65)),
  '55 claims leave stored priorities at 56..65');

CREATE TEMP TABLE stored_before AS
SELECT member_id, priority FROM public.waiver_priorities
WHERE league_id = (SELECT league_id FROM fixture) AND league_season_id = (SELECT season_id FROM fixture);

CREATE TEMP TABLE shown AS
SELECT m.n AS team, wp.member_id, wp.priority AS stored,
  (rank() OVER (ORDER BY wp.priority))::int AS expected_rank,
  NULL::int AS roster_shown, NULL::int AS modal_priority, NULL::int AS modal_waiver_priority
FROM fixture f CROSS JOIN generate_subscripts(f.member_ids, 1) m(n)
JOIN public.waiver_priorities wp ON wp.member_id = f.member_ids[m.n]
  AND wp.league_id = f.league_id AND wp.league_season_id = f.season_id;

DO $$
DECLARE r record; v jsonb; e jsonb; f record;
BEGIN
  SELECT * INTO f FROM fixture;
  FOR r IN SELECT team FROM shown LOOP
    v := pg_temp.roster_for(f.league_id, f.member_ids[r.team], f.user_ids[r.team]);
    e := pg_temp.editor_for(f.league_id, f.member_ids[r.team], f.user_ids[r.team],
      (SELECT id FROM claim_players WHERE n = 1));
    UPDATE shown SET roster_shown = (v->>'waiverPriority')::int,
      modal_priority = (e->>'priority')::int, modal_waiver_priority = (e->>'waiverPriority')::int
    WHERE team = r.team;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT bool_and(roster_shown = expected_rank) FROM shown),
  'view_roster waiverPriority is the team rank: '
    || (SELECT string_agg(format('team %s shows %s, rank %s', team, roster_shown, expected_rank), '; ' ORDER BY expected_rank) FROM shown));

SELECT pg_temp.check_rules(
  (SELECT bool_and(modal_priority = expected_rank AND modal_waiver_priority = expected_rank) FROM shown),
  'view_claim_editor priority is the team rank: '
    || (SELECT string_agg(format('team %s shows %s/%s, rank %s', team, modal_priority, modal_waiver_priority, expected_rank), '; ' ORDER BY expected_rank) FROM shown));

CREATE TEMP TABLE stored_after AS
SELECT member_id, priority FROM public.waiver_priorities
WHERE league_id = (SELECT league_id FROM fixture) AND league_season_id = (SELECT season_id FROM fixture);

SELECT pg_temp.check_rules(
  NOT EXISTS (SELECT 1 FROM stored_before b FULL JOIN stored_after a USING (member_id)
    WHERE b.priority IS DISTINCT FROM a.priority),
  'reading roster and claim editor leaves stored priorities unchanged');

SELECT set_config('request.jwt.claim.sub', (SELECT user_ids[1]::text FROM fixture), true);
CREATE TEMP TABLE settings_order AS
SELECT (entry->>'memberId')::uuid AS member_id, (entry->>'priority')::int AS priority, ordinality
FROM fixture f CROSS JOIN LATERAL jsonb_array_elements(
  public.view_settings(f.league_id, f.member_ids[1])->'waiverOrder') WITH ORDINALITY x(entry, ordinality);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT pg_temp.check_rules(
  (SELECT array_agg(member_id ORDER BY ordinality) = (SELECT array_agg(member_id ORDER BY priority) FROM stored_after)
    FROM settings_order),
  'settings waiver order keeps the stored priority order');

CREATE TEMP TABLE api_order AS
SELECT (entry->>'teamId')::uuid AS member_id, (entry->>'priority')::int AS priority, ordinality
FROM fixture f CROSS JOIN LATERAL jsonb_array_elements(
  public.public_read_v2(f.league_id, 'league', '{}', repeat('a', 64)) #> '{items,0,waiverOrder}')
  WITH ORDINALITY x(entry, ordinality);

SELECT pg_temp.check_rules(
  (SELECT count(*) = 10 AND bool_and(a.priority = s.priority)
    FROM api_order a FULL JOIN stored_after s USING (member_id)),
  'public league waiverOrder[].priority keeps raw stored values');

SELECT pg_temp.check_rules(
  (SELECT array_agg(member_id ORDER BY ordinality) = (SELECT array_agg(member_id ORDER BY priority) FROM stored_after)
    FROM api_order),
  'public league waiverOrder keeps the stored priority order');

CREATE TEMP TABLE contested AS SELECT gen_random_uuid() AS player_id;
INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, years_exp)
  SELECT player_id, 'Contested', 'Regression', 'PG', ARRAY['PG'], 3 FROM contested;
INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id,
  priority_at_submission, process_date, bid_amount, claim_order)
SELECT f.league_id, f.season_id, s.member_id, c.player_id, s.stored,
  (now() AT TIME ZONE 'America/Los_Angeles')::date - 2, 0, row_number() OVER (ORDER BY s.team)
FROM fixture f CROSS JOIN contested c CROSS JOIN shown s;

DO $$
DECLARE v_rows int;
BEGIN
  LOOP
    SELECT count(*) INTO v_rows
      FROM public.process_next_waiver_claim_atomic((now() AT TIME ZONE 'America/Los_Angeles')::date);
    EXIT WHEN v_rows = 0;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT count(*) = 1 FROM public.waiver_claims
    WHERE league_id = (SELECT league_id FROM fixture)
      AND player_id = (SELECT player_id FROM contested) AND status = 'succeeded'),
  'one team wins the contested claim');

SELECT pg_temp.check_rules(
  (SELECT count(*) = 9 FROM public.waiver_claims
    WHERE league_id = (SELECT league_id FROM fixture)
      AND player_id = (SELECT player_id FROM contested) AND status = 'failed_priority'),
  'the other nine contested claims fail priority');

CREATE TEMP TABLE winner AS
SELECT member_id FROM public.waiver_claims
WHERE league_id = (SELECT league_id FROM fixture)
  AND player_id = (SELECT player_id FROM contested) AND status = 'succeeded';

SELECT pg_temp.check_rules(
  (SELECT member_id FROM winner) = (SELECT member_id FROM stored_before ORDER BY priority LIMIT 1),
  'the team first in stored waiver order wins the tiebreak');

SELECT pg_temp.check_rules(
  (SELECT priority FROM public.waiver_priorities
    WHERE league_id = (SELECT league_id FROM fixture) AND league_season_id = (SELECT season_id FROM fixture)
      AND member_id = (SELECT member_id FROM winner)) = 66,
  'the winner moves to max stored priority plus one');

SELECT pg_temp.check_rules(
  NOT EXISTS (
    SELECT 1 FROM stored_before b
    JOIN public.waiver_priorities w ON w.member_id = b.member_id
      AND w.league_id = (SELECT league_id FROM fixture) AND w.league_season_id = (SELECT season_id FROM fixture)
    WHERE b.member_id <> (SELECT member_id FROM winner) AND w.priority <> b.priority),
  'other teams keep their stored priorities after the win');

CREATE TEMP TABLE shown_after AS
SELECT m.n AS team, wp.member_id, wp.priority AS stored,
  (rank() OVER (ORDER BY wp.priority))::int AS expected_rank, NULL::int AS roster_shown
FROM fixture f CROSS JOIN generate_subscripts(f.member_ids, 1) m(n)
JOIN public.waiver_priorities wp ON wp.member_id = f.member_ids[m.n]
  AND wp.league_id = f.league_id AND wp.league_season_id = f.season_id;

DO $$
DECLARE r record; v jsonb; f record;
BEGIN
  SELECT * INTO f FROM fixture;
  FOR r IN SELECT team FROM shown_after LOOP
    v := pg_temp.roster_for(f.league_id, f.member_ids[r.team], f.user_ids[r.team]);
    UPDATE shown_after SET roster_shown = (v->>'waiverPriority')::int WHERE team = r.team;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT bool_and(roster_shown = expected_rank) FROM shown_after),
  'after a win view_roster still shows the new rank: '
    || (SELECT string_agg(format('team %s shows %s, rank %s', team, roster_shown, expected_rank), '; ' ORDER BY expected_rank) FROM shown_after));

-- FAAB mode uses the same view_roster read path for the "Tiebreak #N" label.
CREATE TEMP TABLE faab_fixture AS SELECT * FROM pg_temp.rules_fixture(10, 9620);
UPDATE public.leagues SET waiver_mode = 'faab' WHERE id = (SELECT league_id FROM faab_fixture);
CREATE TEMP TABLE faab_players AS SELECT gen_random_uuid() AS id, n FROM generate_series(1, 10) n;
INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, years_exp)
  SELECT id, 'Priority', 'FAAB ' || n, 'PG', ARRAY['PG'], 3 FROM faab_players;
INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id,
  priority_at_submission, process_date, bid_amount, claim_order)
SELECT f.league_id, f.season_id, f.member_ids[p.n], p.id, p.n,
  (now() AT TIME ZONE 'America/Los_Angeles')::date - 2, 1, 1
FROM faab_fixture f CROSS JOIN faab_players p;

DO $$
DECLARE v_rows int;
BEGIN
  LOOP
    SELECT count(*) INTO v_rows
      FROM public.process_next_waiver_claim_atomic((now() AT TIME ZONE 'America/Los_Angeles')::date);
    EXIT WHEN v_rows = 0;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT count(*) = 10 FROM public.waiver_claims
    WHERE league_id = (SELECT league_id FROM faab_fixture) AND status = 'succeeded'),
  'FAAB fixture processes 10 successful claims');

SELECT pg_temp.check_rules(
  (SELECT array_agg(priority ORDER BY priority) FROM public.waiver_priorities
    WHERE league_id = (SELECT league_id FROM faab_fixture)) = ARRAY(SELECT generate_series(11, 20)),
  'FAAB claims leave stored priorities at 11..20');

CREATE TEMP TABLE faab_shown AS
SELECT m.n AS team, wp.member_id, wp.priority AS stored,
  (rank() OVER (ORDER BY wp.priority))::int AS expected_rank,
  NULL::int AS roster_shown, NULL::int AS modal_priority
FROM faab_fixture f CROSS JOIN generate_subscripts(f.member_ids, 1) m(n)
JOIN public.waiver_priorities wp ON wp.member_id = f.member_ids[m.n]
  AND wp.league_id = f.league_id AND wp.league_season_id = f.season_id;

DO $$
DECLARE r record; v jsonb; e jsonb; f record;
BEGIN
  SELECT * INTO f FROM faab_fixture;
  FOR r IN SELECT team FROM faab_shown LOOP
    v := pg_temp.roster_for(f.league_id, f.member_ids[r.team], f.user_ids[r.team]);
    e := pg_temp.editor_for(f.league_id, f.member_ids[r.team], f.user_ids[r.team],
      (SELECT id FROM faab_players WHERE n = 1));
    UPDATE faab_shown SET roster_shown = (v->>'waiverPriority')::int,
      modal_priority = (e->>'priority')::int
    WHERE team = r.team;
  END LOOP;
END $$;

SELECT pg_temp.check_rules(
  (SELECT bool_and(roster_shown = expected_rank AND modal_priority = expected_rank) FROM faab_shown),
  'FAAB roster and claim editor show ranks 1..10: '
    || (SELECT string_agg(format('team %s shows %s/%s, rank %s', team, roster_shown, modal_priority, expected_rank), '; ' ORDER BY expected_rank) FROM faab_shown));

-- A team without a stored priority row keeps the old null display value.
CREATE TEMP TABLE missing_fixture AS SELECT * FROM pg_temp.rules_fixture(2, 9621);
DELETE FROM public.waiver_priorities
WHERE league_id = (SELECT league_id FROM missing_fixture)
  AND league_season_id = (SELECT season_id FROM missing_fixture)
  AND member_id = (SELECT member_ids[2] FROM missing_fixture);
SELECT pg_temp.check_rules(
  jsonb_typeof(pg_temp.roster_for((SELECT league_id FROM missing_fixture),
    (SELECT member_ids[2] FROM missing_fixture), (SELECT user_ids[2] FROM missing_fixture))->'waiverPriority') = 'null',
  'a team without a stored priority row shows null instead of rank 0');

ROLLBACK;
