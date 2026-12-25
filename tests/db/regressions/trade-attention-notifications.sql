BEGIN;
\ir ../rules-support.sql

DO $$
DECLARE
  f record;
  other_league uuid := gen_random_uuid();
  other_season uuid := gen_random_uuid();
  p uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  held_trade uuid;
  claim_complete uuid;
  claim_trigger uuid;
  trade_complete uuid;
  trade_trigger uuid;
  trade_expire uuid;
  trade_flag text;
  draft_id uuid := gen_random_uuid();
  pick_id uuid := gen_random_uuid();
  deleted_league uuid := gen_random_uuid();
  deleted_member uuid := gen_random_uuid();
  outbox_missing uuid;
  outbox_null uuid;
  outbox_blank uuid;
  outbox_explicit uuid;
  outbox_deleted uuid;
  claimed_row record;
  claimed_count int;
  opt_mode text;
  attention_id uuid;
BEGIN
  DELETE FROM public.notification_outbox;

  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notif_event_catalog
     WHERE event_type = 'trade_needs_attention'
       AND category = 'trade'
       AND default_enabled = true
       AND legacy_column = 'trade_enabled'
       AND NULLIF(BTRIM(label), '') IS NOT NULL
  ), 'trade_needs_attention is registered in notif_event_catalog with trade defaults');

  SELECT * INTO f FROM pg_temp.rules_fixture(2, 9595);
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
  UPDATE public.trades SET status = 'withdrawn' WHERE id = held_trade;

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

  -- Exercise private.sync_roster_linked_state directly on a trade-authorized transfer without going through complete_accepted_trade_atomic's claim loop.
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

  PERFORM public.enqueue_rookie_pick_notification(draft_id, f.member_ids[1], p[3], pick_id);
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE dedupe_key = 'rookie-pick:' || pick_id::text || ':' || f.member_ids[1]::text
       AND event_type = 'rookie_draft_pick'
       AND data->>'draftId' = draft_id::text
       AND data->>'pickId' = pick_id::text
       AND data->>'leagueId' = f.league_id::text
  ), 'enqueue_rookie_pick_notification stores leagueId');

  trade_expire := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2], '{}', '{}', '{}', '{}', NULL, NULL, 1, 1);
  PERFORM public.accept_trade_atomic(trade_expire, f.member_ids[2]);
  UPDATE public.trades SET veto_window_expires_at = now() - interval '1 minute' WHERE id = trade_expire;
  PERFORM public.expire_trade_completion_failure_atomic(trade_expire, 'The selected drop player left this roster in another transaction.');

  PERFORM pg_temp.check_rules((
    SELECT count(*) = 2
      FROM public.notification_outbox
     WHERE event_type = 'trade_completion_failed'
       AND data->>'tradeId' = trade_expire::text
       AND data->>'leagueId' = f.league_id::text
  ), 'expire_trade_completion_failure_atomic stores leagueId');

  DELETE FROM public.notification_outbox;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:missing', f.member_ids[1], 'trade_needs_attention', 'Held', 'Needs fix.', jsonb_build_object('tradeId', held_trade), 'trade')
  RETURNING id INTO outbox_missing;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:null', f.member_ids[1], 'trade_claim_cancelled', 'Cancelled', 'Claim cancelled.', jsonb_build_object('claimId', claim_complete, 'leagueId', NULL), 'trade')
  RETURNING id INTO outbox_null;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:blank', f.member_ids[1], 'rookie_draft_pick', 'Pick', 'Drafted.', jsonb_build_object('draftId', draft_id, 'leagueId', '   '), 'draft')
  RETURNING id INTO outbox_blank;
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:explicit', f.member_ids[1], 'trade_completion_failed', 'Expired', 'Expired.', jsonb_build_object('tradeId', trade_expire, 'leagueId', other_league), 'trade')
  RETURNING id INTO outbox_explicit;

  INSERT INTO public.leagues(id, name, slug, commissioner_id, status, deleted_at)
  VALUES (deleted_league, 'Deleted League', deleted_league::text, f.user_ids[1], 'active', now());
  INSERT INTO public.league_members(id, league_id, user_id, role, team_name)
  VALUES (deleted_member, deleted_league, f.user_ids[1], 'commissioner', 'Deleted Team');
  INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  VALUES ('backfill:deleted', deleted_member, 'trade_needs_attention', 'Held', 'Needs fix.', jsonb_build_object('tradeId', held_trade), 'trade')
  RETURNING id INTO outbox_deleted;

  CREATE TEMP TABLE claimed_backfill AS SELECT * FROM public.claim_notification_outbox_atomic(200, 60);
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_missing), 'claim backfills missing leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_null), 'claim backfills null leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = f.league_id::text FROM claimed_backfill WHERE id = outbox_blank), 'claim backfills blank leagueId from member.league_id');
  PERFORM pg_temp.check_rules((SELECT data->>'leagueId' = other_league::text FROM claimed_backfill WHERE id = outbox_explicit), 'claim preserves explicit non-blank leagueId');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT 1 FROM claimed_backfill WHERE id = outbox_deleted), 'claim does not return deleted-league rows');
  PERFORM pg_temp.check_rules(EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE id = outbox_deleted AND suppressed_at IS NOT NULL AND suppression_reason = 'league_deleted'
  ), 'claim suppresses deleted-league rows');
END;
$$;

SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
