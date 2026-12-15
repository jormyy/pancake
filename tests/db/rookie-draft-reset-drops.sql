-- Resetting a rookie draft must give back every player a team released to make room for one of its picks:
-- the player returns to that team as the roster row stood, and the waiver entry, drop transaction and taxi exit the drop wrote go.
-- A released player another team holds now, or one a later drop put on waivers again, stays where that player is.
-- Rookies the draft took and then released go back to the pool with no waiver entry left behind.
BEGIN;
CREATE TEMP TABLE reset_fixture (key text PRIMARY KEY, id uuid NOT NULL);
DO $$
DECLARE
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid();
  l uuid := gen_random_uuid(); a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid();
  prior uuid := gen_random_uuid(); s uuid := gen_random_uuid();
  names text[] := ARRAY['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'va1', 'va2', 'va_ir', 'va_taxi', 'vb1', 'vc1', 'vc2'];
  ids uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 13));
  i int;
BEGIN
  INSERT INTO auth.users(id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u, 'authenticated', 'authenticated', u || '@example.test', 'x', now(), '{}', '{}', now(), now() FROM unnest(ARRAY[ua, ub, uc]) u;
  INSERT INTO leagues(id, name, slug, commissioner_id, status, roster_size, taxi_slots, rookie_draft_order)
  VALUES (l, 'Reset drops', l::text, ua, 'offseason', 2, 1, 'linear');
  INSERT INTO league_members(id, league_id, user_id, role, team_name)
  VALUES (a, l, ua, 'commissioner', 'Alpha'), (b, l, ub, 'manager', 'Beta'), (c, l, uc, 'manager', 'Gamma');
  INSERT INTO league_seasons(id, league_id, season_year, is_current) VALUES (prior, l, 2141, false), (s, l, 2142, true);
  INSERT INTO standings(league_id, league_season_id, member_id, week_number, wins, losses, ties, points_for)
  VALUES (l, prior, a, 20, 2, 18, 0, 1000), (l, prior, b, 20, 10, 10, 0, 1500), (l, prior, c, 20, 18, 2, 0, 2000);

  FOR i IN 1..13 LOOP
    INSERT INTO players(id, first_name, last_name, position, eligible_positions, years_exp, nba_id)
    VALUES (ids[i], 'Reset', 'Fixture ' || names[i], 'SF', ARRAY['SF'], CASE WHEN i <= 6 THEN 0 ELSE 6 END, 'reset-drops-' || ids[i]);
    INSERT INTO reset_fixture VALUES (names[i], ids[i]);
  END LOOP;
  UPDATE players SET draft_status = 'drafted', draft_year = 2141, draft_round = 1, draft_overall_pick = array_position(ids, id)
   WHERE id = ANY(ids[1:6]);
  -- A second-year player with few games, so taxi may hold this player.
  UPDATE players SET years_exp = 1, career_regular_season_games = 20 WHERE id = ids[10];

  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, acquisition_cost)
  VALUES (l, s, a, ids[7], 'trade', NULL), (l, s, b, ids[11], 'trade', NULL), (l, s, c, ids[12], 'trade', NULL), (l, s, c, ids[13], 'trade', NULL);
  -- Free-agent pickups from before continuous waivers keep acquired_via free_agent; new adds can no longer write it.
  ALTER TABLE roster_players DISABLE TRIGGER prevent_uncleared_waiver_free_agent_add;
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, acquisition_cost)
  VALUES (l, s, a, ids[8], 'free_agent', 7);
  ALTER TABLE roster_players ENABLE TRIGGER prevent_uncleared_waiver_free_agent_add;
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, is_on_ir)
  VALUES (l, s, a, ids[9], 'carry_over', true);
  INSERT INTO private.taxi_acquisition_context(transaction_id, league_id, league_season_id, member_id, player_id, source, related_id)
  VALUES (pg_current_xact_id(), l, s, a, ids[10], 'trade', gen_random_uuid());
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, is_on_taxi)
  VALUES (l, s, a, ids[10], 'trade', true);

  INSERT INTO draft_picks(league_id, season_year, round, original_owner_id, current_owner_id)
  SELECT l, 2141, round, owner, owner FROM generate_series(1, 2) round CROSS JOIN unnest(ARRAY[a, b, c]) owner;

  INSERT INTO reset_fixture VALUES ('ua', ua), ('league', l), ('a', a), ('b', b), ('c', c), ('season', s);
END;
$$;

