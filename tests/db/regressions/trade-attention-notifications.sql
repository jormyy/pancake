BEGIN;
\ir ../rules-support.sql

DO $$
DECLARE
  f record;
  other_f record;
  p uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  held_trade uuid;
  claim_complete uuid;
  claim_trigger uuid;
  trade_complete uuid;
  trade_trigger uuid;
  trade_expire uuid;
  trade_stale uuid;
  trade_guard uuid;
  trade_flag text;
  draft_same uuid := gen_random_uuid();
  draft_other uuid := gen_random_uuid();
  draft_synthetic uuid := gen_random_uuid();
  pick_same uuid := gen_random_uuid();
  pick_other uuid := gen_random_uuid();
  pick_unknown uuid := gen_random_uuid();
  pick_synthetic uuid := gen_random_uuid();
  deleted_league uuid := gen_random_uuid();
  deleted_member uuid := gen_random_uuid();
  outbox_missing uuid;
  outbox_null uuid;
  outbox_blank uuid;
  outbox_same uuid;
  outbox_foreign uuid;
  outbox_admit_foreign uuid;
  outbox_forged_trade uuid;
  outbox_deleted uuid;
  stale_id uuid;
  stale_token uuid;
  claimed_row record;
  claimed_count int;
  opt_mode text;
  attention_id uuid;
  trade_ctid_before tid;
  trade_ctid_after tid;
  stale_state text;
