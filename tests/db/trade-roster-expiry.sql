-- A player becoming healthy after acceptance must not tie up either roster indefinitely.
BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  offered uuid := gen_random_uuid();
  recovered uuid := gen_random_uuid();
  incoming uuid;
  requested uuid := gen_random_uuid();
  deals uuid[] := '{}';
  cutoff timestamptz := now() - interval '48 hours';
  outcomes text[];
  tipoff uuid := gen_random_uuid();
BEGIN
  INSERT INTO players(id, first_name, last_name, position, eligible_positions, injury_status) VALUES
    (offered, 'Andre', 'Wells', 'PG', ARRAY['PG'], 'Out'),
    (recovered, 'Aaron', 'Ford', 'SG', ARRAY['SG'], 'Out'),
    (requested, 'Devon', 'Young', 'PG', ARRAY['PG'], NULL);
  UPDATE players SET years_exp = 0, nba_team = 'ZGL' WHERE id = offered;
  FOR i IN 1..3 LOOP
    incoming := CASE WHEN i = 2 THEN recovered ELSE offered END;
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 2027);
    UPDATE leagues SET ir_slots = 1, taxi_slots = 1, trade_veto_mode = 'commissioner', trade_veto_window_hours = 24
      WHERE id = f.league_id;
    INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via) VALUES
      (f.league_id, f.season_id, f.member_ids[1], incoming, 'draft'),
      (f.league_id, f.season_id, f.member_ids[2], requested, 'draft');
    deals[i] := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2],
      ARRAY[incoming], ARRAY[requested], '{}', '{}');
    PERFORM public.accept_trade_with_plan_atomic(deals[i], f.member_ids[2], f.user_ids[2], '{}', ARRAY[incoming], '{}');
  END LOOP;
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.process_due_accepted_trades_atomic() WHERE trade_id = ANY(deals)),
    'The roster check waits for review to close');
  UPDATE trades SET veto_window_expires_at = now() - interval '30 days' WHERE id = ANY(deals);
  INSERT INTO private.trade_settlement_retries(trade_id, last_attempt_at) VALUES (deals[1], now() - interval '7 days');
  PERFORM public.hold_trade_for_legality_atomic(deals[1], 'The league is busy. Try this trade again.');
  PERFORM pg_temp.check_rules((SELECT roster_held_since IS NULL FROM private.trade_settlement_retries WHERE trade_id = deals[1]),
    'An execution failure with a legal roster does not start the clock');
  UPDATE players SET injury_status = NULL WHERE id IN (offered, recovered);
  PERFORM pg_temp.check_rules((SELECT count(*) = 3 FROM public.process_due_accepted_trades_atomic()
    WHERE trade_id = ANY(deals) AND status = 'deferred'), 'Neither an old review deadline nor an earlier retry consumes the grace period');
  PERFORM pg_temp.check_rules((SELECT count(*) = 3 FROM private.trade_settlement_retries
    WHERE trade_id = ANY(deals) AND roster_held_since = now()), 'Only the first confirmed roster issue starts the clock');

  -- Move the stored start, not the transaction clock, so both sides of the boundary are exact.
  UPDATE private.trade_settlement_retries SET roster_held_since = cutoff + interval '1 microsecond' WHERE trade_id = ANY(deals);
  PERFORM public.process_due_accepted_trades_atomic();
  PERFORM pg_temp.check_rules((SELECT count(*) = 3 FROM private.trade_settlement_retries r JOIN trades t ON t.id = r.trade_id
    WHERE t.id = ANY(deals) AND t.status = 'accepted' AND r.roster_held_since = cutoff + interval '1 microsecond'),
    'A last-minute retry neither cancels nor restarts the clock');
  PERFORM public.set_trade_roster_plan_atomic(deals[3], f.member_ids[2], f.user_ids[2], ARRAY[offered], '{}', '{}');
  PERFORM pg_temp.check_rules((SELECT roster_held_since IS NULL FROM private.trade_settlement_retries WHERE trade_id = deals[3]),
    'Fixing the plan ends the hold before the next worker visit');
  INSERT INTO nba_games(id, season_year, week_number, game_date, home_team, away_team, status, nba_game_id, game_time)
    VALUES(tipoff, 2027, 1, (now() AT TIME ZONE 'America/New_York')::date, 'ZGL', 'ZGX', 'InProgress', '0099162001', now() - interval '1 hour');
  UPDATE private.trade_settlement_retries SET roster_held_since = cutoff WHERE trade_id = ANY(deals[1:2]);
  UPDATE players SET injury_status = 'Out' WHERE id = recovered;
  SELECT array_agg(status ORDER BY array_position(deals, trade_id)) INTO outcomes
    FROM public.process_due_accepted_trades_atomic() WHERE trade_id = ANY(deals);
  PERFORM pg_temp.check_rules(outcomes = ARRAY['expired_terminal_failure', 'completed', 'deferred'],
    'At 48 hours only the still-illegal trade expires; recovered eligibility wins and the live game waits');
  PERFORM pg_temp.check_rules((SELECT roster_held_since IS NULL FROM private.trade_settlement_retries WHERE trade_id = deals[3]),
    'Waiting for tipoff restrictions to clear does not start a roster clock');
  DELETE FROM nba_games WHERE id = tipoff;
  PERFORM pg_temp.check_rules((SELECT status = 'completed' FROM public.process_due_accepted_trades_atomic() WHERE trade_id = deals[3]),
    'The repaired plan settles after the game');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.process_due_accepted_trades_atomic() WHERE trade_id = ANY(deals))
    AND (SELECT count(*) = 2 FROM trades t JOIN roster_players r ON r.league_season_id = t.league_season_id
      AND r.member_id = t.recipient_member_id AND r.player_id IN (offered, recovered)
      WHERE t.id = ANY(deals[2:3]) AND t.status = 'completed' AND r.is_on_ir = (t.id = deals[2]) AND r.is_on_taxi = (t.id = deals[3])),
    'A later pass leaves the two completed trades in the approved slots');
  PERFORM pg_temp.check_rules((SELECT status = 'expired' AND completed_at IS NULL FROM trades WHERE id = deals[1])
    AND NOT EXISTS (SELECT FROM roster_transactions WHERE related_trade_id = deals[1])
    AND NOT EXISTS (SELECT FROM trade_items i JOIN trades t ON t.id = i.trade_id
      CROSS JOIN LATERAL private.locked_assets(t.league_id, t.league_season_id, i.from_member_id) a
      WHERE t.id = deals[1] AND a.asset_id = i.player_id)
    AND NOT EXISTS (SELECT FROM private.trade_settlement_retries WHERE trade_id = ANY(deals)),
    'Expiry releases both players without transferring them or retaining a retry');
  PERFORM pg_temp.check_rules((SELECT count(*) = 1 FROM league_activity WHERE related_trade_id = deals[1] AND event_type = 'trade_completion_failed')
    AND (SELECT count(DISTINCT member_id) = 2 AND count(*) = 2 FROM notification_outbox
      WHERE event_type = 'trade_completion_failed' AND data->>'tradeId' = deals[1]::text),
    'One expiration reaches both managers once');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