CREATE FUNCTION pg_temp.f(k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM reset_fixture WHERE key = k $$;
CREATE FUNCTION pg_temp.draft() RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM drafts WHERE league_id = pg_temp.f('league') AND NOT is_mock
$$;
CREATE FUNCTION pg_temp.roster_row(player text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM roster_players WHERE league_id = pg_temp.f('league') AND player_id = pg_temp.f(player)
$$;
CREATE FUNCTION pg_temp.pick(overall int, member text, player text, destination text, drops text[]) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.make_rookie_selection_atomic(pg_temp.draft(), pg_temp.f(member), pg_temp.f(player), destination,
    ARRAY(SELECT pg_temp.roster_row(dropped) FROM unnest(drops) dropped), overall);
EXCEPTION WHEN OTHERS THEN
  RAISE EXCEPTION 'Control: pick % (% takes %) failed: %', overall, member, player, SQLERRM;
END;
$$;
CREATE FUNCTION pg_temp.roster(member text) RETURNS TABLE (
  id uuid, player_id uuid, is_on_ir boolean, is_on_taxi boolean, taxi_start_season_year int,
  acquired_at timestamptz, acquired_via text, acquisition_cost int
) LANGUAGE sql AS $$
  SELECT id, player_id, is_on_ir, is_on_taxi, taxi_start_season_year, acquired_at, acquired_via, acquisition_cost
    FROM roster_players WHERE league_id = pg_temp.f('league') AND member_id = pg_temp.f(member)
$$;
CREATE FUNCTION pg_temp.expect_roster(member text, expected jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE actual jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(to_jsonb(held) ORDER BY held.id), '[]') INTO actual FROM pg_temp.roster(member) held;
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'After the reset % must hold % as they stood, saw %', member,
      (SELECT jsonb_agg(key ORDER BY key COLLATE "C") FROM reset_fixture, jsonb_array_elements(expected) e(item) WHERE id = (item->>'player_id')::uuid),
      (SELECT jsonb_agg(key ORDER BY key COLLATE "C") FROM reset_fixture, jsonb_array_elements(actual) e(item) WHERE id = (item->>'player_id')::uuid);
  END IF;
END;
$$;
CREATE FUNCTION pg_temp.drop_history() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'waivers', (SELECT COALESCE(jsonb_agg(jsonb_build_array(player.key, team.key, waiver.cleared_at IS NOT NULL)
        ORDER BY player.key COLLATE "C", team.key COLLATE "C"), '[]')
      FROM waiver_wire_log waiver
      JOIN reset_fixture player ON player.id = waiver.player_id
      JOIN reset_fixture team ON team.id = waiver.dropped_by_member_id
     WHERE waiver.league_id = pg_temp.f('league')),
    'drops', (SELECT COALESCE(jsonb_agg(jsonb_build_array(player.key, team.key) ORDER BY player.key COLLATE "C", team.key COLLATE "C"), '[]')
      FROM roster_transactions history
      JOIN reset_fixture player ON player.id = history.player_id
      JOIN reset_fixture team ON team.id = history.member_id
     WHERE history.league_id = pg_temp.f('league') AND history.transaction_type = 'fa_drop'),
    'taxi_exits', (SELECT COALESCE(jsonb_agg(jsonb_build_array(player.key, team.key) ORDER BY player.key COLLATE "C", team.key COLLATE "C"), '[]')
      FROM league_member_taxi_exits taxi_exit
      JOIN reset_fixture player ON player.id = taxi_exit.player_id
      JOIN reset_fixture team ON team.id = taxi_exit.member_id
     WHERE taxi_exit.league_id = pg_temp.f('league')))
$$;

SELECT set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.start_rookie_draft_atomic(pg_temp.f('league'), 2, false, 3600, 'pause_draft');

CREATE TEMP TABLE before_draft AS
SELECT team.key AS member, jsonb_agg(to_jsonb(held) ORDER BY held.id) AS snapshot
  FROM reset_fixture team CROSS JOIN LATERAL pg_temp.roster(team.key) held
 WHERE team.key IN ('a', 'b', 'c')
 GROUP BY team.key;

DO $$
DECLARE va_taxi_start int := (SELECT taxi_start_season_year FROM roster_players WHERE id = pg_temp.roster_row('va_taxi'));
BEGIN
  IF va_taxi_start IS DISTINCT FROM 2142 THEN RAISE EXCEPTION 'Control: the taxi veteran must start taxi this season, saw %', va_taxi_start; END IF;

  -- Alpha drops two actives and an IR player for its first pick and its taxi veteran for its second.
  PERFORM pg_temp.pick(1, 'a', 'r1', 'active', ARRAY['va1', 'va2', 'va_ir']);
  PERFORM pg_temp.pick(2, 'b', 'r2', 'drop', '{}');
  PERFORM pg_temp.pick(3, 'c', 'r3', 'active', ARRAY['vc1']);
  PERFORM pg_temp.pick(4, 'a', 'r4', 'active', ARRAY['va_taxi']);
  PERFORM pg_temp.pick(5, 'b', 'r5', 'taxi', ARRAY['vb1']);
  -- Gamma releases the rookie it drafted at pick 3 to make room for its last pick.
  PERFORM pg_temp.pick(6, 'c', 'r6', 'active', ARRAY['r3']);

  IF (SELECT status FROM drafts WHERE id = pg_temp.draft()) <> 'completed' OR (SELECT status FROM leagues WHERE id = pg_temp.f('league')) <> 'active' THEN
    RAISE EXCEPTION 'Control: the last pick must complete the draft and start the season';
  END IF;
  IF pg_temp.drop_history() <> '{"waivers": [["r2", "b", false], ["r3", "c", false], ["va1", "a", false], ["va2", "a", false], ["va_ir", "a", false], ["va_taxi", "a", false], ["vb1", "b", false], ["vc1", "c", false]], "drops": [["r2", "b"], ["r3", "c"], ["va1", "a"], ["va2", "a"], ["va_ir", "a"], ["va_taxi", "a"], ["vb1", "b"], ["vc1", "c"]], "taxi_exits": [["va_taxi", "a"]]}'::jsonb THEN
    RAISE EXCEPTION 'Control: every drop must put its player on waivers, saw %', pg_temp.drop_history();
  END IF;

  -- Once the season starts, Beta claims Gamma's released veteran, and Alpha claims Beta's and drops him again.
  UPDATE waiver_wire_log SET cleared_at = now() WHERE league_id = pg_temp.f('league') AND player_id IN (pg_temp.f('vc1'), pg_temp.f('vb1'));
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
  VALUES (pg_temp.f('league'), pg_temp.f('season'), pg_temp.f('b'), pg_temp.f('vc1'), 'waiver'),
         (pg_temp.f('league'), pg_temp.f('season'), pg_temp.f('a'), pg_temp.f('vb1'), 'waiver');
  PERFORM private.release_roster_player_to_waivers(pg_temp.roster_row('vb1'), pg_temp.f('league'), pg_temp.f('season'),
    pg_temp.f('a'), pg_temp.f('vb1'), 'fa_drop');
END;
$$;

CREATE TEMP TABLE claimed AS SELECT to_jsonb(held) AS item FROM pg_temp.roster('b') held WHERE held.player_id = pg_temp.f('vc1');
SELECT public.reset_draft_atomic(pg_temp.draft(), pg_temp.f('ua'));

DO $$
BEGIN
  PERFORM pg_temp.expect_roster('a', (SELECT snapshot FROM before_draft WHERE member = 'a'));
  PERFORM pg_temp.expect_roster('b', (
    SELECT jsonb_agg(item ORDER BY (item->>'id')::uuid) FROM (
      SELECT item FROM before_draft, jsonb_array_elements(snapshot) e(item) WHERE member = 'b' AND (item->>'player_id')::uuid <> pg_temp.f('vb1')
      UNION ALL SELECT item FROM claimed) kept));
  PERFORM pg_temp.expect_roster('c', (
    SELECT jsonb_agg(item ORDER BY (item->>'id')::uuid) FROM before_draft, jsonb_array_elements(snapshot) e(item)
     WHERE member = 'c' AND (item->>'player_id')::uuid <> pg_temp.f('vc1')));
  IF pg_temp.drop_history() <> '{"waivers": [["vb1", "a", false], ["vb1", "b", true], ["vc1", "c", true]], "drops": [["vb1", "a"], ["vb1", "b"], ["vc1", "c"]], "taxi_exits": []}'::jsonb THEN
    RAISE EXCEPTION 'Reset must remove the waiver entries, drops and taxi exits of the players it gives back and of released rookies, saw %',
      pg_temp.drop_history();
  END IF;
  IF (SELECT status FROM drafts WHERE id = pg_temp.draft()) <> 'in_progress' OR (SELECT status FROM leagues WHERE id = pg_temp.f('league')) <> 'drafting' THEN
    RAISE EXCEPTION 'Reset must restart the draft';
  END IF;

  -- The re-run draft can take a rookie the first run released, and a second reset gives the new drop back.
  PERFORM pg_temp.pick(1, 'a', 'r3', 'active', ARRAY['va1']);
  PERFORM public.reset_draft_atomic(pg_temp.draft(), pg_temp.f('ua'));
  PERFORM pg_temp.expect_roster('a', (SELECT snapshot FROM before_draft WHERE member = 'a'));
  IF pg_temp.drop_history() <> '{"waivers": [["vb1", "a", false], ["vb1", "b", true], ["vc1", "c", true]], "drops": [["vb1", "a"], ["vb1", "b"], ["vc1", "c"]], "taxi_exits": []}'::jsonb THEN
    RAISE EXCEPTION 'A second reset must remove the drop it gives back, saw %', pg_temp.drop_history();
  END IF;
END;
$$;

SELECT 'rookie-draft-reset-drops: ok' AS result;
ROLLBACK;
