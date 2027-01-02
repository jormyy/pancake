-- A Delete can reach the database while Start still holds the room. It must judge the room by what Start committed,
-- not by the pending room it saw when it began to wait.
\set ON_ERROR_STOP on
\ir dispatcher-support.sql
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE race_fixture AS SELECT f.*, gen_random_uuid() AS player_id, NULL::uuid AS room_id FROM pg_temp.rules_fixture(2, 2045) f;
INSERT INTO public.players (id, first_name, last_name, position, eligible_positions, years_exp)
  SELECT player_id, 'Practice', 'Race', 'PG', ARRAY['PG'], 4 FROM race_fixture;
UPDATE race_fixture SET room_id = (public.create_mock_draft_room_atomic(league_id, member_ids[1], user_ids[1])).id;
SELECT public.join_mock_draft_room_atomic(room_id, member_ids[2], user_ids[2]) FROM race_fixture;
COMMIT;

DO $$
DECLARE
  f race_fixture;
  start_pid integer;
  delete_pid integer;
  nominator integer;
  nomination uuid;
  result text;
BEGIN
  SELECT * INTO f FROM race_fixture;
  start_pid := pg_temp.connect('start');
  delete_pid := pg_temp.connect('delete');
  PERFORM extensions.dblink_exec('start', 'BEGIN');
  PERFORM pg_temp.ask('start', format('SELECT public.start_mock_draft_room_atomic(%L, %L, %L)', f.room_id, f.member_ids[1], f.user_ids[1]));

  PERFORM extensions.dblink_send_query('delete', format('SELECT public.delete_mock_draft_room_atomic(%L, %L, %L)::text',
    f.room_id, f.member_ids[1], f.user_ids[1]));
  PERFORM pg_temp.wait_until_blocked(delete_pid, start_pid);

  nominator := pg_temp.ask('start', format('SELECT CASE member_id WHEN %L THEN 1 ELSE 2 END FROM public.draft_orders WHERE draft_id = %L AND position = 1',
    f.member_ids[1], f.room_id));
  nomination := pg_temp.ask('start', format('SELECT (public.create_auction_nomination_atomic(%L, %L, %L, %L)).id',
    f.room_id, f.member_ids[nominator], f.player_id, f.user_ids[nominator]));
  PERFORM pg_temp.ask('start', format('SELECT public.place_auction_bid_atomic(%L, %L, %L, 2, %L)',
    f.room_id, f.member_ids[3 - nominator], nomination, f.user_ids[3 - nominator]));
  PERFORM extensions.dblink_exec('start', 'COMMIT');

  BEGIN
    PERFORM * FROM extensions.dblink_get_result('delete') AS t(done text);
    result := 'deleted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    result := SQLSTATE;
  END;
  PERFORM extensions.dblink_disconnect('start'), extensions.dblink_disconnect('delete');
  PERFORM pg_temp.check_rules(result = 'PT409'
    AND EXISTS (SELECT FROM public.drafts WHERE id = f.room_id AND status = 'in_progress')
    AND (SELECT count(*) = 2 FROM public.draft_room_members WHERE draft_id = f.room_id)
    AND EXISTS (SELECT FROM public.bids WHERE nomination_id = nomination AND amount = 2),
    format('A Delete waiting behind Start keeps the live room and its bid; got %s', result));
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
BEGIN;
DELETE FROM public.drafts WHERE id = (SELECT room_id FROM race_fixture);
DELETE FROM public.leagues WHERE id = (SELECT league_id FROM race_fixture);
DELETE FROM public.players WHERE id = (SELECT player_id FROM race_fixture);
DELETE FROM auth.users WHERE id = ANY ((SELECT user_ids FROM race_fixture)::uuid[]);
COMMIT;
