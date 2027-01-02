BEGIN;
\ir rules-support.sql

CREATE FUNCTION pg_temp.delete_result(room_id uuid, member_id uuid, user_id uuid)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.delete_mock_draft_room_atomic(room_id, member_id, user_id);
  RETURN 'deleted';
EXCEPTION WHEN SQLSTATE 'PT409' OR insufficient_privilege OR no_data_found THEN
  RETURN SQLSTATE;
END;
$$;

DO $$
DECLARE
  home record;
  away record;
  room uuid;
  other_room uuid;
  real_draft uuid;
  player uuid;
  nomination uuid;
  nominator int;
  bidder int;
  result text;
  activity int[];
BEGIN
  SELECT * INTO home FROM pg_temp.rules_fixture(3, 2044);
  SELECT * INTO away FROM pg_temp.rules_fixture(2, 2044);
  other_room := (public.create_mock_draft_room_atomic(away.league_id, away.member_ids[1], away.user_ids[1])).id;
  room := (public.create_mock_draft_room_atomic(home.league_id, home.member_ids[2], home.user_ids[2])).id;
  PERFORM public.join_mock_draft_room_atomic(room, home.member_ids[3], home.user_ids[3]);
  PERFORM public.start_mock_draft_room_atomic(room, home.member_ids[2], home.user_ids[2]);

  INSERT INTO public.players (first_name, last_name, position, eligible_positions, years_exp)
    VALUES ('Practice', 'Guard', 'PG', ARRAY['PG'], 4) RETURNING id INTO player;
  SELECT array_position(home.member_ids, member_id) INTO nominator
    FROM public.draft_orders WHERE draft_id = room AND position = 1;
  bidder := CASE nominator WHEN 2 THEN 3 ELSE 2 END;
  nomination := (public.create_auction_nomination_atomic(room, home.member_ids[nominator], player, home.user_ids[nominator])).id;
  PERFORM public.place_auction_bid_atomic(room, home.member_ids[bidder], nomination, 2, home.user_ids[bidder]);

  result := pg_temp.delete_result(room, home.member_ids[2], home.user_ids[2]);
  activity := ARRAY[
    (SELECT count(*) FROM public.drafts WHERE id = room AND status = 'in_progress'),
    (SELECT count(*) FROM public.draft_room_members WHERE draft_id = room),
    (SELECT count(*) FROM public.nominations WHERE draft_id = room AND id = nomination AND status = 'open'),
    (SELECT count(*) FROM public.bids WHERE nomination_id = nomination AND member_id = home.member_ids[bidder] AND amount = 2)
  ];
  PERFORM pg_temp.check_rules(result = 'PT409' AND activity = ARRAY[1,2,1,1],
    format('Delayed creator delete must keep the live room, managers, nomination and bid; got %s, %s', result, activity));
  PERFORM pg_temp.check_rules(pg_temp.delete_result(room, home.member_ids[3], home.user_ids[3]) = '42501',
    'Joining a live room does not give deletion rights');
  PERFORM pg_temp.check_rules(pg_temp.delete_result(room, away.member_ids[1], away.user_ids[1]) = '42501',
    'Another league’s commissioner cannot delete this room');
  PERFORM public.pause_draft_atomic(room);
  PERFORM pg_temp.check_rules(pg_temp.delete_result(room, home.member_ids[1], home.user_ids[1]) = 'PT409',
    'Pausing does not allow even a commissioner to delete the room');
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM public.bids WHERE nomination_id = nomination AND amount = 2),
    'A paused room keeps the bid');
  PERFORM public.stop_draft_atomic(room);
  PERFORM public.delete_mock_draft_room_atomic(room, home.member_ids[1], home.user_ids[1]);
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.drafts WHERE id = room)
    AND NOT EXISTS (SELECT FROM public.bids WHERE nomination_id = nomination), 'Commissioner can delete the stopped room');
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM public.drafts WHERE id = other_room AND status = 'pending'),
    'Deleting a room leaves the other league alone');
  PERFORM public.delete_mock_draft_room_atomic(other_room, away.member_ids[1], away.user_ids[1]);
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.drafts WHERE id = other_room), 'Pending room can be deleted');

  room := (public.create_mock_draft_room_atomic(home.league_id, home.member_ids[2], home.user_ids[2], p_draft_type => 'snake')).id;
  PERFORM public.join_mock_draft_room_atomic(room, home.member_ids[3], home.user_ids[3]);
  PERFORM public.start_mock_draft_room_atomic(room, home.member_ids[2], home.user_ids[2]);
  PERFORM pg_temp.check_rules(pg_temp.delete_result(room, home.member_ids[2], home.user_ids[2]) = 'PT409',
    'Live rookie rooms have the same protection without any auction activity');
  UPDATE public.drafts SET status = 'completed', completed_at = now() WHERE id = room;
  PERFORM public.delete_mock_draft_room_atomic(room, home.member_ids[2], home.user_ids[2]);
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.drafts WHERE id = room), 'Creator can delete a completed room');

  INSERT INTO public.drafts (league_id, league_season_id, draft_type, status, is_mock)
    VALUES (home.league_id, home.season_id, 'auction', 'pending', false) RETURNING id INTO real_draft;
  PERFORM pg_temp.check_rules(pg_temp.delete_result(real_draft, home.member_ids[1], home.user_ids[1]) = 'P0002',
    'A real draft is not a mock room');
END;
$$;
SELECT count(*) AS passed FROM rules_checks;
ROLLBACK;
