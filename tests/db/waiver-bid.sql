BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  manager uuid;
  member uuid;
  original uuid := gen_random_uuid();
  replacement uuid := gen_random_uuid();
  target uuid := gen_random_uuid();
  claim uuid;
  bid_id uuid := gen_random_uuid();
  old_id uuid := gen_random_uuid();
  expected_drop uuid;
  scenario text;
BEGIN
  INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, injury_status, years_exp)
    VALUES (original, 'First', 'Drop', 'PG', ARRAY['PG'], NULL, 3),
           (replacement, 'Second', 'Drop', 'PG', ARRAY['PG'], NULL, 3),
           (target, 'New', 'Player', 'PG', ARRAY['PG'], 'Out', 0);

  FOREACH scenario IN ARRAY ARRAY['change', 'clear'] LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 9450);
    manager := f.user_ids[1];
    member := f.member_ids[1];
    expected_drop := CASE WHEN scenario = 'change' THEN replacement END;
    UPDATE public.leagues SET waiver_mode = 'faab', roster_size = 3, ir_slots = 1, taxi_slots = 1 WHERE id = f.league_id;
    INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
      VALUES (f.league_id, f.season_id, member, original, 'draft'), (f.league_id, f.season_id, member, replacement, 'draft');
    claim := public.create_waiver_claim_atomic(f.league_id, member, target, original, manager, 2);

    IF scenario = 'change' THEN
      PERFORM pg_temp.reject_rules(format('SELECT public.edit_waiver_bid_atomic(%L,%L,%L,4)', claim, member, f.user_ids[2]),
        'Access denied.', 'only the owner may bid');
      PERFORM pg_temp.reject_rules(format('SELECT public.edit_waiver_bid_atomic(%L,%L,%L,101)', claim, member, manager),
        '%available balance%', 'over-budget bid rejected');

      PERFORM set_config('request.headers', jsonb_build_object('x-request-id', old_id, 'x-request-actor', manager)::text, true);
      PERFORM public.edit_waiver_claim_atomic(claim, member, manager, original, 3);
      PERFORM set_config('request.headers', '', true);
      PERFORM public.edit_waiver_claim_atomic(claim, member, manager, NULL, 4, 2, true, false);
      PERFORM set_config('request.headers', jsonb_build_object('x-request-id', old_id, 'x-request-actor', manager)::text, true);
      PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 3, true, original);
      PERFORM pg_temp.check_rules((SELECT bid_amount = 4 AND drop_player_id IS NULL FROM public.waiver_claims WHERE id = claim),
        'retry across the API upgrade does not apply a committed edit again');

      PERFORM set_config('request.headers', jsonb_build_object('x-request-id', bid_id, 'x-request-actor', manager)::text, true);
      PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 5);
      PERFORM pg_temp.check_rules((SELECT to_ir AND NOT to_taxi AND bid_amount = 5 AND claim_order = 2 FROM public.waiver_claims WHERE id = claim),
        'bid leaves IR and priority unchanged');
      PERFORM set_config('request.headers', '', true);
      PERFORM public.edit_waiver_claim_atomic(claim, member, manager, NULL, 6, 3, false, true);
      PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 0);
      PERFORM pg_temp.check_rules((SELECT to_taxi AND NOT to_ir AND bid_amount = 0 AND claim_order = 3 FROM public.waiver_claims WHERE id = claim),
        'zero bid leaves taxi and priority unchanged');
    END IF;

    PERFORM public.edit_waiver_claim_atomic(claim, member, manager, expected_drop, 3, 4, false, false);
    PERFORM pg_temp.check_rules((SELECT drop_player_id IS NOT DISTINCT FROM expected_drop FROM public.waiver_claims WHERE id = claim),
      scenario || ': full edit stores the intended drop');
    PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 7, true, original);
    PERFORM pg_temp.check_rules((SELECT drop_player_id IS NOT DISTINCT FROM expected_drop AND bid_amount = 7 AND claim_order = 4
      FROM public.waiver_claims WHERE id = claim), scenario || ': queued legacy bid ignores the stale selection');
    PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 8);
    IF scenario = 'change' THEN
      PERFORM set_config('request.headers', jsonb_build_object('x-request-id', bid_id, 'x-request-actor', manager)::text, true);
      PERFORM public.edit_waiver_bid_atomic(claim, member, manager, 5);
      PERFORM pg_temp.reject_rules(format('SELECT public.edit_waiver_bid_atomic(%L,%L,%L,9)', claim, member, manager),
        'Request ID already belongs to another action.', 'same request ID cannot change the amount');
      PERFORM set_config('request.headers', '', true);
    END IF;
    UPDATE public.waiver_claims SET process_date = current_date - 1 WHERE id = claim;
    PERFORM pg_temp.reject_rules(format('SELECT public.edit_waiver_bid_atomic(%L,%L,%L,10)', claim, member, manager),
      '%cutoff%', scenario || ': late bid refused');
    PERFORM public.process_due_waiver_claims_atomic(current_date + 1, 100);
    PERFORM pg_temp.check_rules((SELECT status = 'succeeded' AND bid_amount = 8 AND claim_order = 4
      AND drop_player_id IS NOT DISTINCT FROM expected_drop FROM public.waiver_claims WHERE id = claim),
      scenario || ': settlement uses the latest bid and full edit');
    PERFORM pg_temp.check_rules((SELECT count(*) = CASE WHEN expected_drop IS NULL THEN 0 ELSE 1 END
      AND count(*) FILTER (WHERE player_id <> replacement) = 0 FROM public.waiver_wire_log WHERE league_id = f.league_id),
      scenario || ': only the chosen player goes on waivers');
    PERFORM pg_temp.check_rules((SELECT count(*) = 2 FROM public.roster_players WHERE member_id = member AND player_id IN (original, target)),
      scenario || ': the original drop stays alongside the newly won player');
  END LOOP;
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
