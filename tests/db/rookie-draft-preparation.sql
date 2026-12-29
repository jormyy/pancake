-- League > Draft needs the real rookie pool before a room exists, never a manager's private order.
BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  home record; away record; prior uuid := gen_random_uuid(); practice uuid; live uuid;
  first_pick uuid := gen_random_uuid(); second_pick uuid := gen_random_uuid(); third_pick uuid := gen_random_uuid();
  request jsonb := '{"mode":"rookiePreparation"}'; bad record;
  reply jsonb; prepared jsonb; room jsonb; shown jsonb;
BEGIN
  SELECT * INTO home FROM pg_temp.rules_fixture(3, 2089, 'offseason');
  SELECT * INTO away FROM pg_temp.rules_fixture(3, 2089, 'offseason');
  INSERT INTO league_seasons(id, league_id, season_year, is_current) VALUES (prior, home.league_id, 2088, false);
  INSERT INTO drafts(league_id, league_season_id, draft_type, status, is_mock)
    VALUES (home.league_id, prior, 'snake', 'completed', false),
           (home.league_id, home.season_id, 'auction', 'completed', false);
  PERFORM set_config('request.jwt.claim.sub', home.user_ids[1]::text, true);
  practice := (public.start_rookie_draft_atomic(home.league_id, 1, true)->>'id')::uuid;

  SET LOCAL ROLE authenticated;
  reply := public.view_draft_room(home.league_id, home.member_ids[1], request);
  PERFORM pg_temp.check_rules(reply = jsonb_build_object('draft', NULL, 'preparation', jsonb_build_object(
    'leagueId', home.league_id, 'memberId', home.member_ids[1], 'seasonId', home.season_id, 'seasonYear', 2089,
    'prospects', '[]'::jsonb, 'classStatus', '{"state":"not_imported","draftYear":2088,"officialCount":0,"eligibleCount":0,"availableCount":0}'::jsonb)),
    'no class yet, despite a mock, a completed auction and a prior rookie draft');
  reply := public.view_draft_room(home.league_id, home.member_ids[1]);
  PERFORM pg_temp.check_rules(reply - 'context' = '{"draft":null}' AND reply ? 'context', 'no opt-in keeps the old response');

  FOR bad IN SELECT * FROM (VALUES
    ('other account', home.league_id, home.member_ids[2], '{}'::jsonb),
    ('other league', away.league_id, home.member_ids[1], '{}'::jsonb),
    ('prior season', home.league_id, home.member_ids[1], jsonb_build_object('seasonId', prior)),
    ('other season', home.league_id, home.member_ids[1], jsonb_build_object('seasonId', away.season_id)),
    ('year override', home.league_id, home.member_ids[1], '{"seasonYear":2088}'::jsonb),
    ('class override', home.league_id, home.member_ids[1], '{"draftYear":2087}'::jsonb),
    ('mock id', home.league_id, home.member_ids[1], jsonb_build_object('draftId', practice))
  ) AS requests(label, league_id, member_id, params) LOOP
    BEGIN
      PERFORM public.view_draft_room(bad.league_id, bad.member_id, request || bad.params);
      RAISE EXCEPTION 'Preparation accepted %', bad.label;
    EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  RESET ROLE;

  UPDATE league_seasons SET is_current = false WHERE id = home.season_id;
  BEGIN
    PERFORM public.view_draft_room(home.league_id, home.member_ids[1], request);
    RAISE EXCEPTION 'Preparation fell back to a noncurrent season';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE league_seasons SET is_current = true WHERE id = home.season_id;
  UPDATE leagues SET status = 'active' WHERE id = home.league_id;
  BEGIN
    PERFORM public.view_draft_room(home.league_id, home.member_ids[1], request);
    RAISE EXCEPTION 'Preparation returned a class outside the offseason';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE leagues SET status = 'offseason' WHERE id = home.league_id;

  INSERT INTO players(id, first_name, last_name, position, eligible_positions, years_exp, nba_id,
                      draft_status, draft_year, draft_round, draft_overall_pick, nba_draft_number)
    VALUES (first_pick, 'Milo', 'Grant', 'PG', ARRAY['PG'], 0, 'prep-milo', 'drafted', 2088, 1, 1, 1),
           (second_pick, 'Noah', 'Reed', 'C', ARRAY['C'], 0, 'prep-noah', 'drafted', 2088, 1, 2, 2),
           (third_pick, 'Eli', 'Park', 'SF', ARRAY['SF'], 0, 'prep-eli', NULL, NULL, NULL, NULL, 4),
           (gen_random_uuid(), 'Dev', 'Shah', 'PF', ARRAY['PF'], 1, 'prep-dev', 'drafted', 2087, 1, 1, 1);
  PERFORM public.record_nba_draft_class_import(2088, 'NBA', '[
    {"overallPick":1,"round":1,"playerName":"Milo Grant","personId":"prep-milo"},
    {"overallPick":2,"round":1,"playerName":"Noah Reed","personId":"prep-noah"},
    {"overallPick":3,"round":1,"playerName":"Eli Park","personId":"prep-eli"}]');
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
    VALUES (home.league_id, home.season_id, home.member_ids[1], second_pick, 'trade'),
           (home.league_id, prior, home.member_ids[1], first_pick, 'trade'),
           (away.league_id, away.season_id, away.member_ids[1], first_pick, 'trade');

  PERFORM set_config('request.jwt.claim.sub', home.user_ids[2]::text, true);
  SET LOCAL ROLE authenticated;
  request := request || jsonb_build_object('seasonId', home.season_id, 'query', 'Park');
  prepared := public.view_draft_room(home.league_id, home.member_ids[2], request)->'preparation';
  PERFORM pg_temp.check_rules(prepared->>'memberId' = home.member_ids[2]::text AND prepared->'classStatus' =
    '{"state":"incomplete","draftYear":2088,"officialCount":3,"eligibleCount":2,"availableCount":1}'::jsonb,
    'an ordinary manager sees the gap and the current roster exclusion');
  PERFORM pg_temp.check_rules(prepared->'prospects' = jsonb_build_array(jsonb_build_object('id', first_pick,
    'display_name', 'Milo Grant', 'position', 'PG', 'nba_team', NULL, 'nba_id', 'prep-milo', 'draft_round', 1, 'draft_overall_pick', 1)),
    'only display fields, no search filter, no exclusion for other leagues or seasons');
  RESET ROLE;

  UPDATE players SET nba_draft_number = 3 WHERE id = third_pick;
  prepared := public.view_draft_room(home.league_id, home.member_ids[2], request)->'preparation';
  PERFORM pg_temp.check_rules(prepared->'classStatus' =
    '{"state":"complete","draftYear":2088,"officialCount":3,"eligibleCount":3,"availableCount":2}'::jsonb
    AND prepared#>>'{prospects,1,id}' = third_pick::text, 'the corrected official-board match appears on the next read');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT 1 FROM drafts WHERE league_id = home.league_id
    AND league_season_id = home.season_id AND NOT is_mock AND draft_type = 'snake'), 'preparation never starts a draft');

  INSERT INTO draft_picks(league_id, season_year, round, original_owner_id, current_owner_id)
    SELECT home.league_id, 2088, 1, owner, owner FROM unnest(home.member_ids) owner;
  PERFORM set_config('request.jwt.claim.sub', home.user_ids[1]::text, true);
  live := (public.start_rookie_draft_atomic(home.league_id, 1, false)->>'id')::uuid;
  SET LOCAL ROLE authenticated;
  reply := public.view_draft_room(home.league_id, home.member_ids[1], request);
  PERFORM pg_temp.check_rules(reply = jsonb_build_object('preparation', NULL, 'draft', jsonb_build_object('id', live,
    'leagueId', home.league_id, 'leagueSeasonId', home.season_id, 'status', 'in_progress', 'draftType', 'snake', 'isMock', false)),
    'the real room takes over without a second pool');
  room := public.view_draft_room(home.league_id, home.member_ids[1], jsonb_build_object('draftId', live));
  SELECT jsonb_agg(jsonb_build_object('id', player->'id', 'display_name', player->'display_name',
    'position', player->'position', 'nba_team', player->'nba_team', 'nba_id', player->'nba_id',
    'draft_round', player->'draft_round', 'draft_overall_pick', player->'draft_overall_pick') ORDER BY n)
    INTO shown FROM jsonb_array_elements(room->'prospects') WITH ORDINALITY AS pool(player, n);
  PERFORM pg_temp.check_rules(shown = prepared->'prospects' AND (room->'classStatus') @> (prepared->'classStatus'),
    'the first unfiltered room read agrees on prospect order, details and class availability');
  RESET ROLE;
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
