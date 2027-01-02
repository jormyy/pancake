-- A free agent nobody dropped has no waiver_wire_log row, so the winning claim itself has to show who was outbid.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE outbid_fixture AS SELECT f.*, gen_random_uuid() AS prior_season_id, gen_random_uuid() AS player_id FROM pg_temp.rules_fixture(4, 9601) f;
CREATE TEMP TABLE other_league AS SELECT * FROM pg_temp.rules_fixture(1, 9601);
UPDATE public.leagues SET waiver_mode='faab', faab_starting_budget=100 WHERE id IN (SELECT league_id FROM outbid_fixture UNION SELECT league_id FROM other_league);
INSERT INTO public.league_seasons(id, league_id, season_year, is_current) SELECT prior_season_id, league_id, 9600, false FROM outbid_fixture;
INSERT INTO public.faab_balances(league_id, league_season_id, member_id, balance)
  SELECT league_id, season_id, unnest(member_ids), 100 FROM outbid_fixture
  ON CONFLICT(league_id, league_season_id, member_id) DO UPDATE SET balance=100;
INSERT INTO public.notification_preferences(user_id, event_settings)
  SELECT user_ids[seat], '{"faab_outbid":true}' FROM outbid_fixture, unnest(ARRAY[1,2,4]) seat;

CREATE FUNCTION pg_temp.outbid(p_player uuid) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(member_id ORDER BY member_id), '{}') FROM public.notification_outbox WHERE event_type='faab_outbid' AND data->>'playerId'=p_player::text;
$$;
CREATE FUNCTION pg_temp.sorted(VARIADIC p_ids uuid[]) RETURNS uuid[] LANGUAGE sql AS $$ SELECT array_agg(id ORDER BY id) FROM unnest(p_ids) id; $$;
-- Settles real claims for one new player: seats 1 to 3 bid in turn and a NULL bid sits out.
CREATE FUNCTION pg_temp.settle(p_bids int[], p_dropped boolean DEFAULT false, p_first_balance int DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE f outbid_fixture; player uuid := gen_random_uuid();
BEGIN
  SELECT * INTO f FROM outbid_fixture;
  INSERT INTO public.players(id, first_name, last_name, position, eligible_positions) VALUES(player, 'Outbid', 'Target', 'PG', ARRAY['PG']);
  IF p_dropped THEN
    INSERT INTO public.waiver_wire_log(league_id, league_season_id, player_id, placed_on_waivers_at, clears_at)
      VALUES(f.league_id, f.season_id, player, now()-interval '3 days', now()-interval '1 day');
  END IF;
  FOR seat IN 1..3 LOOP
    CONTINUE WHEN p_bids[seat] IS NULL;
    PERFORM public.create_waiver_claim_atomic(f.league_id, f.member_ids[seat], player, NULL, f.user_ids[seat], p_bids[seat]);
  END LOOP;
  IF p_first_balance IS NOT NULL THEN UPDATE public.faab_balances SET balance=p_first_balance WHERE member_id=f.member_ids[1]; END IF;
  UPDATE public.waiver_wire_log SET clears_at=now()-interval '2 days' WHERE player_id=player;
  UPDATE public.waiver_claims SET process_date=(now() AT TIME ZONE 'America/Los_Angeles')::date-1 WHERE player_id=player;
  PERFORM * FROM public.process_due_waiver_claims_atomic(current_date);
  RETURN player;
END;
$$;

DO $$
DECLARE f outbid_fixture; player uuid; alert record; claimed text[];
BEGIN
  SELECT * INTO f FROM outbid_fixture;
  player := pg_temp.settle(ARRAY[30,20,10]);
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.waiver_wire_log WHERE player_id=player)
    AND (SELECT array_agg(status::text ORDER BY bid_amount DESC)=ARRAY['succeeded','failed_priority','failed_priority'] FROM public.waiver_claims WHERE player_id=player),
    'the highest bid wins a free agent who was never dropped');
  PERFORM pg_temp.check_rules(pg_temp.outbid(player)=pg_temp.sorted(f.member_ids[2], f.member_ids[3]),
    'both lower bids on an undropped free agent are told they were outbid; got '||cardinality(pg_temp.outbid(player)));
  PERFORM pg_temp.check_rules((SELECT array_agg(member_id ORDER BY member_id)=pg_temp.sorted(f.member_ids[2], f.member_ids[3])
    FROM public.notification_outbox WHERE event_type='waiver_claim_lost' AND data->>'playerId'=player::text), 'each lower bid keeps its regular lost result');
  FOR alert IN SELECT * FROM public.notification_outbox WHERE event_type='faab_outbid' AND data->>'playerId'=player::text LOOP
    PERFORM pg_temp.check_rules(alert.title='FAAB outbid' AND alert.body='You were outbid on the waiver wire.'
      AND (SELECT array_agg(key ORDER BY key)=ARRAY['claimId','leagueId','notificationEvent','playerId'] FROM jsonb_object_keys(alert.data) key)
      AND (SELECT member_id=alert.member_id FROM public.waiver_claims WHERE id::text=alert.data->>'claimId'),
      'an outbid alert names only its own claim, never the winner or the price: '||alert.id);
  END LOOP;
  SELECT array_agg(sent.member_id) INTO claimed FROM public.claim_notification_outbox_atomic(200,60) sent WHERE sent.data->>'notificationEvent'='faab_outbid';
  PERFORM pg_temp.check_rules(claimed=ARRAY[f.member_ids[2]::text] AND (SELECT suppression_reason='preferences_disabled' FROM public.notification_outbox
    WHERE event_type='faab_outbid' AND data->>'playerId'=player::text AND member_id=f.member_ids[3]), 'only the manager who asked for outbid alerts receives one');

  UPDATE public.waiver_claims SET status='pending' WHERE player_id=player AND member_id=f.member_ids[2];
  UPDATE public.waiver_claims SET status='failed_priority' WHERE player_id=player AND member_id=f.member_ids[2];
  PERFORM pg_temp.check_rules(cardinality(pg_temp.outbid(player))=2, 'settling the same claim again adds no second alert');
  UPDATE outbid_fixture SET player_id=player;

  player := pg_temp.settle(ARRAY[5,4,NULL], p_dropped => true);
  PERFORM pg_temp.check_rules((SELECT cleared_at=now() FROM public.waiver_wire_log WHERE player_id=player) AND pg_temp.outbid(player)=ARRAY[f.member_ids[2]],
    'a recently dropped player still alerts the lower bid once');
  player := pg_temp.settle(ARRAY[7,7,7]);
  PERFORM pg_temp.check_rules((SELECT count(*)=2 FROM public.waiver_claims WHERE player_id=player AND status='failed_priority') AND pg_temp.outbid(player)='{}',
    'losing a tie is not being outbid');
  player := pg_temp.settle(ARRAY[20,2,NULL], p_first_balance => 1);
  PERFORM pg_temp.check_rules((SELECT status='failed_priority' AND failure_reason LIKE 'Insufficient FAAB%' FROM public.waiver_claims WHERE player_id=player AND member_id=f.member_ids[1])
    AND (SELECT status='succeeded' FROM public.waiver_claims WHERE player_id=player AND member_id=f.member_ids[2]) AND pg_temp.outbid(player)='{}',
    'a higher bid that could not be paid was not outbid');
