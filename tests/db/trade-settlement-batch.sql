BEGIN;
\ir rules-support.sql

-- Failing after the owner changes tests rollback, not just early rejection of a locked player.
CREATE FUNCTION pg_temp.fail_reserved_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.transaction_type = 'trade_in' AND NEW.related_trade_id::text = current_setting('pancake.test_reserved_trade', true) THEN
    RAISE EXCEPTION 'Fixture asset is reserved by another trade.' USING ERRCODE = 'PA004';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER test_reserved_transfer AFTER INSERT ON public.roster_transactions
  FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_reserved_transfer();

CREATE TEMP TABLE batch_cases(scenario text PRIMARY KEY, offer uuid, incoming uuid, recipient uuid);
DO $$
DECLARE
  f record;
  offered uuid;
  requested uuid;
  t uuid;
  scenario text;
  scenarios text[] := ARRAY['incoming IR', 'reserved', 'regular'];
BEGIN
  FOREACH scenario IN ARRAY scenarios LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 9650 + array_position(scenarios, scenario));
    UPDATE leagues SET allow_inactive_trades = false, ir_slots = 1, trade_veto_mode = 'commissioner', trade_veto_window_hours = 24
      WHERE id = f.league_id;
    UPDATE lineup_optimizer_settings SET enabled = false WHERE league_id = f.league_id;
    offered := gen_random_uuid(); requested := gen_random_uuid();
    INSERT INTO players(id, first_name, last_name, position, eligible_positions, injury_status) VALUES
      (offered, 'Offered', scenario, 'PG', ARRAY['PG'], 'Out'),
      (requested, 'Requested', scenario, 'PG', ARRAY['PG'], NULL);
    INSERT INTO roster_players(league_id, league_season_id, member_id, player_id, acquired_via, acquired_at) VALUES
      (f.league_id, f.season_id, f.member_ids[1], offered, 'draft', now() - interval '1 week'),
      (f.league_id, f.season_id, f.member_ids[2], requested, 'draft', now() - interval '1 week');
    t := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], ARRAY[offered], ARRAY[requested], '{}', '{}');
    PERFORM public.accept_trade_with_plan_atomic(t, f.member_ids[2], f.user_ids[2], '{}',
      CASE WHEN scenario = 'incoming IR' THEN ARRAY[offered] ELSE '{}'::uuid[] END, '{}');
    UPDATE trades SET veto_window_expires_at = now() - make_interval(mins => 4 - array_position(scenarios, scenario))
      WHERE id = t AND status = 'accepted';
    PERFORM pg_temp.check_rules(FOUND, scenario || ': accepted before processing');
    INSERT INTO batch_cases VALUES(scenario, t, offered, f.member_ids[2]);
    IF scenario = 'reserved' THEN
      PERFORM set_config('pancake.test_reserved_trade', t::text, true);
      INSERT INTO notification_outbox(dedupe_key, member_id, event_type, category, title, body, data, available_at)
      VALUES('batch-check:' || t, f.member_ids[1], 'trade_completed', 'trade', 'Earlier trade', 'Check your roster.',
        jsonb_build_object('leagueId', f.league_id), now() - interval '1 hour');
    END IF;
  END LOOP;
END;
$$;

CREATE TEMP TABLE batch_results AS SELECT * FROM public.process_due_accepted_trades_atomic(50);
SELECT c.scenario, result.status, result.error_code, roster.is_on_ir, roster.acquired_at = now() AS new_acquisition
FROM batch_cases c JOIN batch_results result ON result.trade_id = c.offer
JOIN roster_players roster ON roster.player_id = c.incoming ORDER BY c.scenario;

DO $$
DECLARE
  blocked uuid := (SELECT offer FROM batch_cases WHERE scenario = 'reserved');
  v_notice record;
BEGIN
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 FROM batch_cases c
    JOIN batch_results result ON result.trade_id = c.offer AND result.status = 'completed'
    JOIN trades t ON t.id = c.offer AND t.status = 'completed'
    JOIN roster_players roster ON roster.player_id = c.incoming AND roster.member_id = c.recipient
    JOIN roster_transactions tx ON tx.related_trade_id = c.offer AND tx.player_id = c.incoming AND tx.transaction_type = 'trade_in'
    WHERE c.scenario <> 'reserved' AND roster.is_on_ir = (c.scenario = 'incoming IR') AND NOT roster.is_on_taxi
      AND roster.acquired_at = tx.occurred_at AND tx.occurred_at = t.completed_at),
    'Both other leagues settle in the approved slots with a fresh ownership timestamp');
  PERFORM pg_temp.check_rules((SELECT count(*) = 1 FROM batch_cases c
    JOIN roster_transactions ir ON ir.related_trade_id = c.offer AND ir.transaction_type = 'ir_designate'
    JOIN roster_transactions tx ON tx.related_trade_id = c.offer AND tx.transaction_type = 'trade_in'
      AND tx.player_id = ir.player_id AND tx.member_id = ir.member_id
    WHERE c.scenario = 'incoming IR' AND ir.player_id = c.incoming AND ir.member_id = c.recipient
      AND ir.occurred_at >= tx.occurred_at + interval '1 millisecond'),
    'Incoming IR is recorded after trade-in at scorer precision');
  PERFORM pg_temp.check_rules(EXISTS(SELECT FROM batch_results result JOIN trades t ON t.id = result.trade_id
    WHERE t.id = blocked AND t.status = 'accepted' AND result.status = 'deferred' AND result.error_code = 'PA004'
      AND jsonb_array_length(t.legality_issues) > 0), 'Only the conflicting trade waits for repair');
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 FROM trade_items item JOIN roster_players roster
    ON roster.player_id = item.player_id AND roster.member_id = item.from_member_id
    WHERE item.trade_id = blocked AND roster.acquired_via = 'draft')
    AND NOT EXISTS(SELECT FROM roster_transactions WHERE related_trade_id = blocked), 'No partial transfer survives');
  SELECT claimed.* INTO STRICT v_notice FROM public.claim_notification_outbox_atomic(200, 60) claimed
    JOIN notification_outbox queued ON queued.id = claimed.id WHERE queued.dedupe_key = 'batch-check:' || blocked;
  PERFORM pg_temp.check_rules(public.notif_admit_delivery_atomic(v_notice.id, v_notice.claim_token), 'Pending delivery remains admissible');
  PERFORM pg_temp.check_rules(public.complete_notification_outbox_atomic(v_notice.id, v_notice.claim_token), 'Pending delivery can finish');
  PERFORM set_config('pancake.test_reserved_trade', '', true);
  PERFORM pg_temp.check_rules((SELECT status = 'completed' FROM public.process_due_accepted_trades_atomic(50) WHERE trade_id = blocked),
    'The deferred trade settles on retry');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
