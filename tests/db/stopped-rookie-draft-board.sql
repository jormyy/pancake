-- A commissioner stops a rookie draft after its first pick; League > Draft must still name that draft for every team.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE stopped_board(league_id uuid, user_ids uuid[], member_ids uuid[], draft_id uuid);
GRANT SELECT ON stopped_board TO authenticated;

DO $$
DECLARE f record; draft uuid; rookie uuid := gen_random_uuid(); first_team uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(3, 2064, 'offseason');
  INSERT INTO players(id, first_name, last_name, position, eligible_positions, years_exp, nba_draft_number, nba_id,
    draft_status, draft_year, draft_round, draft_overall_pick)
  VALUES(rookie, 'Stopped', 'Board', 'PG', ARRAY['PG'], 0, 1, 'stopped-board-' || rookie, 'drafted', 2063, 1, 1);
  INSERT INTO draft_picks(league_id, season_year, round, original_owner_id, current_owner_id)
    SELECT f.league_id, 2063, 1, m, m FROM unnest(f.member_ids) m;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  draft := (public.start_rookie_draft_atomic(f.league_id, 1, false)->>'id')::uuid;
  SELECT member_id INTO first_team FROM snake_draft_picks WHERE draft_id = draft ORDER BY overall_pick LIMIT 1;
  PERFORM public.make_snake_pick_atomic(draft, first_team, rookie);
  PERFORM public.stop_draft_atomic(draft, f.user_ids[1]);
  PERFORM pg_temp.check_rules((SELECT status = 'cancelled' FROM drafts WHERE id = draft), 'the commissioner stopped the rookie draft');
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 FROM snake_draft_picks WHERE draft_id = draft AND player_id IS NULL AND skipped_at IS NULL),
    'two picks were never made');
  INSERT INTO stopped_board VALUES(f.league_id, f.user_ids, f.member_ids, draft);
END;
$$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE f record; seat int; shown jsonb;
BEGIN
  SELECT * INTO f FROM stopped_board;
  FOREACH seat IN ARRAY ARRAY[1, 2] LOOP
    PERFORM set_config('request.jwt.claim.sub', f.user_ids[seat]::text, true);
    shown := public.view_league(f.league_id, f.member_ids[seat], '{"tab":"mockRooms"}')->'activeDraft';
    PERFORM pg_temp.check_rules(shown->>'id' = f.draft_id::text AND shown->>'status' = 'cancelled' AND shown->>'draftType' = 'snake',
      format('League > Draft names the stopped rookie draft for the %s', CASE seat WHEN 1 THEN 'commissioner' ELSE 'manager' END));
  END LOOP;
END;
$$;
RESET ROLE;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