END;
$$;

-- The same losing row, changed one fact at a time beside the winner settled above.
DO $$
DECLARE f outbid_fixture; elsewhere other_league; scenario record; claim uuid; alerts int;
BEGIN
  SELECT * INTO f FROM outbid_fixture;
  SELECT * INTO elsewhere FROM other_league;
  ALTER TABLE public.waiver_claims DISABLE TRIGGER assert_current_season_for_pending_waiver_claim;
  FOR scenario IN SELECT * FROM (VALUES
    ('a lower bid in the same settlement', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'failed_priority', now(), 'faab', 1),
    ('a claim that failed on roster space', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'failed_roster', now(), 'faab', 0),
    ('a cancelled claim', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'cancelled', now(), 'faab', 0),
    ('a claim settled before the winner', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'failed_priority', now()-interval '1 day', 'faab', 0),
    ('a claim settled after the winner', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'failed_priority', now()+interval '1 day', 'faab', 0),
    ('a claim from an earlier season', f.league_id, f.prior_season_id, f.member_ids[4], f.player_id, 'failed_priority', now(), 'faab', 0),
    ('a claim in another league', elsewhere.league_id, elsewhere.season_id, elsewhere.member_ids[1], f.player_id, 'failed_priority', now(), 'faab', 0),
    ('a claim in a league without bids', f.league_id, f.season_id, f.member_ids[4], f.player_id, 'failed_priority', now(), 'rolling', 0)
  ) AS t(label, league_id, season_id, member_id, player_id, status, settled_at, mode, expected) LOOP
    UPDATE public.leagues SET waiver_mode=scenario.mode WHERE id=f.league_id;
    INSERT INTO public.waiver_claims(league_id, league_season_id, member_id, player_id, priority_at_submission, process_date, bid_amount)
      VALUES(scenario.league_id, scenario.season_id, scenario.member_id, scenario.player_id, 1, current_date, 1) RETURNING id INTO claim;
    UPDATE public.waiver_claims SET status=scenario.status::public.waiver_claim_status, processed_at=scenario.settled_at WHERE id=claim;
    SELECT count(*) INTO alerts FROM public.notification_outbox WHERE event_type='faab_outbid' AND data->>'claimId'=claim::text;
    PERFORM pg_temp.check_rules(alerts=scenario.expected, format('%s gets %s outbid alert; got %s', scenario.label, scenario.expected, alerts));
  END LOOP;
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
