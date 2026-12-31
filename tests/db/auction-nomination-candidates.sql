-- The nomination picker opens from the room read. Its limit must count eligible players, not roster slots.
BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  home record; away record; prior uuid := gen_random_uuid();
  live uuid := gen_random_uuid(); practice uuid := gen_random_uuid(); rookie uuid := gen_random_uuid();
  players_by_name uuid[]; room jsonb; params jsonb; ordering text; shown uuid[];
BEGIN
  SELECT * INTO home FROM pg_temp.rules_fixture(3, 2089, 'drafting');
  SELECT * INTO away FROM pg_temp.rules_fixture(3, 2089);
  INSERT INTO league_seasons(id, league_id, season_year, is_current) VALUES (prior, home.league_id, 2088, false);
  INSERT INTO drafts(id, league_id, league_season_id, draft_type, status, is_mock, current_nomination_order)
    VALUES (live, home.league_id, home.season_id, 'auction', 'in_progress', false, 1),
           (practice, home.league_id, home.season_id, 'auction', 'in_progress', true, 1),
           (rookie, home.league_id, home.season_id, 'snake', 'pending', false, 1);
  INSERT INTO draft_orders(draft_id, member_id, position)
    SELECT live, member, n FROM unnest(home.member_ids) WITH ORDINALITY AS team(member, n);

  WITH pool AS (
    INSERT INTO players(first_name, last_name, position, eligible_positions, dynasty_rank, dynasty_rank_source)
      SELECT 'Marquel', surname, 'PG', ARRAY['PG'], CASE n WHEN 1 THEN 2 WHEN 2 THEN 1 ELSE n END, 'hashtagbasketball.com'
      FROM unnest(ARRAY['Adams','Banks','Cole','Davis','Ellis','Fox','Gray','Hall','Irving','Jones','King',
                        'Lewis','Mills','Nash','Owens','Park','Quinn','Reed','Scott','Turner','Upton','Vega'])
        WITH ORDINALITY AS names(surname, n)
      RETURNING id, last_name
  ) SELECT array_agg(id ORDER BY last_name) INTO players_by_name FROM pool;
  INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
    VALUES (home.league_id, home.season_id, home.member_ids[2], players_by_name[1], 'trade'),
           (home.league_id, prior, home.member_ids[2], players_by_name[2], 'trade'),
           (away.league_id, away.season_id, away.member_ids[1], players_by_name[2], 'trade');
  INSERT INTO nominations(draft_id, nominating_member_id, player_id, nomination_order, status)
    VALUES (live, home.member_ids[3], players_by_name[3], 1, 'no_bid');
  PERFORM set_config('request.jwt.claim.sub', home.user_ids[1]::text, true);
  PERFORM pg_temp.reject_rules(format('SELECT public.create_auction_nomination_atomic(%L,%L,%L,%L)',
    live, home.member_ids[1], players_by_name[1], home.user_ids[1]), 'Player is already rostered',
    'an old list cannot nominate a player on another team');
  FOREACH ordering IN ARRAY ARRAY['alphabetical','by_projection'] LOOP
    UPDATE drafts SET nomination_order_mode = ordering WHERE id IN (live, practice, rookie);
    SET LOCAL ROLE authenticated;
    params := jsonb_build_object('query', 'Marquel');
    FOREACH room IN ARRAY ARRAY[
      public.view_draft_room(home.league_id, home.member_ids[1], params || jsonb_build_object('draftId', practice)),
      public.view_draft_room(home.league_id, home.member_ids[1], params || jsonb_build_object('draftId', rookie)),
      public.view_draft_room(home.league_id, home.member_ids[1], params || jsonb_build_object('draftId', live))
    ] LOOP
      SELECT array_agg((item->>'id')::uuid ORDER BY n) INTO shown
        FROM jsonb_array_elements(room->'searchResults') WITH ORDINALITY AS results(item, n);
      IF room#>>'{draft,id}' = live::text THEN
        PERFORM pg_temp.check_rules(NOT players_by_name[1] = ANY(shown), ordering || ': current roster excluded');
        PERFORM pg_temp.check_rules(shown = ARRAY[players_by_name[2]] || players_by_name[4:22],
          ordering || ': all 20 free players, including the other season and league, excluding prior nominations');
      ELSE
        PERFORM pg_temp.check_rules(shown = CASE WHEN ordering = 'alphabetical' THEN players_by_name[1:20]
          ELSE ARRAY[players_by_name[2], players_by_name[1]] || players_by_name[3:20] END,
          ordering || ': unchanged ' || (room#>>'{draft,draftType}') || ' search outside the live auction');
      END IF;
    END LOOP;
    RESET ROLE;
  END LOOP;
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
