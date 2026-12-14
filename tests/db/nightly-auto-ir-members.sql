-- The nightly waiver run gives Auto IR, before trades and claims, to the teams the morning
-- Auto Lineup run covers: every team in a league with league-wide Auto IR, and every team
-- with Auto Lineup on. Each run covers the leagues whose waivers clear at that midnight.
BEGIN;
\ir rules-support.sql

CREATE TEMP TABLE nightly_fixture (name text PRIMARY KEY, league_id uuid, member_ids uuid[]);

CREATE FUNCTION pg_temp.auto_lineup(p_league uuid, p_season uuid, p_member uuid, p_enabled boolean)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO lineup_optimizer_settings(league_id, league_season_id, member_id, enabled)
  VALUES(p_league, p_season, p_member, p_enabled)
  ON CONFLICT ON CONSTRAINT lineup_optimizer_settings_pkey DO UPDATE SET enabled = EXCLUDED.enabled
$$;

DO $$
DECLARE f record;
BEGIN
  -- League-wide Auto IR, Pacific waivers: both teams, whatever their Auto Lineup setting.
  SELECT * INTO f FROM pg_temp.rules_fixture(2, 2106);
  INSERT INTO private.league_roster_policies(league_id, auto_ir_all_members, ir_activated_at) VALUES(f.league_id, true, now());
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[1], true);
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[2], false);
  INSERT INTO nightly_fixture VALUES('policy', f.league_id, f.member_ids);

  -- League-wide Auto IR not yet activated: only the team with Auto Lineup on.
  SELECT * INTO f FROM pg_temp.rules_fixture(2, 2106);
  INSERT INTO private.league_roster_policies(league_id, auto_ir_all_members) VALUES(f.league_id, true);
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[1], true);
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[2], false);
  INSERT INTO nightly_fixture VALUES('inactive-policy', f.league_id, f.member_ids);

  -- No league policy, Eastern waivers: only the team with Auto Lineup on, and only at Eastern midnight.
  SELECT * INTO f FROM pg_temp.rules_fixture(2, 2106);
  UPDATE leagues SET timezone = 'America/New_York' WHERE id = f.league_id;
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[1], false);
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[2], true);
  INSERT INTO nightly_fixture VALUES('eastern', f.league_id, f.member_ids);

  -- An offseason league gets no nightly Auto IR, even with Auto Lineup on.
  SELECT * INTO f FROM pg_temp.rules_fixture(1, 2106, 'offseason');
  INSERT INTO private.league_roster_policies(league_id, auto_ir_all_members, ir_activated_at) VALUES(f.league_id, true, now());
  PERFORM pg_temp.auto_lineup(f.league_id, f.season_id, f.member_ids[1], true);
  INSERT INTO nightly_fixture VALUES('offseason', f.league_id, f.member_ids);
END;
$$;

DO $$
DECLARE v_pacific uuid[]; v_eastern uuid[];
BEGIN
  SELECT array_agg(member_id ORDER BY member_id) INTO v_pacific
    FROM public.get_nightly_auto_ir_members('America/Los_Angeles')
   WHERE league_id IN (SELECT league_id FROM nightly_fixture);
  SELECT array_agg(member_id ORDER BY member_id) INTO v_eastern
    FROM public.get_nightly_auto_ir_members('America/New_York')
   WHERE league_id IN (SELECT league_id FROM nightly_fixture);
  PERFORM pg_temp.check_rules(v_pacific = (
    SELECT array_agg(member ORDER BY member) FROM (
      SELECT unnest(member_ids) AS member FROM nightly_fixture WHERE name = 'policy'
      UNION ALL SELECT member_ids[1] FROM nightly_fixture WHERE name = 'inactive-policy'
    ) covered), 'Pacific run covers league-wide Auto IR teams and Auto Lineup teams');
  PERFORM pg_temp.check_rules(v_eastern = (SELECT ARRAY[member_ids[2]] FROM nightly_fixture WHERE name = 'eastern'),
    'Eastern run covers only its own league''s Auto Lineup team');
END;
$$;

SET LOCAL ROLE authenticated;
SELECT pg_temp.reject_rules('SELECT * FROM public.get_nightly_auto_ir_members(''America/Los_Angeles'')',
  'permission denied%', 'Signed-in users cannot list nightly Auto IR teams');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.reject_rules('SELECT * FROM public.get_nightly_auto_ir_members(''America/Los_Angeles'')',
  'permission denied%', 'Anonymous users cannot list nightly Auto IR teams');
RESET ROLE;

ROLLBACK;
