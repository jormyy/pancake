-- Neither a pre-2.7.2 Taxi plan nor an incomplete participant list may block other leagues.
BEGIN;
\ir rules-support.sql
DO $$
DECLARE
  f record;
  offered uuid := gen_random_uuid();
  retained uuid := gen_random_uuid();
  deals uuid[] := '{}';
  plan jsonb := jsonb_build_array(jsonb_build_object('playerId', retained, 'destination', 'taxi'));
  outcomes text[];
  failures text[];
BEGIN
  INSERT INTO players(id, first_name, last_name, position, eligible_positions, years_exp) VALUES
    (offered, 'Jordan', 'Bell', 'PF', ARRAY['PF'], 4), (retained, 'Isaiah', 'Collier', 'PG', ARRAY['PG'], 0);
  FOR i IN 1..4 LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 2027);
    UPDATE leagues SET taxi_slots = 2, trade_veto_mode = 'commissioner', trade_veto_window_hours = 24
      WHERE id = f.league_id;
    INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via) VALUES
      (f.league_id, f.season_id, f.member_ids[1], offered, 'draft'),
      (f.league_id, f.season_id, f.member_ids[2], retained, 'draft');
    deals[i] := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2],
      ARRAY[offered], '{}', '{}', '{}', p_request_faab_amount => 7);
    PERFORM public.accept_trade_with_plan_atomic(deals[i], f.member_ids[2], f.user_ids[2], '{}', '{}', '{}');
    UPDATE trades SET veto_window_expires_at = now() - make_interval(mins => 5 - i) WHERE id = deals[i];
    IF i = 2 THEN
      UPDATE trade_participants SET roster_moves = plan WHERE trade_id = deals[i] AND member_id = f.member_ids[2];
    ELSIF i = 3 THEN
      -- A partial historical offer has no routed terms and only one participant.
      -- Both completion and the hold's roster preview need the missing team.
      DELETE FROM trade_items WHERE trade_id = deals[i];
      DELETE FROM trade_participants WHERE trade_id = deals[i] AND member_id = f.member_ids[2];
    END IF;
  END LOOP;

  SELECT array_agg(status ORDER BY array_position(deals, trade_id)), array_agg(error_code ORDER BY array_position(deals, trade_id))
    INTO outcomes, failures FROM public.process_due_accepted_trades_atomic() WHERE trade_id = ANY(deals);
  PERFORM pg_temp.check_rules(outcomes = ARRAY['completed','deferred','deferred','completed']
    AND failures = ARRAY[NULL,'PT422','22023',NULL], 'Only the invalid trades defer with their original codes');
  PERFORM pg_temp.check_rules(EXISTS (SELECT FROM trades t JOIN trade_participants p ON p.trade_id = t.id
    WHERE t.id = deals[2] AND t.status = 'accepted' AND p.roster_moves = plan
      AND t.legality_issues @> '[{"rule":"taxi_incoming_only"}]' AND t.completion_failure_reason LIKE '%Taxi%')
    AND NOT EXISTS (SELECT FROM roster_transactions WHERE related_trade_id = deals[2]),
    'The accepted plan stays intact with a visible Taxi issue and no transfers');
  PERFORM pg_temp.check_rules((SELECT status = 'accepted' AND legality_issues#>>'{0,rule}' = 'execution'
    AND legality_issues#>>'{0,message}' = completion_failure_reason AND completion_failure_reason LIKE '%Review%'
    FROM trades WHERE id = deals[3]), 'An unreadable preview still leaves a reason for review');
  PERFORM public.process_due_accepted_trades_atomic();
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 AND count(DISTINCT member_id) = 2 FROM notification_outbox
    WHERE event_type = 'trade_needs_attention' AND data->>'tradeId' = deals[2]::text)
    AND (SELECT count(*) = 1 FROM notification_outbox WHERE event_type = 'trade_needs_attention' AND data->>'tradeId' = deals[3]::text),
    'Retry keeps one attention notice per participant');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
