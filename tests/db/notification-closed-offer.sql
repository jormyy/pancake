-- An offer that closed before its alert was sent leaves nothing to review; only the message about how it closed is still true.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE offer_fixture AS SELECT * FROM pg_temp.rules_fixture(3, 9603);
CREATE FUNCTION pg_temp.offer(p_kind text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE f offer_fixture; offer uuid;
BEGIN
  SELECT * INTO f FROM offer_fixture;
  -- A counter comes from the team that received the first offer, so that team starts it here and team one always sends the last word.
  offer := public.propose_trade_atomic(f.league_id, f.season_id, f.member_ids[CASE p_kind WHEN 'trade_countered' THEN 2 ELSE 1 END],
    f.member_ids[CASE p_kind WHEN 'trade_countered' THEN 1 ELSE 2 END], '{}', '{}', '{}', '{}', NULL, now()+interval '1 day', 1, 2);
  IF p_kind='trade_offered' THEN RETURN offer; END IF;
  RETURN private.replace_trade_offer(offer, f.member_ids[1], f.user_ids[1], CASE p_kind WHEN 'trade_countered' THEN 'counter' ELSE 'edit' END,
    '{}', '{}', '{}', '{}', NULL, now()+interval '1 day', 2, 1);
END;
$$;
CREATE FUNCTION pg_temp.close_offer(p_offer uuid, p_way text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_way='trade_withdrawn' THEN
    PERFORM public.withdraw_trade_atomic(p_offer, member_ids[1], user_ids[1]) FROM offer_fixture;
  ELSE
    UPDATE public.trades SET expires_at=now() WHERE id=p_offer;
    PERFORM * FROM public.expire_pending_trades_atomic();
  END IF;
END;
$$;
CREATE FUNCTION pg_temp.sent_to_recipient(p_offer uuid) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(string_agg(claimed.data->>'notificationEvent', ', ' ORDER BY claimed.data->>'notificationEvent'), 'nothing')
    FROM public.claim_notification_outbox_atomic(200,60) claimed WHERE claimed.member_id=(SELECT member_ids[2] FROM offer_fixture) AND claimed.data->>'tradeId'=p_offer::text;
$$;
DO $$
DECLARE f offer_fixture; kind text; way text; offer uuid; seen text; alert record;
BEGIN
  SELECT * INTO f FROM offer_fixture;
  FOREACH kind IN ARRAY ARRAY['trade_offered','trade_countered','trade_edited'] LOOP
    offer := pg_temp.offer(kind);
    seen := pg_temp.sent_to_recipient(offer);
    PERFORM pg_temp.check_rules(seen=kind, format('an open offer is still announced as %s; got %s', kind, seen));
    PERFORM pg_temp.close_offer(offer, 'trade_withdrawn');
    seen := pg_temp.sent_to_recipient(offer);
    PERFORM pg_temp.check_rules(seen='trade_withdrawn', format('the outcome of an announced %s is sent; got %s', kind, seen));
    FOREACH way IN ARRAY ARRAY['trade_withdrawn','trade_expired'] LOOP
      offer := pg_temp.offer(kind);
      PERFORM pg_temp.close_offer(offer, way);
      seen := pg_temp.sent_to_recipient(offer);
      PERFORM pg_temp.check_rules(seen=way, format('after %s only the outcome is sent for %s; got %s', way, kind, seen));
      PERFORM pg_temp.check_rules((SELECT suppression_reason='stale' AND delivered_at IS NULL FROM public.notification_outbox
        WHERE event_type=kind AND data->>'tradeId'=offer::text), format('the %s message is durably suppressed after %s', kind, way));
    END LOOP;
  END LOOP;

  offer := pg_temp.offer('trade_offered');
  SELECT id, claim_token INTO alert FROM public.claim_notification_outbox_atomic(200,60) WHERE data->>'tradeId'=offer::text;
  PERFORM pg_temp.close_offer(offer, 'trade_withdrawn');
  PERFORM pg_temp.check_rules(NOT public.notif_admit_delivery_atomic(alert.id, alert.claim_token), 'an offer withdrawn after its alert was claimed is stopped at sending');
  PERFORM pg_temp.check_rules((SELECT suppression_reason='stale' FROM public.notification_outbox WHERE id=alert.id), 'the alert stopped at sending is not tried again');

  UPDATE public.leagues SET trade_veto_mode='member_vote', trade_veto_window_hours=24 WHERE id=f.league_id;
  offer := pg_temp.offer('trade_offered');
  PERFORM public.accept_trade_atomic(offer, f.member_ids[2]);
  PERFORM pg_temp.check_rules((SELECT string_agg(data->>'notificationEvent', ', ') FROM public.claim_notification_outbox_atomic(200,60)
    WHERE member_id=f.member_ids[1] AND data->>'tradeId'=offer::text)='trade_accepted', 'the proposer still hears that the offer was accepted');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