BEGIN
  DELETE FROM public.notification_outbox;

  -- 1. trade_needs_attention catalog registration and end-to-end hold -> claim -> admit -> deliver
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notif_event_catalog
     WHERE event_type = 'trade_needs_attention'
       AND category = 'trade'
       AND default_enabled = true
       AND legacy_column = 'trade_enabled'
       AND NULLIF(BTRIM(label), '') IS NOT NULL
  ), 'trade_needs_attention is registered in notif_event_catalog with trade defaults');

  SELECT * INTO f FROM pg_temp.rules_fixture(2, 9595);
  SELECT * INTO other_f FROM pg_temp.rules_fixture(2, 9596);
  UPDATE public.leagues
     SET roster_size = 2, ir_slots = 1, taxi_slots = 1, allow_inactive_trades = true,
         trade_veto_mode = 'commissioner', trade_veto_window_hours = 24
   WHERE id = f.league_id;

  INSERT INTO public.players(id, first_name, last_name, position, eligible_positions, years_exp, career_regular_season_games, injury_status)
  SELECT id, 'Alert', 'Player ' || n, 'PG', ARRAY['PG'], 0, 0, 'Out'
  FROM unnest(p) WITH ORDINALITY AS ids(id, n);

  INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via, is_on_ir)
  VALUES
    (f.league_id, f.season_id, f.member_ids[1], p[1], 'draft', true),
    (f.league_id, f.season_id, f.member_ids[1], p[2], 'draft', false),
    (f.league_id, f.season_id, f.member_ids[2], p[3], 'draft', false);

  held_trade := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], ARRAY[p[1]], ARRAY[p[3]], '{}', '{}');
  PERFORM public.set_trade_roster_plan_atomic(held_trade, f.member_ids[1], f.user_ids[1], ARRAY[p[3]], '{}', '{}');
  PERFORM public.accept_trade_atomic(held_trade, f.member_ids[2]);
  UPDATE public.trades SET veto_window_expires_at = now() - interval '1 minute' WHERE id = held_trade;
  UPDATE public.players SET years_exp = 3, career_regular_season_games = 65 WHERE id = p[3];
  PERFORM public.complete_accepted_trade_atomic(held_trade);

  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
       AND data->>'leagueId' = f.league_id::text
  ), 'hold_trade_for_legality_atomic stores leagueId on trade_needs_attention rows');

  claimed_count := 0;
  FOR claimed_row IN
    SELECT * FROM public.claim_notification_outbox_atomic(200, 60)
     WHERE data->>'tradeId' = held_trade::text
       AND data->>'notificationEvent' = 'trade_needs_attention'
  LOOP
    claimed_count := claimed_count + 1;
    PERFORM pg_temp.check_rules(claimed_row.data->>'leagueId' = f.league_id::text, 'claimed trade_needs_attention #' || claimed_count || ' preserves leagueId');
    PERFORM pg_temp.check_rules(public.notif_admit_delivery_atomic(claimed_row.id, claimed_row.claim_token), 'claimed trade_needs_attention #' || claimed_count || ' passes send-time admission');
    PERFORM pg_temp.check_rules(public.complete_notification_outbox_atomic(claimed_row.id, claimed_row.claim_token), 'claimed trade_needs_attention #' || claimed_count || ' completes');
  END LOOP;
  PERFORM pg_temp.check_rules(claimed_count = 2, 'both trade_needs_attention rows are claimed and not suppressed');

  -- 2. Retry deduplication, no-op trades update skip, volatile suggestedMoves, 60-day retention, new issue, partial repair
  SELECT ctid INTO trade_ctid_before FROM public.trades WHERE id = held_trade;
  PERFORM * FROM public.process_due_accepted_trades_atomic(50);
  SELECT ctid INTO trade_ctid_after FROM public.trades WHERE id = held_trade;
  PERFORM pg_temp.check_rules(trade_ctid_after = trade_ctid_before, 'identical 1-minute retry skips no-op UPDATE trades');
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
  ), '1-minute retry inserts zero duplicate trade_needs_attention rows');

  -- Mutate team name and unrelated rostered player injury status (changing copy and suggestedMoves) without adding any new structural issue.
  UPDATE public.league_members SET team_name = 'Renamed Team One' WHERE id = f.member_ids[1];
  INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via, is_on_ir)
  VALUES (f.league_id, f.season_id, f.member_ids[1], p[6], 'draft', false);
  UPDATE public.players SET injury_status = NULL WHERE id = p[6];
  PERFORM public.hold_trade_for_legality_atomic(held_trade, NULL);
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
  ), 'volatile suggestedMoves and copy changes insert zero duplicate trade_needs_attention rows');
  DELETE FROM public.roster_players WHERE league_season_id = f.season_id AND member_id = f.member_ids[1] AND player_id = p[6];

  -- Simulate 60-day outbox retention deleting prior delivered alerts, then retry again.
  UPDATE public.notification_outbox
     SET created_at = now() - interval '61 days',
         delivered_at = now() - interval '61 days'
   WHERE event_type = 'trade_needs_attention'
     AND data->>'tradeId' = held_trade::text;
  PERFORM private.retain_notification_outbox(now());
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 0
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
  ), '60-day retention removes old delivered trade_needs_attention rows');
  PERFORM * FROM public.process_due_accepted_trades_atomic(50);
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 0
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
  ), '1-minute retry after 60-day retention inserts zero repeat alerts when structural issues are unchanged');

  -- Introducing a genuinely new structural issue (shrinking roster_size so active_slots fails too) emits one fresh alert per participant.
  UPDATE public.leagues SET roster_size = 0 WHERE id = f.league_id;
  PERFORM public.hold_trade_for_legality_atomic(held_trade, NULL);
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
       AND suppressed_at IS NULL
  ), 'a genuinely new structural issue emits fresh trade_needs_attention rows');
  -- Partial repair (removing active_slots while taxi_eligibility remains) updates legality_issues without emitting a duplicate alert.
  UPDATE public.leagues SET roster_size = 2 WHERE id = f.league_id;
  PERFORM public.hold_trade_for_legality_atomic(held_trade, NULL);
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = held_trade::text
  ), 'partial repair leaving an existing structural issue emits zero repeat alerts');
  DELETE FROM public.notification_outbox WHERE data->>'tradeId' = held_trade::text;

  -- 3. Opt-out matrix for trade_needs_attention (event, category, legacy, master)
  FOREACH opt_mode IN ARRAY ARRAY['event', 'category', 'legacy', 'master'] LOOP
    INSERT INTO public.notification_preferences(user_id, trade_enabled, waiver_enabled, draft_enabled, activity_enabled, master_enabled, category_settings, event_settings)
    VALUES (
      f.user_ids[1],
      opt_mode <> 'legacy',
      true, true, true,
      opt_mode <> 'master',
      CASE WHEN opt_mode = 'category' THEN '{"trade":false}'::jsonb ELSE '{}'::jsonb END,
      CASE WHEN opt_mode = 'event' THEN '{"trade_needs_attention":false}'::jsonb ELSE '{}'::jsonb END
    )
    ON CONFLICT (user_id) DO UPDATE
      SET trade_enabled = EXCLUDED.trade_enabled,
          master_enabled = EXCLUDED.master_enabled,
          category_settings = EXCLUDED.category_settings,
          event_settings = EXCLUDED.event_settings;

    INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
    VALUES ('optout:' || opt_mode || ':' || held_trade, f.member_ids[1], 'trade_needs_attention',
      'Trade needs attention', 'Fix your roster.', jsonb_build_object('tradeId', held_trade, 'leagueId', f.league_id), 'trade')
    RETURNING id INTO attention_id;

    PERFORM pg_temp.check_rules(NOT EXISTS (
      SELECT 1 FROM public.claim_notification_outbox_atomic(200, 60) WHERE id = attention_id
    ), 'opted-out trade_needs_attention is not claimed under ' || opt_mode);
    PERFORM pg_temp.check_rules(EXISTS (
      SELECT 1 FROM public.notification_outbox
       WHERE id = attention_id
         AND suppressed_at IS NOT NULL
         AND suppression_reason = 'preferences_disabled'
    ), 'opted-out trade_needs_attention is durably suppressed under ' || opt_mode);
  END LOOP;
  DELETE FROM public.notification_preferences WHERE user_id = f.user_ids[1];

  -- 4. Staleness checks for trade_needs_attention (invalid tradeId, repaired, completed, withdrawn, vetoed, expired, cross-league tradeId)
  PERFORM pg_temp.check_rules(
    private.notif_is_stale('trade_needs_attention', '{"tradeId":"not-a-uuid"}'::jsonb)
    AND private.notif_is_stale('trade_needs_attention', '{}'::jsonb),
    'invalid or missing tradeId is stale for trade_needs_attention'
  );
  PERFORM pg_temp.check_rules(
    NOT private.notif_is_stale('trade_needs_attention', jsonb_build_object('tradeId', held_trade, 'leagueId', f.league_id))
    AND NOT private.notif_is_stale('trade_needs_attention', jsonb_build_object('tradeId', held_trade)),
    'active held trade is not stale for trade_needs_attention'
  );
  PERFORM pg_temp.check_rules(
    private.notif_is_stale('trade_needs_attention', jsonb_build_object('tradeId', held_trade, 'leagueId', other_f.league_id)),
    'forged cross-league tradeId is stale for trade_needs_attention'
  );

  -- Claim while illegal, then repair legality_issues before send-time admission -> notif_admit_delivery_atomic suppresses as stale.
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('stale:admit-repaired:' || held_trade, f.member_ids[1], 'trade_needs_attention',
    'Trade needs attention', 'Fix your roster.', jsonb_build_object('tradeId', held_trade, 'leagueId', f.league_id), 'trade')
  RETURNING id INTO stale_id;
  SELECT claim_token INTO stale_token FROM public.claim_notification_outbox_atomic(200, 60) WHERE id = stale_id;
  PERFORM pg_temp.check_rules(stale_token IS NOT NULL, 'live attention alert claims before trade repair');
  UPDATE public.trades SET legality_issues = '[]'::jsonb, completion_failure_reason = NULL WHERE id = held_trade;
  PERFORM pg_temp.check_rules(NOT public.notif_admit_delivery_atomic(stale_id, stale_token), 'repaired trade fails send-time admission');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = stale_id AND suppressed_at IS NOT NULL AND suppression_reason = 'stale'
  ), 'repaired trade is durably suppressed as stale at admission');

  -- Claim-time staleness across repaired, completed, withdrawn, vetoed, and expired states.
  FOREACH stale_state IN ARRAY ARRAY['repaired', 'completed', 'withdrawn', 'vetoed', 'expired'] LOOP
    trade_stale := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], '{}', '{}', '{}', '{}', NULL, NULL, 1, 1);
    PERFORM public.accept_trade_atomic(trade_stale, f.member_ids[2]);
    IF stale_state = 'repaired' THEN
      UPDATE public.trades SET legality_issues = '[]'::jsonb WHERE id = trade_stale;
    ELSE
      UPDATE public.trades
         SET status = stale_state::public.trade_status,
             legality_issues = '[{"rule":"execution"}]'::jsonb
       WHERE id = trade_stale;
    END IF;
    INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
    VALUES ('stale:' || stale_state || ':' || trade_stale, f.member_ids[1], 'trade_needs_attention',
      'Trade needs attention', 'Fix your roster.', jsonb_build_object('tradeId', trade_stale, 'leagueId', f.league_id), 'trade')
    RETURNING id INTO stale_id;
    PERFORM pg_temp.check_rules(NOT EXISTS (
      SELECT 1 FROM public.claim_notification_outbox_atomic(200, 60) WHERE id = stale_id
    ), 'resolved trade_needs_attention is not claimed when ' || stale_state);
    PERFORM pg_temp.check_rules(EXISTS (
      SELECT 1 FROM public.notification_outbox
       WHERE id = stale_id AND suppressed_at IS NOT NULL AND suppression_reason = 'stale'
    ), 'resolved trade_needs_attention is durably suppressed as stale when ' || stale_state);
  END LOOP;

  -- Restore held_trade to withdrawn so its roster locks release cleanly for subsequent fixtures.
  UPDATE public.trades SET status = 'withdrawn' WHERE id = held_trade;

  -- 5. All remaining direct outbox inserters + same-league recipient guards
  DELETE FROM public.roster_players WHERE league_season_id = f.season_id;
  UPDATE public.players SET years_exp = 0, career_regular_season_games = 0, injury_status = 'Out' WHERE id = ANY(p);
  UPDATE public.leagues SET roster_size = 5, ir_slots = 2, taxi_slots = 2, allow_inactive_trades = true WHERE id = f.league_id;
  INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
  VALUES
    (f.league_id, f.season_id, f.member_ids[1], p[1], 'draft'),
    (f.league_id, f.season_id, f.member_ids[1], p[4], 'draft');
  INSERT INTO public.waiver_wire_log(league_id, league_season_id, player_id, clears_at)
  VALUES
    (f.league_id, f.season_id, p[2], now() + interval '48 hours'),
    (f.league_id, f.season_id, p[5], now() + interval '48 hours');

  claim_complete := public.create_waiver_claim_atomic(f.league_id, f.member_ids[1], p[2], p[1], f.user_ids[1]);
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE public.trade_items DISABLE TRIGGER guard_trade_item_plan_reservations;
  SET CONSTRAINTS ALL DEFERRED;
  trade_complete := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], ARRAY[p[1]], '{}', '{}', '{}', NULL, NULL, 0, 1);
  PERFORM public.set_trade_roster_plan_atomic(trade_complete, f.member_ids[2], f.user_ids[2], '{}', ARRAY[p[1]], '{}');
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE public.trade_items ENABLE TRIGGER guard_trade_item_plan_reservations;
  SET CONSTRAINTS ALL DEFERRED;
  PERFORM public.accept_trade_atomic(trade_complete, f.member_ids[2]);
  UPDATE public.trades SET veto_window_expires_at = now() - interval '1 minute' WHERE id = trade_complete;
  PERFORM public.complete_accepted_trade_atomic(trade_complete);

  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'trade_claim_cancelled:' || claim_complete
       AND event_type = 'trade_claim_cancelled'
       AND data->>'claimId' = claim_complete::text
       AND data->>'leagueId' = f.league_id::text
  ), 'complete_accepted_trade_atomic stores leagueId on trade_claim_cancelled');

  claim_trigger := public.create_waiver_claim_atomic(f.league_id, f.member_ids[1], p[5], p[4], f.user_ids[1]);
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE public.trade_items DISABLE TRIGGER guard_trade_item_plan_reservations;
  SET CONSTRAINTS ALL DEFERRED;
  trade_trigger := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], ARRAY[p[4]], '{}', '{}', '{}', NULL, NULL, 0, 1);
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE public.trade_items ENABLE TRIGGER guard_trade_item_plan_reservations;
  SET CONSTRAINTS ALL DEFERRED;
  PERFORM public.accept_trade_atomic(trade_trigger, f.member_ids[2]);
  trade_flag := private.begin_trade_lifecycle_write();
  PERFORM set_config('pancake.applied_trade_id', trade_trigger::text, true);
  PERFORM private.authorize_taxi_acquisition(f.league_id, f.season_id, f.member_ids[2], p[4], 'trade', trade_trigger);
  UPDATE public.roster_players
     SET member_id = f.member_ids[2]
   WHERE league_season_id = f.season_id
     AND member_id = f.member_ids[1]
     AND player_id = p[4];
  PERFORM set_config('pancake.applied_trade_id', '', true);
  PERFORM private.end_trade_lifecycle_write(trade_flag);
  UPDATE public.trades SET status = 'completed', completed_at = now() WHERE id = trade_trigger;

  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'trade_claim_cancelled:' || claim_trigger
       AND event_type = 'trade_claim_cancelled'
       AND data->>'claimId' = claim_trigger::text
       AND data->>'leagueId' = f.league_id::text
  ), 'private.sync_roster_linked_state stores leagueId on trade_claim_cancelled');

  -- enqueue_rookie_pick_notification: same-league draft, synthetic draft, cross-league draft, unknown member
  INSERT INTO public.drafts(id, league_id, league_season_id, draft_type, status, is_mock, rounds, pick_timer_seconds)
  VALUES
    (draft_same, f.league_id, f.season_id, 'snake', 'in_progress', false, 1, 60),
    (draft_other, other_f.league_id, other_f.season_id, 'snake', 'in_progress', false, 1, 60);

  PERFORM public.enqueue_rookie_pick_notification(draft_same, f.member_ids[1], p[3], pick_same);
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'rookie-pick:' || pick_same::text || ':' || f.member_ids[1]::text
       AND event_type = 'rookie_draft_pick'
       AND data->>'draftId' = draft_same::text
       AND data->>'pickId' = pick_same::text
       AND data->>'leagueId' = f.league_id::text
  ), 'enqueue_rookie_pick_notification stores leagueId for matching draft');

  PERFORM public.enqueue_rookie_pick_notification(draft_synthetic, f.member_ids[1], p[3], pick_synthetic);
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'rookie-pick:' || pick_synthetic::text || ':' || f.member_ids[1]::text
       AND data->>'leagueId' = f.league_id::text
  ), 'enqueue_rookie_pick_notification accepts synthetic draftId without drafts row');

  PERFORM public.enqueue_rookie_pick_notification(draft_other, f.member_ids[1], p[3], pick_other);
  PERFORM pg_temp.check_rules(NOT EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'rookie-pick:' || pick_other::text || ':' || f.member_ids[1]::text
  ), 'enqueue_rookie_pick_notification skips cross-league draftId');

  PERFORM public.enqueue_rookie_pick_notification(draft_same, gen_random_uuid(), p[3], pick_unknown);
  PERFORM pg_temp.check_rules(NOT EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE data->>'pickId' = pick_unknown::text
  ), 'enqueue_rookie_pick_notification skips unknown member');

  -- Cross-league participant guard on hold_trade_for_legality_atomic (rejected by preview_trade_legality with zero cross-league rows) and expire_trade_completion_failure_atomic
  trade_guard := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], '{}', '{}', '{}', '{}', NULL, NULL, 1, 1);
  PERFORM public.accept_trade_atomic(trade_guard, f.member_ids[2]);
  UPDATE public.trades SET veto_window_expires_at = now() - interval '1 minute' WHERE id = trade_guard;
  INSERT INTO public.trade_participants(trade_id, member_id, is_initiator, sort_order, accepted_at)
  VALUES (trade_guard, other_f.member_ids[1], false, 99, now());

  PERFORM pg_temp.reject_rules(
    format('SELECT public.hold_trade_for_legality_atomic(%L, %L)', trade_guard, 'Cross-league recipient guard check.'),
    '%Trade teams must belong to this league.%',
    'hold_trade_for_legality_atomic rejects trades containing a cross-league participant'
  );
  PERFORM pg_temp.check_rules(NOT EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE event_type = 'trade_needs_attention'
       AND data->>'tradeId' = trade_guard::text
       AND member_id = other_f.member_ids[1]
  ), 'hold_trade_for_legality_atomic inserts zero cross-league rows');

  PERFORM public.expire_trade_completion_failure_atomic(trade_guard, 'The selected drop player left this roster in another transaction.');
  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_completion_failed'
       AND data->>'tradeId' = trade_guard::text
       AND data->>'leagueId' = f.league_id::text
       AND member_id = ANY(f.member_ids)
  ) AND NOT EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE event_type = 'trade_completion_failed'
       AND data->>'tradeId' = trade_guard::text
       AND member_id = other_f.member_ids[1]
  ), 'expire_trade_completion_failure_atomic stores leagueId and skips cross-league participant rows');

  trade_expire := trade_guard;

  -- 6. Claim backfill (missing/null/blank/same-league) AND strict cross-league suppression at claim + admission
  DELETE FROM public.notification_outbox;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:missing', f.member_ids[1], 'trade_completion_failed', 'Expired', 'Expired.', jsonb_build_object('tradeId', trade_expire), 'trade')
  RETURNING id INTO outbox_missing;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:null', f.member_ids[1], 'trade_claim_cancelled', 'Cancelled', 'Claim cancelled.', jsonb_build_object('claimId', claim_complete, 'leagueId', NULL), 'trade')
  RETURNING id INTO outbox_null;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:blank', f.member_ids[1], 'rookie_draft_pick', 'Pick', 'Drafted.', jsonb_build_object('draftId', draft_same, 'leagueId', '   '), 'draft')
  RETURNING id INTO outbox_blank;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:same', f.member_ids[1], 'trade_completion_failed', 'Expired', 'Expired.', jsonb_build_object('tradeId', trade_expire, 'leagueId', f.league_id), 'trade')
  RETURNING id INTO outbox_same;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('isolation:foreign-claim', f.member_ids[1], 'trade_completion_failed', 'Expired', 'Expired.', jsonb_build_object('tradeId', trade_expire, 'leagueId', other_f.league_id), 'trade')
  RETURNING id INTO outbox_foreign;

  -- Re-activate a held trade in f.league_id to test forged cross-league tradeId with matching member leagueId.
  held_trade := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], '{}', '{}', '{}', '{}', NULL, NULL, 1, 1);
  PERFORM public.accept_trade_atomic(held_trade, f.member_ids[2]);
  UPDATE public.trades SET legality_issues = '[{"rule":"execution"}]'::jsonb WHERE id = held_trade;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('isolation:forged-trade', other_f.member_ids[1], 'trade_needs_attention', 'Held', 'Needs fix.',
    jsonb_build_object('tradeId', held_trade, 'leagueId', other_f.league_id), 'trade')
  RETURNING id INTO outbox_forged_trade;

  INSERT INTO public.leagues(id, name, slug, commissioner_id, status, deleted_at)
  VALUES (deleted_league, 'Deleted League', deleted_league::text, f.user_ids[1], 'active', now());
  INSERT INTO public.league_members(id, league_id, user_id, role, team_name)
  VALUES (deleted_member, deleted_league, f.user_ids[1], 'commissioner', 'Deleted Team');
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:deleted', deleted_member, 'trade_completion_failed', 'Expired', 'Expired.', jsonb_build_object('tradeId', trade_expire), 'trade')
  RETURNING id INTO outbox_deleted;

  CREATE TEMP TABLE claimed_backfill AS SELECT * FROM public.claim_notification_outbox_atomic(200, 60);
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_missing), 'claim backfills missing leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_null), 'claim backfills null leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_blank), 'claim backfills blank leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_same), 'claim preserves matching same-league leagueId');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT 1 FROM claimed_backfill WHERE id = outbox_foreign), 'claim does not return cross-league leagueId mismatch rows');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = outbox_foreign AND suppressed_at IS NOT NULL AND suppression_reason = 'league_mismatch'
  ), 'claim durably suppresses cross-league leagueId mismatch rows');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT 1 FROM claimed_backfill WHERE id = outbox_forged_trade), 'claim does not return forged cross-league trade_needs_attention rows');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = outbox_forged_trade AND suppressed_at IS NOT NULL AND suppression_reason = 'stale'
  ), 'claim durably suppresses forged cross-league trade_needs_attention rows as stale');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT 1 FROM claimed_backfill WHERE id = outbox_deleted), 'claim does not return deleted-league rows');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = outbox_deleted AND suppressed_at IS NOT NULL AND suppression_reason = 'league_deleted'
  ), 'claim suppresses deleted-league rows');

  -- Send-time admission guard: a pre-claimed row whose data->>'leagueId' mismatches member.league_id is durably suppressed as league_mismatch.
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category, claimed_at, claim_token)
  VALUES ('isolation:foreign-admit', f.member_ids[1], 'trade_completion_failed', 'Expired', 'Expired.',
    jsonb_build_object('tradeId', trade_expire, 'leagueId', other_f.league_id), 'trade', now(), gen_random_uuid())
  RETURNING id, claim_token INTO outbox_admit_foreign, stale_token;
  PERFORM pg_temp.check_rules(NOT public.notif_admit_delivery_atomic(outbox_admit_foreign, stale_token), 'notif_admit_delivery_atomic refuses cross-league leagueId mismatch');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = outbox_admit_foreign AND suppressed_at IS NOT NULL AND suppression_reason = 'league_mismatch'
  ), 'notif_admit_delivery_atomic durably suppresses cross-league leagueId mismatch');
END;
$$;

SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
