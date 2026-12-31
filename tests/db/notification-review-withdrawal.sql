-- A proposer may cancel an accepted trade while the league reviews it; the other teams had been told it was accepted.
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE review_fixture AS SELECT f.*, NULL::uuid AS pending_offer, NULL::uuid AS accepted_offer FROM pg_temp.rules_fixture(4, 9604) f;
UPDATE public.leagues SET trade_veto_mode='member_vote', trade_veto_window_hours=24, trade_veto_threshold_percent=100 WHERE id=(SELECT league_id FROM review_fixture);
INSERT INTO public.notification_preferences(user_id, event_settings) SELECT user_ids[3], '{"trade_withdrawn":false}' FROM review_fixture;
CREATE FUNCTION pg_temp.offer(p_accept boolean) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE f review_fixture; offer uuid;
BEGIN
  SELECT * INTO f FROM review_fixture;
  offer := public.propose_multi_team_trade_atomic(f.league_id, f.season_id, f.member_ids[1], f.member_ids[2:3], jsonb_build_array(
    jsonb_build_object('fromMemberId', f.member_ids[1], 'toMemberId', f.member_ids[2], 'faabAmount', 1),
    jsonb_build_object('fromMemberId', f.member_ids[2], 'toMemberId', f.member_ids[3], 'faabAmount', 1),
    jsonb_build_object('fromMemberId', f.member_ids[3], 'toMemberId', f.member_ids[1], 'faabAmount', 1)));
  IF p_accept THEN
    PERFORM public.accept_trade_atomic(offer, f.member_ids[2]);
    PERFORM public.accept_trade_atomic(offer, f.member_ids[3]);
  END IF;
  RETURN offer;
END;
$$;
CREATE FUNCTION pg_temp.withdrawal_alerts(p_offer uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('member', member_id, 'title', title, 'body', body, 'category', category, 'league', data->>'leagueId') ORDER BY member_id), '[]')
    FROM public.notification_outbox WHERE event_type='trade_withdrawn' AND data->>'tradeId'=p_offer::text;
$$;
DO $$
DECLARE f review_fixture; pending uuid; accepted uuid; vetoed uuid; before jsonb; after jsonb; seen text;
BEGIN
  SELECT * INTO f FROM review_fixture;
  pending := pg_temp.offer(false);
  PERFORM public.withdraw_trade_atomic(pending, f.member_ids[1], f.user_ids[1]);
  before := pg_temp.withdrawal_alerts(pending);
  PERFORM pg_temp.check_rules((SELECT array_agg((alert->>'member')::uuid ORDER BY (alert->>'member')::uuid)=(SELECT array_agg(id ORDER BY id) FROM unnest(f.member_ids[2:3]) id)
    FROM jsonb_array_elements(before) alert), 'withdrawing a pending offer tells the other teams in it');

  accepted := pg_temp.offer(true);
  PERFORM pg_temp.check_rules((SELECT status='accepted' AND veto_window_expires_at>now() FROM public.trades WHERE id=accepted), 'the trade is accepted and in review');
  PERFORM pg_temp.reject_rules(format('SELECT public.withdraw_trade_atomic(%L,%L,%L)', accepted, f.member_ids[2], f.user_ids[2]), '%', 'a team that did not propose the trade cannot withdraw it');
  PERFORM pg_temp.check_rules(pg_temp.withdrawal_alerts(accepted)='[]', 'a refused withdrawal sends nothing');
  PERFORM public.withdraw_trade_atomic(accepted, f.member_ids[1], f.user_ids[1]);
  after := pg_temp.withdrawal_alerts(accepted);
  PERFORM pg_temp.check_rules((SELECT status='withdrawn' FROM public.trades WHERE id=accepted) AND after=before,
    format('withdrawing a trade in review sends the same %s alerts as a pending withdrawal; got %s', jsonb_array_length(before), jsonb_array_length(after)));
  PERFORM pg_temp.reject_rules(format('SELECT public.withdraw_trade_atomic(%L,%L,%L)', accepted, f.member_ids[1], f.user_ids[1]), '%', 'a withdrawn trade cannot be withdrawn again');
  PERFORM pg_temp.check_rules(pg_temp.withdrawal_alerts(accepted)=before, 'a second attempt adds no alert');
  SELECT string_agg(CASE member_id WHEN f.member_ids[2] THEN 'second' WHEN f.member_ids[3] THEN 'third' ELSE 'other' END, ', ') INTO seen
    FROM public.claim_notification_outbox_atomic(200,60) WHERE data->>'tradeId'=accepted::text AND data->>'notificationEvent'='trade_withdrawn';
  PERFORM pg_temp.check_rules(seen='second' AND (SELECT suppression_reason='preferences_disabled' FROM public.notification_outbox
    WHERE event_type='trade_withdrawn' AND data->>'tradeId'=accepted::text AND member_id=f.member_ids[3]), 'only the team that kept withdrawal alerts on receives one; got '||COALESCE(seen,'nobody'));

  vetoed := pg_temp.offer(true);
  PERFORM public.veto_trade_atomic(vetoed, f.member_ids[4]);
  PERFORM pg_temp.check_rules(pg_temp.withdrawal_alerts(vetoed)='[]' AND EXISTS(SELECT 1 FROM public.notification_outbox WHERE event_type='trade_vetoed' AND data->>'tradeId'=vetoed::text),
    'a vetoed trade is reported as vetoed, not withdrawn');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
