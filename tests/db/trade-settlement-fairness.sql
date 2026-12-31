BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  offered uuid := gen_random_uuid();
  requested uuid := gen_random_uuid();
  offer uuid;
  offers uuid[] := '{}';
  held uuid[];
  first_batch uuid[];
  second_batch uuid[];
  recipient uuid;
  manager uuid;
BEGIN
  -- The same injury report can invalidate an approved IR destination in many leagues at once.
  INSERT INTO players(id, first_name, last_name, position, eligible_positions, injury_status) VALUES
    (offered, 'Incoming', 'Guard', 'PG', ARRAY['PG'], 'Out'),
    (requested, 'Outgoing', 'Guard', 'PG', ARRAY['PG'], NULL);
  FOR i IN 1..54 LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 9654);
    UPDATE leagues SET ir_slots = 1, trade_veto_mode = 'commissioner', trade_veto_window_hours = 24
      WHERE id = f.league_id;
    UPDATE lineup_optimizer_settings SET enabled = false WHERE league_id = f.league_id;
    INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via) VALUES
      (f.league_id, f.season_id, f.member_ids[1], offered, 'draft'),
      (f.league_id, f.season_id, f.member_ids[2], requested, 'draft');
    offer := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2],
      ARRAY[offered], ARRAY[requested], '{}', '{}');
    PERFORM public.accept_trade_with_plan_atomic(offer, f.member_ids[2], f.user_ids[2], '{}',
      CASE WHEN i <= 50 THEN ARRAY[offered] ELSE '{}'::uuid[] END, '{}');
    offers := array_append(offers, offer);
    IF i <= 51 THEN
      UPDATE trades SET veto_window_expires_at = now() - make_interval(mins => 1 + (52 - i) / 2)
        WHERE id = offer;
    ELSIF i = 52 THEN
      UPDATE trades SET veto_window_expires_at = now() - interval '1 day' WHERE id = offer;
      UPDATE league_seasons SET is_current = false WHERE id = f.season_id;
    ELSIF i = 53 THEN
      UPDATE trades SET veto_window_expires_at = now() - interval '1 day' WHERE id = offer;
      UPDATE leagues SET status = 'archived' WHERE id = f.league_id;
    END IF;
  END LOOP;
  PERFORM pg_temp.check_rules((SELECT count(*) = 54 FROM trades WHERE id = ANY(offers) AND status = 'accepted'),
    'All trades were accepted while the player qualified for IR');
  SELECT array_agg(id ORDER BY veto_window_expires_at, proposed_at, id) INTO held
    FROM trades WHERE id = ANY(offers[1:50]);
  UPDATE players SET injury_status = NULL WHERE id = offered;

  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.process_due_accepted_trades_atomic(0)),
    'A zero budget takes no turns');
  SELECT array_agg(trade_id ORDER BY ordinality) INTO first_batch
    FROM public.process_due_accepted_trades_atomic(50) WITH ORDINALITY;
  PERFORM pg_temp.check_rules(first_batch = held AND (SELECT count(*) = 50 FROM trades
    WHERE id = ANY(held) AND status = 'accepted' AND jsonb_array_length(legality_issues) > 0),
    'The first 50 are held in deadline, proposal and ID order');

  SELECT array_agg(trade_id ORDER BY ordinality) INTO second_batch
    FROM public.process_due_accepted_trades_atomic(50) WITH ORDINALITY;
  RAISE NOTICE 'Second batch: % attempts, % repeated holds, trade 51: %',
    cardinality(second_batch), (SELECT count(*) FROM unnest(second_batch) id WHERE id = ANY(held)),
    (SELECT status FROM trades WHERE id = offers[51]);
  PERFORM pg_temp.check_rules(second_batch = held[1:49] || offers[51] AND EXISTS (
    SELECT FROM trades t JOIN roster_players r ON r.league_id = t.league_id AND r.member_id = t.recipient_member_id
    WHERE t.id = offers[51] AND t.status = 'completed' AND r.player_id = offered AND NOT r.is_on_ir),
    'Trade 51 settles in the second batch without another league repairing its hold');

  PERFORM pg_temp.check_rules((SELECT trade_id = held[50] AND status = 'deferred'
    FROM public.process_due_accepted_trades_atomic(1)), 'The hold skipped in batch two gets the next turn');
  PERFORM pg_temp.check_rules((SELECT count(*) = 100 FROM notification_outbox
    WHERE event_type = 'trade_needs_attention' AND data->>'tradeId' = ANY(held::text[])),
    'Repeated deferrals keep one attention notice per participant');
  SELECT t.recipient_member_id, m.user_id INTO STRICT recipient, manager
    FROM trades t JOIN league_members m ON m.id = t.recipient_member_id WHERE t.id = held[1];
  PERFORM public.set_trade_roster_plan_atomic(held[1], recipient, manager, '{}', '{}', '{}');
  PERFORM pg_temp.check_rules((SELECT trade_id = held[1] AND status = 'completed' AND error_code IS NULL
    AND participant_member_ids = ARRAY[proposer_member_id, recipient] FROM public.process_due_accepted_trades_atomic(1)),
    'A repaired plan settles on its turn with the worker participant list');
  UPDATE players SET injury_status = 'Out' WHERE id = offered;
  PERFORM pg_temp.check_rules((SELECT count(*) = 49 AND bool_and(status = 'completed')
    FROM public.process_due_accepted_trades_atomic(50)) AND NOT EXISTS (
    SELECT FROM trades WHERE id = ANY(offers[52:54]) AND status <> 'accepted'),
    'All remaining holds recover without edits; old seasons, archived leagues and open windows stay out');
  PERFORM pg_temp.check_rules((SELECT count(*) = 49 FROM trades t JOIN roster_players r
    ON r.league_id = t.league_id AND r.member_id = t.recipient_member_id
    WHERE t.id = ANY(held) AND t.status = 'completed' AND r.player_id = offered AND r.is_on_ir),
    'Recovered trades use the approved IR destination');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
