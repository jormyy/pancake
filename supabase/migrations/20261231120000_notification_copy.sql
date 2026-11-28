CREATE OR REPLACE FUNCTION private.notif_name(p_value text, p_fallback text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_value,'')) = '' THEN p_fallback
    WHEN length(btrim(p_value)) > 24 THEN left(btrim(p_value),24) || '…'
    ELSE btrim(p_value)
  END;
$$;

CREATE OR REPLACE FUNCTION private.notif_reason(p_reason text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN btrim(COALESCE(p_reason,'')) = '' THEN NULL
    WHEN lower(split_part(btrim(p_reason),' ',1)) IN ('a','an','another','the','this','that','your','you','only','not','no','invalid','player','players','roster','drop','claimed','claim','waiver','waivers','lineup','every','each','cannot','could','failed','unknown','too','pending','current','league','trade','taxi','draft','selected')
      THEN lower(left(btrim(p_reason),1)) || substr(btrim(p_reason),2)
    ELSE p_reason
  END;
$$;

CREATE OR REPLACE FUNCTION private.notif_enqueue(p_event text, p_occurrence text, p_league_id uuid, p_member_id uuid, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.notification_outbox(dedupe_key,member_id,event_type,title,body,data,category)
  SELECT p_event || ':' || p_occurrence || ':' || member.id,member.id,p_event,
    COALESCE(NULLIF(BTRIM(p_data->>'title'),''),event.label),
    COALESCE(p_data->>'copy',p_data->>'body',event.label || '. Open Pancake for details.'),
    (p_data - 'title' - 'copy') || jsonb_build_object('leagueId',p_league_id,'notificationEvent',p_event),event.category
  FROM public.league_members member JOIN public.leagues league ON league.id=member.league_id AND league.deleted_at IS NULL CROSS JOIN public.notif_event_catalog event
  WHERE member.id = p_member_id AND member.league_id = p_league_id AND event.event_type = p_event
  ON CONFLICT (dedupe_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_trade_participant_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_trade public.trades%ROWTYPE;
  v_event_type text;
  v_title text;
  v_body text;
  v_all_accepted boolean;
BEGIN
  SELECT * INTO v_trade FROM public.trades WHERE id = NEW.trade_id;
  IF NOT FOUND OR v_trade.status <> 'pending'::public.trade_status THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.is_initiator THEN RETURN NEW; END IF;
    v_event_type := CASE
      WHEN v_trade.countered_from_trade_id IS NOT NULL THEN 'trade_countered'
      WHEN v_trade.edited_from_trade_id IS NOT NULL THEN 'trade_edited'
      ELSE 'trade_offered'
    END;
    v_title := CASE
      WHEN v_event_type = 'trade_countered' THEN CASE WHEN v_trade.is_multi_team THEN 'Multi-team trade countered' ELSE 'Trade countered' END
      WHEN v_event_type = 'trade_edited' THEN CASE WHEN v_trade.is_multi_team THEN 'Multi-team trade edited' ELSE 'Trade edited' END
      ELSE CASE WHEN v_trade.is_multi_team THEN 'New multi-team trade' ELSE 'New trade offer' END
    END;
    v_body := CASE
      WHEN v_event_type = 'trade_countered' THEN CASE WHEN v_trade.is_multi_team THEN 'A multi-team counteroffer is waiting for your review.' ELSE 'A trade offer was countered and is waiting for your review.' END
      WHEN v_event_type = 'trade_edited' THEN CASE WHEN v_trade.is_multi_team THEN 'A pending multi-team trade offer was updated.' ELSE 'A pending trade offer was updated.' END
      ELSE CASE WHEN v_trade.is_multi_team THEN 'A multi-team trade offer is waiting for your review.' ELSE 'You have a new trade offer waiting for your review.' END
    END;

    INSERT INTO public.notification_outbox (dedupe_key, member_id, event_type, title, body, data, category)
    SELECT
      format('%s:%s:%s', v_event_type, v_trade.id, NEW.member_id),
      NEW.member_id, v_event_type, v_title, v_body,
      jsonb_build_object('tradeId', v_trade.id, 'leagueId', v_trade.league_id), 'trade'
    WHERE EXISTS (SELECT 1 FROM public.league_members member WHERE member.id = NEW.member_id AND member.league_id = v_trade.league_id)
    ON CONFLICT (dedupe_key) DO NOTHING;
    RETURN NEW;
  END IF;

  IF OLD.accepted_at IS NOT NULL OR NEW.accepted_at IS NULL THEN RETURN NEW; END IF;
  SELECT NOT EXISTS (
    SELECT 1 FROM public.trade_participants AS participant
     WHERE participant.trade_id = NEW.trade_id AND participant.accepted_at IS NULL
  ) INTO v_all_accepted;

  v_event_type := CASE WHEN v_all_accepted THEN 'trade_accepted' ELSE 'trade_participant_accepted' END;
  v_title := CASE
    WHEN v_all_accepted AND v_trade.is_multi_team THEN 'Multi-team trade accepted'
    WHEN v_all_accepted THEN 'Trade accepted'
    ELSE 'Trade participant accepted'
  END;
  v_body := CASE
    WHEN v_all_accepted AND v_trade.is_multi_team THEN 'Every participant accepted the multi-team trade. Completion will follow your league veto settings.'
    WHEN v_all_accepted THEN 'The trade was accepted. Completion will follow your league veto settings.'
    ELSE 'A participant accepted the multi-team trade offer.'
  END;

  INSERT INTO public.notification_outbox (dedupe_key, member_id, event_type, title, body, data, category)
  SELECT
    format('%s:%s:%s:%s', v_event_type, v_trade.id, NEW.member_id, recipient.member_id),
    recipient.member_id, v_event_type, v_title, v_body,
    jsonb_build_object('tradeId', v_trade.id, 'leagueId', v_trade.league_id), 'trade'
  FROM (
    SELECT participant.member_id
      FROM public.trade_participants AS participant
     WHERE participant.trade_id = NEW.trade_id
       AND participant.member_id <> NEW.member_id
       AND v_all_accepted
    UNION SELECT v_trade.proposer_member_id WHERE NOT v_all_accepted AND v_trade.proposer_member_id <> NEW.member_id
  ) AS recipient
  WHERE EXISTS (SELECT 1 FROM public.league_members member WHERE member.id = recipient.member_id AND member.league_id = v_trade.league_id)
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_trade_status_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_type text;
  v_title text;
BEGIN
  IF OLD.status = 'accepted'::public.trade_status AND NEW.status = 'completed'::public.trade_status THEN
    v_event_type := 'trade_completed';
    v_title := 'Trade completed';
  ELSIF OLD.status = 'pending'::public.trade_status AND NEW.status = 'rejected'::public.trade_status THEN
    v_event_type := 'trade_rejected';
    v_title := 'Trade rejected';
  ELSIF OLD.status = 'pending'::public.trade_status AND NEW.status = 'withdrawn'::public.trade_status THEN
    v_event_type := 'trade_withdrawn';
    v_title := 'Trade withdrawn';
    IF NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded') THEN
      v_title := 'Trade cancelled';
    END IF;
  ELSIF OLD.status = 'pending'::public.trade_status AND NEW.status = 'expired'::public.trade_status THEN
    v_event_type := 'trade_expired';
    v_title := 'Trade expired';
  ELSIF OLD.status = 'accepted'::public.trade_status AND NEW.status = 'vetoed'::public.trade_status THEN
    v_event_type := 'trade_vetoed';
    v_title := 'Trade vetoed';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notification_outbox (
    dedupe_key,
    member_id,
    event_type,
    title,
    body,
    data,
    category
  )
  SELECT
    format('%s:%s:%s', v_event_type, NEW.id, recipient.member_id),
    recipient.member_id,
    v_event_type,
    v_title,
    CASE v_event_type
      WHEN 'trade_completed' THEN 'Assets have moved. Check your roster.'
      WHEN 'trade_rejected' THEN 'Your trade offer was declined.'
      WHEN 'trade_withdrawn' THEN
        CASE WHEN NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded')
          THEN format('Your trade was cancelled: %s', rtrim(lower(left(NEW.completion_failure_reason,1)) || substr(NEW.completion_failure_reason,2), '.') || '.')
          ELSE 'A trade offer sent to you has been withdrawn.' END
      WHEN 'trade_expired' THEN 'One of your pending trade offers expired.'
      ELSE 'An accepted trade was vetoed before completion.'
    END,
    jsonb_build_object('tradeId', NEW.id, 'leagueId', NEW.league_id),
    'trade'
  FROM (
    SELECT participant.member_id
      FROM public.trade_participants AS participant
     WHERE participant.trade_id = NEW.id
       AND (v_event_type <> 'trade_withdrawn' OR participant.member_id <> NEW.proposer_member_id
         OR NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded'))
       AND (v_event_type <> 'trade_rejected' OR participant.member_id = NEW.proposer_member_id OR participant.accepted_at IS NOT NULL)
  ) AS recipient
  WHERE EXISTS (SELECT 1 FROM public.league_members member WHERE member.id = recipient.member_id AND member.league_id = NEW.league_id)
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_accepted_trade_atomic(
  p_trade_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trade trades%ROWTYPE;
  v_item trade_items%ROWTYPE;
  v_league leagues%ROWTYPE;
  v_from_member uuid;
  v_to_member uuid;
  v_member_lock uuid;
  v_rows int;
  v_balance int;
  v_item_faab_amount int;
  v_previous_flag text;
  v_previous_applied_trade text;
  v_drop record;
  v_move record;
BEGIN
  v_trade := private.begin_trade_action(p_trade_id, NULL, NULL, 'complete');

  IF v_trade.status <> 'accepted' THEN
    RAISE EXCEPTION 'Trade is not ready to complete';
  END IF;

  IF v_trade.veto_window_expires_at IS NULL OR v_trade.veto_window_expires_at > now() THEN
    RAISE EXCEPTION 'Trade veto window is still open';
  END IF;

  SELECT *
    INTO v_league
    FROM leagues
   WHERE id = v_trade.league_id
   FOR NO KEY UPDATE NOWAIT;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found.';
  END IF;

  IF v_league.status = 'archived'::league_status THEN
    RAISE EXCEPTION 'Archived leagues are read-only.'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1
    FROM league_seasons AS season
   WHERE season.id = v_trade.league_season_id
     AND season.is_current = true
   FOR NO KEY UPDATE NOWAIT;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trades require the current season.'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (SELECT 1 FROM trade_participants participant CROSS JOIN LATERAL jsonb_array_elements(participant.roster_moves) move
    WHERE participant.trade_id=p_trade_id AND move->>'destination'='taxi') THEN
    RAISE EXCEPTION 'Only incoming players can be placed on Taxi.' USING ERRCODE='PT422',DETAIL='TRADE_TAXI_INCOMING_ONLY';
  END IF;

  BEGIN
    PERFORM private.validate_trade_rosters(p_trade_id);
  EXCEPTION WHEN SQLSTATE 'PA010' OR SQLSTATE 'PT409' THEN
    PERFORM public.hold_trade_for_legality_atomic(p_trade_id,NULL);
    RETURN;
  END;

  FOR v_from_member, v_item_faab_amount IN
    SELECT
      item.from_member_id,
      sum(item.faab_amount)::int
      FROM trade_items AS item
     WHERE item.trade_id = p_trade_id
       AND item.faab_amount > 0
     GROUP BY 1
  LOOP
    v_balance := private.ensure_faab_balance(v_trade.league_id, v_trade.league_season_id, v_from_member);
    IF v_balance < v_item_faab_amount THEN
      RAISE EXCEPTION 'Trade participant no longer has enough FAAB for this trade.'
        USING ERRCODE = 'PA010';
    END IF;
  END LOOP;

  FOR v_item IN
    SELECT * FROM trade_items WHERE trade_id = p_trade_id ORDER BY created_at, id
  LOOP
    v_from_member := v_item.from_member_id;

    IF v_item.player_id IS NOT NULL THEN
      PERFORM 1
        FROM roster_players
       WHERE league_id = v_trade.league_id
         AND league_season_id = v_trade.league_season_id
         AND member_id = v_from_member
         AND player_id = v_item.player_id
         AND (v_league.allow_inactive_trades OR (is_on_ir = false AND is_on_taxi = false))
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Player asset is no longer owned by the expected active roster side'
          USING ERRCODE = 'PA010';
      END IF;
    ELSIF v_item.pick_id IS NOT NULL THEN
      PERFORM 1
        FROM draft_picks
       WHERE id = v_item.pick_id
         AND league_id = v_trade.league_id
         AND current_owner_id = v_from_member
         AND is_used = false
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Draft-pick asset is no longer owned by the expected trade side'
          USING ERRCODE = 'PA010';
      END IF;
    ELSE
      v_item_faab_amount := COALESCE(v_item.faab_amount, 0);
      IF v_item_faab_amount <= 0 THEN
        RAISE EXCEPTION 'Trade item must include a player, pick, or positive FAAB amount'
          USING ERRCODE = 'PA010';
      END IF;

    END IF;
  END LOOP;

  PERFORM private.cancel_pending_trades_for_moved_assets(p_trade_id);

  FOR v_from_member, v_item_faab_amount IN
    SELECT
      item.from_member_id,
      sum(item.faab_amount)::int
      FROM trade_items AS item
     WHERE item.trade_id = p_trade_id
       AND item.faab_amount > 0
     GROUP BY 1
  LOOP
    UPDATE faab_balances
       SET balance = balance - v_item_faab_amount,
           updated_at = now()
     WHERE league_id = v_trade.league_id
       AND league_season_id = v_trade.league_season_id
       AND member_id = v_from_member
       AND balance >= v_item_faab_amount;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Trade participant no longer has enough FAAB for this trade.'
        USING ERRCODE = 'PA010';
    END IF;
  END LOOP;

  v_previous_flag := private.begin_trade_lifecycle_write();
  v_previous_applied_trade:=COALESCE(current_setting('pancake.applied_trade_id',true),'');
  PERFORM set_config('pancake.applied_trade_id',p_trade_id::text,true);
    FOR v_drop IN SELECT roster.* FROM trade_participants participant JOIN roster_players roster
      ON roster.member_id=participant.member_id AND roster.league_season_id=v_trade.league_season_id
        AND roster.player_id=ANY(participant.drop_player_ids)
      WHERE participant.trade_id=p_trade_id ORDER BY roster.player_id FOR UPDATE OF roster
    LOOP
      PERFORM private.release_roster_player_to_waivers(v_drop.id,v_trade.league_id,v_trade.league_season_id,
        v_drop.member_id,v_drop.player_id,'drop',NULL,p_trade_id);
    END LOOP;
  FOR v_move IN SELECT roster.id,roster.member_id,roster.player_id,roster.is_on_ir,roster.is_on_taxi,move->>'destination' AS destination
    FROM trade_participants participant CROSS JOIN LATERAL jsonb_array_elements(participant.roster_moves) move
    JOIN roster_players roster ON roster.player_id=(move->>'playerId')::uuid AND roster.member_id=participant.member_id
      AND roster.league_season_id=v_trade.league_season_id
    WHERE participant.trade_id=p_trade_id ORDER BY roster.player_id FOR UPDATE OF roster
  LOOP
    IF private.roster_status_game_started(v_move.player_id) THEN
      RAISE EXCEPTION 'A planned roster move waits for the player game slate to end.' USING ERRCODE='PA011';
    END IF;
    PERFORM private.authorize_taxi_acquisition(v_trade.league_id,v_trade.league_season_id,v_move.member_id,v_move.player_id,'trade',p_trade_id);
    UPDATE roster_players SET is_on_ir=v_move.destination='ir',is_on_taxi=v_move.destination='taxi',
      taxi_start_season_year=CASE WHEN v_move.destination='taxi' THEN private.taxi_start_year(v_trade.league_id,v_move.player_id,(SELECT season_year FROM league_seasons WHERE id=v_trade.league_season_id)) ELSE taxi_start_season_year END WHERE id=v_move.id;
    INSERT INTO roster_transactions(league_id,league_season_id,member_id,player_id,transaction_type,related_trade_id)
      VALUES(v_trade.league_id,v_trade.league_season_id,v_move.member_id,v_move.player_id,
        CASE WHEN v_move.destination='taxi' THEN 'taxi_designate' WHEN v_move.destination='ir' THEN 'ir_designate' WHEN v_move.is_on_taxi THEN 'taxi_return' ELSE 'ir_return' END,p_trade_id);
  END LOOP;

  WITH changed_claims AS (
    UPDATE waiver_claims AS claim
       SET status = 'cancelled',
           failure_reason = 'The selected drop player left this roster in another transaction.',
           processed_at = now(),
           drop_player_id = NULL
     WHERE claim.status = 'pending'
       AND COALESCE(claim.drop_roster_slot,'active')='active'
       AND claim.league_id = v_trade.league_id
       AND claim.league_season_id = v_trade.league_season_id
       AND EXISTS (
         SELECT 1 FROM trade_items AS item
          WHERE item.trade_id = p_trade_id
            AND item.from_member_id = claim.member_id
            AND item.player_id = claim.drop_player_id
            AND (v_league.allow_inactive_trades OR item.to_taxi OR item.to_ir)
       )
     RETURNING claim.id, claim.member_id, claim.failure_reason
  )
  INSERT INTO notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
  SELECT 'trade_claim_cancelled:' || id, member_id, 'trade_claim_cancelled', 'Waiver claim cancelled',
    'Your waiver claim was cancelled: ' || rtrim(private.notif_reason(COALESCE(NULLIF(BTRIM(failure_reason), ''), 'the player is no longer available')), '.') || '.',
    jsonb_build_object('claimId', id), 'trade'
  FROM changed_claims
  ON CONFLICT (dedupe_key) DO NOTHING;

  UPDATE waiver_claims AS claim
     SET drop_player_id = NULL
   WHERE claim.status = 'pending'
     AND COALESCE(claim.drop_roster_slot,'active')='active'
     AND claim.league_id = v_trade.league_id
     AND claim.league_season_id = v_trade.league_season_id
     AND EXISTS (
       SELECT 1 FROM trade_items AS item
        WHERE item.trade_id = p_trade_id
          AND item.from_member_id = claim.member_id
          AND item.player_id = claim.drop_player_id
     );

  FOR v_item IN
    SELECT * FROM trade_items WHERE trade_id = p_trade_id ORDER BY created_at, id
  LOOP
    v_from_member := v_item.from_member_id;
    v_to_member := v_item.to_member_id;

    IF v_item.player_id IS NOT NULL THEN
      PERFORM private.authorize_taxi_acquisition(v_trade.league_id,v_trade.league_season_id,v_to_member,v_item.player_id,'trade',p_trade_id);
      BEGIN
      UPDATE roster_players
         SET member_id = v_to_member,
             acquired_via = 'trade',
             is_on_taxi = v_item.to_taxi OR (v_league.allow_inactive_trades AND is_on_taxi),
             is_on_ir = CASE WHEN v_league.allow_inactive_trades THEN v_item.to_ir ELSE is_on_ir END
       WHERE league_id = v_trade.league_id
         AND league_season_id = v_trade.league_season_id
         AND member_id = v_from_member
         AND player_id = v_item.player_id
         AND (v_league.allow_inactive_trades OR (is_on_ir = false AND is_on_taxi = false));

      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'Failed to move player asset atomically'
          USING ERRCODE = 'PA010';
      END IF;

      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        IF v_item.to_taxi AND SQLERRM LIKE 'This player''s game has already started%' THEN
          RAISE EXCEPTION 'A taxi destination waits for the player''s game slate to end.' USING ERRCODE='PA011';
        END IF;
        RAISE EXCEPTION '% acquisition failed: %',
          CASE WHEN v_item.to_taxi THEN 'Taxi' WHEN v_item.to_ir THEN 'IR' ELSE 'Player' END,
          SQLERRM USING ERRCODE='PA010';
      END;

      INSERT INTO roster_transactions (
        league_id,
        league_season_id,
        member_id,
        player_id,
        transaction_type,
        acquired_to_taxi,
        related_trade_id
      )
      VALUES
        (v_trade.league_id, v_trade.league_season_id, v_from_member, v_item.player_id, 'trade_out', false, p_trade_id),
        (v_trade.league_id, v_trade.league_season_id, v_to_member, v_item.player_id, 'trade_in', v_item.to_taxi, p_trade_id);
    ELSIF v_item.pick_id IS NOT NULL THEN
      UPDATE draft_picks
         SET current_owner_id = v_to_member
       WHERE id = v_item.pick_id
         AND league_id = v_trade.league_id
         AND current_owner_id = v_from_member
         AND is_used = false;

      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'Failed to move draft-pick asset atomically'
          USING ERRCODE = 'PA010';
      END IF;
    ELSE
      v_item_faab_amount := COALESCE(v_item.faab_amount, 0);
      IF v_item_faab_amount <= 0 THEN
        RAISE EXCEPTION 'Trade item must include a player, pick, or positive FAAB amount'
          USING ERRCODE = 'PA010';
      END IF;

      INSERT INTO faab_balances (
        league_id,
        league_season_id,
        member_id,
        balance
      )
      VALUES (
        v_trade.league_id,
        v_trade.league_season_id,
        v_to_member,
        v_item_faab_amount
      )
      ON CONFLICT (league_id, league_season_id, member_id) DO UPDATE
         SET balance = faab_balances.balance + EXCLUDED.balance,
             updated_at = now();
    END IF;
  END LOOP;

  UPDATE trades
     SET status = 'completed',
         completed_at = now(),
         completion_failure_reason = NULL,
         legality_issues = '[]'
   WHERE id = p_trade_id
     AND status = 'accepted';

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Failed to complete trade atomically';
  END IF;

  FOR v_member_lock IN SELECT member_id FROM trade_participants WHERE trade_id=p_trade_id ORDER BY member_id LOOP
    PERFORM private.assert_accepted_trade_capacity(v_trade.league_id,v_trade.league_season_id,v_member_lock);
  END LOOP;
  PERFORM set_config('pancake.applied_trade_id',v_previous_applied_trade,true);
  PERFORM private.end_trade_lifecycle_write(v_previous_flag);

  PERFORM private.log_league_activity(
    v_trade.league_id,
    v_trade.league_season_id,
    'trade_completed',
    'league',
    'Trade completed',
    NULL,
    v_trade.proposer_member_id,
    v_trade.recipient_member_id,
    NULL,
    p_trade_id,
    NULL,
    jsonb_build_object(
      'proposer_faab_amount', v_trade.proposer_faab_amount,
      'recipient_faab_amount', v_trade.recipient_faab_amount,
      'is_multi_team', COALESCE(v_trade.is_multi_team, false)
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_trade_completion_failure_atomic(
  p_trade_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trade trades%ROWTYPE;
  v_rows int;
  v_league_status text;
  v_is_current boolean;
  v_reason text := COALESCE(NULLIF(BTRIM(p_reason), ''), 'The accepted trade could not be completed.');
BEGIN
  SELECT *
    INTO v_trade
    FROM trades
   WHERE id = p_trade_id
     AND status = 'accepted'
     AND veto_window_expires_at <= now()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade is not an expired accepted trade';
  END IF;

  SELECT status
    INTO v_league_status
    FROM leagues
   WHERE id = v_trade.league_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League not found.';
  END IF;

  SELECT is_current
    INTO v_is_current
    FROM league_seasons
   WHERE id = v_trade.league_season_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade season not found.';
  END IF;

  IF v_is_current IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Trades require the current season.';
  END IF;

  IF v_league_status = 'archived' THEN
    RAISE EXCEPTION 'Archived leagues are read-only.';
  END IF;

  UPDATE trades
     SET status = 'expired',
         completed_at = NULL,
         completion_failure_reason = v_reason
   WHERE id = p_trade_id
     AND status = 'accepted';

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Failed to expire accepted trade';
  END IF;

  INSERT INTO league_activity (
    league_id,
    league_season_id,
    actor_member_id,
    target_member_id,
    related_trade_id,
    event_type,
    visibility,
    title,
    body,
    metadata
  )
  VALUES (
    v_trade.league_id,
    v_trade.league_season_id,
    v_trade.proposer_member_id,
    v_trade.recipient_member_id,
    v_trade.id,
    'trade_completion_failed',
    'league',
    'Accepted trade expired',
    v_reason,
    jsonb_build_object('reason', v_reason, 'terminal', true)
  );

  INSERT INTO notification_outbox (
    dedupe_key,
    member_id,
    event_type,
    title,
    body,
    data,
    category
  )
  SELECT
    format('trade_terminal_failure:%s:%s', v_trade.id, recipient.member_id),
    recipient.member_id,
    'trade_completion_failed',
    'Accepted trade expired',
    CASE
      WHEN v_reason IN ('The season rolled over before this offer was accepted.',
                        'The selected drop player left this roster in another transaction.')
        AND v_reason !~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
        AND v_reason !~* '(error|exception|violat|duplicate key|permission denied|does not exist|syntax)'
        THEN format('Your accepted trade could not be completed: %s', lower(left(v_reason,1)) || substr(v_reason,2))
      ELSE 'Your accepted trade could not be completed.'
    END,
    jsonb_build_object('tradeId', v_trade.id, 'reason', v_reason),
    'trade'
  FROM (
    SELECT participant.member_id
      FROM trade_participants AS participant
     WHERE participant.trade_id = v_trade.id
  ) AS recipient
  ON CONFLICT (dedupe_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.hold_trade_for_legality_atomic(p_trade_id uuid,p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_trade trades%ROWTYPE; v_teams jsonb; v_reasons jsonb; v_message text;
BEGIN
  SELECT * INTO STRICT v_trade FROM trades WHERE id=p_trade_id AND status='accepted' FOR UPDATE;
  SELECT public.get_trade_roster_preview(p_trade_id,user_id) INTO v_teams FROM league_members WHERE id=v_trade.proposer_member_id;
  SELECT COALESCE(jsonb_agg(reason),'[]'),string_agg(reason->>'message',' ') INTO v_reasons,v_message
    FROM jsonb_array_elements(v_teams) team CROSS JOIN LATERAL jsonb_array_elements(team->'reasons') reason;
  IF jsonb_array_length(v_reasons)=0 THEN
    v_message:=COALESCE(p_reason,'Review this trade before execution.');
    v_reasons:=jsonb_build_array(jsonb_build_object('rule','execution','message',v_message,'suggestedMoves','[]'::jsonb));
  END IF;
  UPDATE trades SET legality_issues=v_reasons,completion_failure_reason=v_message WHERE id=p_trade_id;
  INSERT INTO notification_outbox(dedupe_key,member_id,event_type,title,body,data,category)
  SELECT format('trade_attention:%s:%s:%s',p_trade_id,member_id,md5(v_reasons::text)),member_id,'trade_needs_attention','Trade needs attention',
    rtrim(COALESCE(v_message,'This trade needs a change.'),'.')||'.',
    jsonb_build_object('tradeId',p_trade_id,'reasons',v_reasons),'trade'
    FROM trade_participants WHERE trade_id=p_trade_id ON CONFLICT(dedupe_key) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION private.sync_roster_linked_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_left_roster boolean := TG_OP = 'DELETE' OR OLD.member_id IS DISTINCT FROM NEW.member_id;
  v_cancel_claims boolean;
  v_became_inactive boolean := TG_OP = 'UPDATE'
    AND (NEW.is_on_ir = true OR NEW.is_on_taxi = true)
    AND (OLD.is_on_ir IS DISTINCT FROM NEW.is_on_ir OR OLD.is_on_taxi IS DISTINCT FROM NEW.is_on_taxi);
BEGIN
  IF NOT (v_left_roster OR v_became_inactive) THEN
    RETURN NULL;
  END IF;

  -- An old-season row going away never touches live state.
  IF NOT EXISTS (SELECT 1 FROM league_seasons WHERE id = OLD.league_season_id AND is_current = true) THEN
    RETURN NULL;
  END IF;


  PERFORM private.clear_future_unlocked_lineups(
    OLD.league_id,
    OLD.league_season_id,
    OLD.player_id,
    OLD.member_id
  );

  IF v_left_roster THEN
    DELETE FROM trade_block_items
     WHERE league_id = OLD.league_id
       AND member_id = OLD.member_id
       AND player_id = OLD.player_id;

    v_cancel_claims := private.trade_lifecycle_write_active()
      AND EXISTS (SELECT 1 FROM leagues WHERE id=OLD.league_id AND allow_inactive_trades);
    IF v_cancel_claims THEN
      WITH changed_claims AS (
        UPDATE waiver_claims
           SET status = 'cancelled',
               failure_reason = 'The selected drop player left this roster in another transaction.',
               processed_at = now(),
               drop_player_id = NULL
         WHERE status = 'pending'
           AND league_id = OLD.league_id
           AND league_season_id = OLD.league_season_id
           AND member_id = OLD.member_id
           AND drop_player_id = OLD.player_id
           AND COALESCE(drop_roster_slot,'active')='active'
         RETURNING id, member_id, failure_reason
      )
      INSERT INTO notification_outbox(dedupe_key,member_id,event_type,title,body,data,category)
      SELECT 'trade_claim_cancelled:'||id,member_id,'trade_claim_cancelled','Waiver claim cancelled',
        'Your waiver claim was cancelled: '||rtrim(private.notif_reason(COALESCE(NULLIF(BTRIM(failure_reason),''),'the player is no longer available')),'.')||'.',
        jsonb_build_object('claimId',id),'trade'
      FROM changed_claims
      ON CONFLICT (dedupe_key) DO NOTHING;
    ELSE
      UPDATE waiver_claims
         SET drop_player_id = NULL
       WHERE status = 'pending'
         AND league_id = OLD.league_id
         AND league_season_id = OLD.league_season_id
         AND member_id = OLD.member_id
         AND drop_player_id = OLD.player_id
         AND COALESCE(drop_roster_slot,'active')='active';
    END IF;

    PERFORM private.expire_pending_trades_for_lost_asset(
      OLD.league_id,
      OLD.member_id,
      OLD.player_id
    );
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_next_waiver_claim_atomic(
  p_process_date date
)
RETURNS TABLE (
  processed boolean,
  claim_id uuid,
  member_id uuid,
  player_id uuid,
  status waiver_claim_status,
  failure_reason text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim waiver_claims%ROWTYPE;
  v_league leagues%ROWTYPE;
  v_waiver_log_id uuid;
  v_roster_size int;
  v_active_count int;
  v_projected_active_count int;
  v_drop_roster_id uuid;
  v_drop_slot text;
  v_drop_released boolean;
  v_max_priority int;
  v_failure text;
  v_lock_player_id uuid;
  v_target_league_id uuid;
  v_target_season_id uuid;
  v_ineligible text;
  v_faab_balance int;
  v_player_name text;
  v_candidate record;
  v_to_ir boolean := false;
  v_ir_count int;
  v_ir_eligible boolean;
  v_ir_failure text;
  v_to_taxi boolean := false;
  v_taxi_failure text;
BEGIN
  FOR v_candidate IN
    WITH candidate_groups AS (
      SELECT
        candidate.league_id,
        candidate.league_season_id,
        candidate.player_id,
        min(candidate.process_date) AS process_date
        FROM waiver_claims AS candidate
        JOIN leagues AS claim_league
          ON claim_league.id = candidate.league_id
         AND claim_league.status IN ('active'::league_status, 'playoffs'::league_status, 'offseason'::league_status)
        JOIN league_seasons AS claim_season
          ON claim_season.id = candidate.league_season_id
         AND claim_season.is_current = true
       WHERE candidate.status = 'pending'
         AND candidate.process_date <= p_process_date
         AND (candidate.process_date + time '00:00') AT TIME ZONE coalesce(claim_league.timezone, 'America/Los_Angeles') <= now()
         AND NOT EXISTS (SELECT 1 FROM waiver_wire_log held WHERE held.league_id=candidate.league_id
           AND held.league_season_id=candidate.league_season_id AND held.player_id=candidate.player_id
           AND held.cleared_at IS NULL AND held.clears_at > (candidate.process_date + time '00:00') AT TIME ZONE coalesce(claim_league.timezone, 'America/Los_Angeles'))
       GROUP BY candidate.league_id, candidate.league_season_id, candidate.player_id
    ), league_candidates AS (
      SELECT DISTINCT ON (candidate_groups.league_id, candidate_groups.league_season_id)
        candidate_groups.*
        FROM candidate_groups
       ORDER BY candidate_groups.league_id, candidate_groups.league_season_id,
         candidate_groups.process_date, candidate_groups.player_id
    )
    SELECT league_candidates.league_id, league_candidates.league_season_id
      FROM league_candidates
     ORDER BY league_candidates.process_date, league_candidates.league_id,
       league_candidates.league_season_id, league_candidates.player_id
     LIMIT 128
  LOOP
    BEGIN
      IF NOT pg_try_advisory_xact_lock(hashtext(v_candidate.league_id::text), hashtext(v_candidate.league_season_id::text)) THEN
        CONTINUE;
      END IF;
      v_target_league_id := v_candidate.league_id;
      v_target_season_id := v_candidate.league_season_id;

      PERFORM 1
        FROM waiver_priorities AS wp_lock
       WHERE wp_lock.league_id = v_target_league_id
         AND wp_lock.league_season_id = v_target_season_id
       ORDER BY wp_lock.priority
       FOR UPDATE;

      SELECT wc.*
        INTO v_claim
        FROM waiver_claims AS wc
        JOIN waiver_priorities AS wp
          ON wp.league_id = wc.league_id
         AND wp.league_season_id = wc.league_season_id
         AND wp.member_id = wc.member_id
        JOIN leagues AS claim_league
          ON claim_league.id = wc.league_id
         AND claim_league.status IN ('active'::league_status, 'playoffs'::league_status, 'offseason'::league_status)
        JOIN league_seasons AS claim_season
          ON claim_season.id = wc.league_season_id
         AND claim_season.is_current = true
       WHERE wc.status = 'pending'
         AND wc.process_date <= p_process_date
         AND (wc.process_date + time '00:00') AT TIME ZONE coalesce(claim_league.timezone, 'America/Los_Angeles') <= now()
         AND NOT EXISTS (SELECT 1 FROM waiver_wire_log held WHERE held.league_id=wc.league_id
           AND held.league_season_id=wc.league_season_id AND held.player_id=wc.player_id
           AND held.cleared_at IS NULL AND held.clears_at > (wc.process_date + time '00:00') AT TIME ZONE coalesce(claim_league.timezone, 'America/Los_Angeles'))
         AND wc.league_id = v_target_league_id
         AND wc.league_season_id = v_target_season_id
       ORDER BY
         wc.process_date ASC,
         CASE WHEN claim_league.waiver_mode = 'faab' THEN wc.bid_amount END DESC NULLS LAST,
         wp.priority ASC,
         wc.claim_order ASC,
         wc.submitted_at ASC,
         wc.id ASC
       LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Waiver candidate changed.' USING ERRCODE = 'PW001';
      END IF;

      -- Never wait for another team while an earlier batch item retains league rows.
      -- A busy head defers its whole league; lower-priority claims cannot pass it.
      IF NOT pg_try_advisory_xact_lock(hashtext(v_claim.league_id::text), hashtext(v_claim.member_id::text)) THEN
        RAISE EXCEPTION 'Waiver team is busy.' USING ERRCODE = 'PW001';
      END IF;

      -- A trade can clear the pending drop while we select the candidate.
      SELECT wc.* INTO v_claim FROM waiver_claims AS wc
       WHERE wc.id = v_claim.id AND wc.status = 'pending'
         AND wc.league_id = v_target_league_id AND wc.league_season_id = v_target_season_id
         AND wc.member_id = v_claim.member_id AND wc.player_id = v_claim.player_id
         AND wc.process_date <= p_process_date
         AND (wc.process_date + time '00:00') AT TIME ZONE coalesce((SELECT timezone FROM leagues WHERE id=wc.league_id), 'America/Los_Angeles') <= now()
         AND NOT EXISTS (SELECT 1 FROM waiver_wire_log held WHERE held.league_id=wc.league_id
           AND held.league_season_id=wc.league_season_id AND held.player_id=wc.player_id
           AND held.cleared_at IS NULL AND held.clears_at > (wc.process_date + time '00:00') AT TIME ZONE coalesce((SELECT timezone FROM leagues WHERE id=wc.league_id), 'America/Los_Angeles'))
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Waiver candidate changed.' USING ERRCODE = 'PW001';
      END IF;

      FOR v_lock_player_id IN
        SELECT DISTINCT pid
          FROM unnest(ARRAY[v_claim.player_id, v_claim.drop_player_id]::uuid[]) AS t(pid)
         WHERE pid IS NOT NULL
         ORDER BY pid ASC
      LOOP
        IF NOT pg_try_advisory_xact_lock(hashtext(v_claim.league_id::text), hashtext(v_lock_player_id::text)) THEN
          RAISE EXCEPTION 'Waiver player is busy.' USING ERRCODE = 'PW001';
        END IF;
      END LOOP;

      SELECT wwl.id
        INTO v_waiver_log_id
        FROM waiver_wire_log AS wwl
       WHERE wwl.league_id = v_claim.league_id
         AND wwl.league_season_id = v_claim.league_season_id
         AND wwl.player_id = v_claim.player_id
         AND wwl.cleared_at IS NULL
         AND wwl.clears_at <= now()
       ORDER BY wwl.clears_at
       LIMIT 1
       FOR UPDATE;

      SELECT *
        INTO v_league
        FROM leagues
       WHERE id = v_claim.league_id
       FOR UPDATE NOWAIT;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'League not found.'
          USING ERRCODE = 'P0002';
      END IF;

      IF v_league.status NOT IN ('active'::league_status, 'playoffs'::league_status, 'offseason'::league_status) THEN
        RAISE EXCEPTION 'Waivers require an active or playoff season.'
          USING ERRCODE = 'P0001';
      END IF;

      PERFORM 1
        FROM league_seasons AS season
       WHERE season.id = v_claim.league_season_id
         AND season.is_current = true
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Waivers require the current season.'
          USING ERRCODE = 'P0001';
      END IF;

      SELECT display_name
        INTO v_player_name
        FROM players
       WHERE id = v_claim.player_id;

      BEGIN
        PERFORM private.assert_weekly_add_available(v_claim.league_id, v_claim.league_season_id, v_claim.member_id);
      EXCEPTION
        WHEN SQLSTATE 'PA001' THEN
          RETURN QUERY SELECT * FROM private.fail_waiver_claim(
            v_claim.id,
            v_claim.league_id,
            v_claim.league_season_id,
            v_claim.member_id,
            v_claim.player_id,
            'failed_roster'::waiver_claim_status,
            SQLERRM,
            'waiver_claim_failed_add_limit',
            'Waiver claim failed',
            jsonb_build_object('bid_amount', v_claim.bid_amount)
          );
          RETURN;
      END;

      IF v_league.waiver_mode = 'faab' THEN
        v_faab_balance := private.available_faab_balance(v_claim.league_id, v_claim.league_season_id, v_claim.member_id);
        IF v_faab_balance < v_claim.bid_amount THEN
          v_failure := 'Insufficient FAAB budget for this bid.';
          RETURN QUERY SELECT * FROM private.fail_waiver_claim(
            v_claim.id,
            v_claim.league_id,
            v_claim.league_season_id,
            v_claim.member_id,
            v_claim.player_id,
            'failed_priority'::waiver_claim_status,
            v_failure,
            'faab_bid_failed',
            'FAAB bid failed',
            jsonb_build_object('bid_amount', v_claim.bid_amount)
          );
          RETURN;
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
          FROM roster_players AS rp
         WHERE rp.league_id = v_claim.league_id
           AND rp.league_season_id = v_claim.league_season_id
           AND rp.player_id = v_claim.player_id
         FOR UPDATE
      ) THEN
        v_failure := 'Player already on a roster.';
        RETURN QUERY SELECT * FROM private.fail_waiver_claim(
          v_claim.id,
          v_claim.league_id,
          v_claim.league_season_id,
          v_claim.member_id,
          v_claim.player_id,
          'failed_priority'::waiver_claim_status,
          v_failure
        );
        RETURN;
      END IF;

      v_roster_size := v_league.roster_size;

      SELECT string_agg(problem.message,' ' ORDER BY problem.kind,problem.player_name,problem.roster_player_id)
        INTO v_ineligible FROM private.roster_problems(v_claim.league_id,v_claim.league_season_id,v_claim.member_id) problem
        LEFT JOIN roster_players chosen ON chosen.id=problem.roster_player_id
          AND chosen.player_id=v_claim.drop_player_id AND v_claim.drop_roster_slot IN ('taxi','ir')
       WHERE chosen.id IS NULL;
      IF v_ineligible IS NOT NULL THEN
        RETURN QUERY SELECT * FROM private.fail_waiver_claim(
          v_claim.id,v_claim.league_id,v_claim.league_season_id,v_claim.member_id,v_claim.player_id,
          'failed_roster'::waiver_claim_status,v_ineligible
        );
        RETURN;
      END IF;

      v_drop_roster_id := NULL;
      v_drop_released := false;
      IF v_claim.drop_roster_slot IN ('taxi','ir') THEN
        SELECT validation.roster_player_id, validation.failure_reason
          INTO v_drop_roster_id, v_failure
          FROM private.validate_waiver_claim_drop_player(
            v_claim.league_id,v_claim.league_season_id,v_claim.member_id,v_claim.drop_player_id,
            'Drop player is no longer on this roster.') validation;
        IF v_claim.drop_player_id IS NULL OR v_drop_roster_id IS NULL OR v_failure IS NOT NULL THEN
          RAISE EXCEPTION '%',COALESCE(v_failure,'Drop player is no longer on this roster.') USING ERRCODE='PA008';
        END IF;
        SELECT CASE WHEN is_on_taxi THEN 'taxi' WHEN is_on_ir THEN 'ir' ELSE 'active' END INTO v_drop_slot
          FROM roster_players WHERE id=v_drop_roster_id;
        IF v_drop_slot<>v_claim.drop_roster_slot THEN
          RAISE EXCEPTION 'Drop player is no longer in the selected roster slot.' USING ERRCODE='PA008';
        END IF;
        UPDATE waiver_claims SET status='succeeded',processed_at=now(),failure_reason=NULL WHERE id=v_claim.id;
        UPDATE waiver_claims AS sibling SET status='cancelled',processed_at=now(),
          failure_reason='The selected drop player was used by another successful waiver claim.'
          WHERE sibling.league_id=v_claim.league_id AND sibling.league_season_id=v_claim.league_season_id
            AND sibling.member_id=v_claim.member_id AND sibling.status='pending' AND sibling.drop_player_id=v_claim.drop_player_id;
        PERFORM private.release_roster_player_to_waivers(v_drop_roster_id,v_claim.league_id,v_claim.league_season_id,
          v_claim.member_id,v_claim.drop_player_id,'waiver_drop',v_claim.id);
        v_drop_released := true;
      END IF;

      v_to_ir := false;
      v_ir_failure := NULL;
      IF v_claim.to_ir THEN
        SELECT private.is_ir_designation(injury_status) INTO v_ir_eligible
          FROM players WHERE id = v_claim.player_id FOR SHARE;
        SELECT count(*) INTO v_ir_count FROM roster_players AS ir_roster
         WHERE ir_roster.member_id = v_claim.member_id AND ir_roster.league_season_id = v_claim.league_season_id AND ir_roster.is_on_ir;
        v_ir_failure := CASE
          WHEN NOT COALESCE(v_ir_eligible, false) THEN 'Player is no longer IR eligible.'
          WHEN v_ir_count >= COALESCE(v_league.ir_slots, 2) THEN 'Your IR slots are full.'
          WHEN v_league.status = 'offseason'::league_status THEN 'IR moves are unavailable in the offseason.'
          ELSE NULL
        END;
        v_to_ir := v_ir_failure IS NULL;
      END IF;

      v_to_taxi := false;
      v_taxi_failure := NULL;
      IF v_claim.to_taxi THEN
        BEGIN
          PERFORM private.authorize_taxi_acquisition(v_claim.league_id,v_claim.league_season_id,v_claim.member_id,v_claim.player_id,'waiver',v_claim.id);
          PERFORM private.assert_taxi_acquisition_allowed(v_claim.league_id,v_claim.league_season_id,v_claim.member_id,v_claim.player_id);
          v_to_taxi := true;
        EXCEPTION WHEN SQLSTATE 'P0001' THEN
          v_taxi_failure := SQLERRM;
        END;
      END IF;

      IF v_drop_released AND ((v_claim.to_ir AND NOT v_to_ir) OR (v_claim.to_taxi AND NOT v_to_taxi)) THEN
        RAISE EXCEPTION '%',COALESCE(v_ir_failure,v_taxi_failure,'The selected destination is unavailable.') USING ERRCODE='PA008';
      END IF;

      SELECT count(*)
        INTO v_active_count
        FROM roster_players AS rp
       WHERE rp.league_id = v_claim.league_id
         AND rp.league_season_id = v_claim.league_season_id
         AND rp.member_id = v_claim.member_id
         AND rp.is_on_ir = false
         AND rp.is_on_taxi = false;

      v_projected_active_count := v_active_count + CASE WHEN v_to_ir OR v_to_taxi THEN 0 ELSE 1 END - CASE WHEN v_claim.drop_player_id IS NULL OR v_drop_released OR v_to_ir OR v_to_taxi THEN 0 ELSE 1 END;

      IF NOT v_to_ir AND NOT v_to_taxi AND v_projected_active_count > COALESCE(v_roster_size, 20) THEN
        v_failure := CASE
          WHEN v_claim.to_ir THEN v_ir_failure || ' Your active roster is full.'
          WHEN v_claim.to_taxi THEN v_taxi_failure || ' Your active roster is full.'
          WHEN v_claim.drop_player_id IS NULL THEN 'Roster full and no drop player specified.'
          ELSE 'Waiver claim would leave your active roster over the limit.'
        END;
        IF v_drop_released THEN
          RAISE EXCEPTION '%',v_failure USING ERRCODE='PA008';
        END IF;
        RETURN QUERY SELECT * FROM private.fail_waiver_claim(
          v_claim.id,
          v_claim.league_id,
          v_claim.league_season_id,
          v_claim.member_id,
          v_claim.player_id,
          'failed_roster'::waiver_claim_status,
          v_failure
        );
        RETURN;
      END IF;

      IF v_claim.drop_player_id IS NOT NULL AND NOT v_drop_released AND NOT v_to_ir AND NOT v_to_taxi THEN
        SELECT validation.roster_player_id, validation.failure_reason
          INTO v_drop_roster_id, v_failure
          FROM private.validate_waiver_claim_drop_player(
            v_claim.league_id,
            v_claim.league_season_id,
            v_claim.member_id,
            v_claim.drop_player_id,
            'Drop player is no longer on this active roster.'
          ) AS validation;

        IF v_failure IS NULL AND EXISTS(SELECT 1 FROM roster_players WHERE id=v_drop_roster_id AND (is_on_ir OR is_on_taxi)) THEN
          v_failure := 'Drop player is no longer on this active roster.';
        END IF;
        IF v_failure IS NOT NULL THEN
          RETURN QUERY SELECT * FROM private.fail_waiver_claim(
            v_claim.id,
            v_claim.league_id,
            v_claim.league_season_id,
            v_claim.member_id,
            v_claim.player_id,
            'failed_roster'::waiver_claim_status,
            v_failure
          );
          RETURN;
        END IF;
      END IF;

      -- Mark the claim before the drop is released: the roster-lifecycle trigger
      -- clears stale drop selections on pending claims, and this claim's recorded
      -- drop must survive as history.
      UPDATE waiver_claims
         SET status = 'succeeded',
             processed_at = now(),
             failure_reason = NULL
       WHERE id = v_claim.id;

      IF v_drop_roster_id IS NOT NULL AND NOT v_drop_released THEN
        UPDATE waiver_claims AS sibling SET status='cancelled', processed_at=now(),
          failure_reason='The selected drop player was used by another successful waiver claim.'
          WHERE sibling.league_id=v_claim.league_id AND sibling.league_season_id=v_claim.league_season_id
            AND sibling.member_id=v_claim.member_id AND sibling.status='pending' AND sibling.drop_player_id=v_claim.drop_player_id;
        PERFORM private.release_roster_player_to_waivers(
          v_drop_roster_id,
          v_claim.league_id,
          v_claim.league_season_id,
          v_claim.member_id,
          v_claim.drop_player_id,
          'waiver_drop',
          v_claim.id
        );
      END IF;

      INSERT INTO roster_players (
        league_id,
        league_season_id,
        member_id,
        player_id,
        acquired_via,
        is_on_ir,
        is_on_taxi
      )
      VALUES (
        v_claim.league_id,
        v_claim.league_season_id,
        v_claim.member_id,
        v_claim.player_id,
        'waiver',
        v_to_ir,
        v_to_taxi
      );

      PERFORM private.assert_accepted_trade_capacity(v_claim.league_id,v_claim.league_season_id,v_claim.member_id);
      IF v_to_taxi THEN
        UPDATE public.notification_outbox SET body='You won a player on waivers. Added to your taxi squad.',
          data=data || jsonb_build_object('destination','taxi','body','Your waiver claim succeeded. Placed on taxi.')
        WHERE dedupe_key='waiver_claim_won:' || v_claim.id::text || ':' || v_claim.member_id::text;
      END IF;

      INSERT INTO roster_transactions (
        league_id,
        league_season_id,
        member_id,
        player_id,
        transaction_type,
        related_claim_id,
        acquired_to_taxi
      )
      VALUES (
        v_claim.league_id,
        v_claim.league_season_id,
        v_claim.member_id,
        v_claim.player_id,
        'waiver_add',
        v_claim.id,
        v_to_taxi
      );

      UPDATE waiver_wire_log
         SET cleared_at = now(),
             claimed_by_claim_id = v_claim.id
       WHERE id = v_waiver_log_id;

      IF v_league.waiver_mode = 'faab' THEN
        UPDATE faab_balances AS balance_row
           SET balance = balance_row.balance - v_claim.bid_amount,
               updated_at = now()
         WHERE balance_row.league_id = v_claim.league_id
           AND balance_row.league_season_id = v_claim.league_season_id
           AND balance_row.member_id = v_claim.member_id;
      END IF;

      PERFORM private.consume_weekly_add(v_claim.league_id, v_claim.league_season_id, v_claim.member_id);

      SELECT max(wp.priority)
        INTO v_max_priority
        FROM waiver_priorities AS wp
       WHERE wp.league_id = v_claim.league_id
         AND wp.league_season_id = v_claim.league_season_id;

      UPDATE waiver_priorities AS priority_row
         SET priority = COALESCE(v_max_priority, 0) + 1
       WHERE priority_row.league_id = v_claim.league_id
         AND priority_row.league_season_id = v_claim.league_season_id
         AND priority_row.member_id = v_claim.member_id;

      PERFORM private.log_league_activity(
        v_claim.league_id,
        v_claim.league_season_id,
        CASE WHEN v_league.waiver_mode = 'faab' THEN 'faab_bid_won' ELSE 'waiver_claim_succeeded' END,
        'league',
        CASE WHEN v_league.waiver_mode = 'faab' THEN 'FAAB bid won' ELSE 'Waiver claim succeeded' END,
        COALESCE(v_player_name, 'Player') || CASE
          WHEN v_league.waiver_mode = 'faab' THEN format(' won for $%s.', v_claim.bid_amount)
          ELSE ' added from waivers.'
        END || CASE WHEN v_to_taxi THEN ' Placed on taxi.' ELSE '' END,
        NULL,
        v_claim.member_id,
        v_claim.player_id,
        NULL,
        v_claim.id,
        jsonb_build_object('bid_amount', v_claim.bid_amount, 'waiver_mode', v_league.waiver_mode)
      );

      RETURN QUERY
        SELECT true, v_claim.id, v_claim.member_id, v_claim.player_id, 'succeeded'::waiver_claim_status, NULL::text;

      RETURN QUERY
      WITH failed AS (
        UPDATE waiver_claims AS wc_other
           SET status = 'failed_priority',
               processed_at = now(),
               failure_reason = CASE
                 WHEN v_league.waiver_mode = 'faab' THEN 'Claimed by a higher FAAB bid or tiebreaker.'
                 ELSE 'Claimed by higher-priority team.'
               END
         WHERE wc_other.status = 'pending'
           AND wc_other.league_id = v_claim.league_id
           AND wc_other.league_season_id = v_claim.league_season_id
           AND wc_other.player_id = v_claim.player_id
           AND wc_other.id <> v_claim.id
         RETURNING wc_other.id, wc_other.member_id, wc_other.player_id, wc_other.status, wc_other.failure_reason, wc_other.bid_amount
      ),
      logged AS (
        INSERT INTO league_activity (
          league_id,
          league_season_id,
          target_member_id,
          related_player_id,
          related_claim_id,
          event_type,
          visibility,
          title,
          body,
          metadata
        )
        SELECT
          v_claim.league_id,
          v_claim.league_season_id,
          failed.member_id,
          failed.player_id,
          failed.id,
          CASE WHEN v_league.waiver_mode = 'faab' THEN 'faab_bid_lost' ELSE 'waiver_claim_failed_priority' END,
          'league',
          CASE WHEN v_league.waiver_mode = 'faab' THEN 'FAAB bid lost' ELSE 'Waiver claim failed' END,
          failed.failure_reason,
          jsonb_build_object('bid_amount', failed.bid_amount, 'winning_bid_amount', v_claim.bid_amount)
        FROM failed
        RETURNING id
      )
      SELECT true, failed.id, failed.member_id, failed.player_id, failed.status, failed.failure_reason
        FROM failed;
      RETURN;
    EXCEPTION WHEN SQLSTATE 'PA008' OR SQLSTATE 'PA010' OR SQLSTATE 'PT409' OR SQLSTATE 'PA004' THEN
      IF SQLSTATE='PA004' AND COALESCE(v_claim.drop_roster_slot,'active') NOT IN ('taxi','ir') THEN
        RAISE;
      END IF;
      RETURN QUERY SELECT * FROM private.fail_waiver_claim(
        v_claim.id,
        v_claim.league_id,
        v_claim.league_season_id,
        v_claim.member_id,
        v_claim.player_id,
        'failed_roster'::waiver_claim_status,
        SQLERRM
      );
      RETURN;
    WHEN SQLSTATE 'PW001' OR lock_not_available THEN
      -- Release this attempt when its team, player, or league is busy.
      -- A batch can already hold a different league in the opposite order.
      CONTINUE;
    END;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.enqueue_rookie_pick_notification(p_draft_id uuid,p_member_id uuid,p_player_id uuid,p_pick_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='250ms' SET statement_timeout='3s' AS $$
BEGIN
  PERFORM private.enqueue_notifications(jsonb_build_array(jsonb_build_object(
    'dedupe_key','rookie-pick:'||p_pick_id::text||':'||p_member_id::text,
    'member_id',p_member_id,'event_type','rookie_draft_pick','title','Rookie pick made',
    'body','You drafted a player.',
    'data',jsonb_build_object('draftId',p_draft_id,'playerId',p_player_id,'pickId',p_pick_id),'category','draft')));
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_waiver_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_event text;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF;
  v_event := CASE WHEN NEW.status = 'succeeded' THEN 'waiver_claim_won'
    WHEN NEW.status IN ('failed_priority','failed_roster') THEN 'waiver_claim_lost' END;
  IF v_event IS NOT NULL THEN
    PERFORM private.notif_enqueue(v_event,NEW.id::text,NEW.league_id,NEW.member_id,
      jsonb_build_object('claimId',NEW.id,'playerId',NEW.player_id,
        'body',COALESCE(NEW.failure_reason,'Your waiver claim succeeded.'),
        'title',CASE WHEN NEW.status = 'succeeded' THEN 'Waiver claim won' ELSE 'Waiver claim lost' END,
        'copy',CASE WHEN NEW.status = 'succeeded' THEN 'You won a player on waivers.'
          WHEN NULLIF(BTRIM(NEW.failure_reason), '') IS NOT NULL THEN format('Your waiver claim failed: %s',rtrim(private.notif_reason(NEW.failure_reason),'.')||'.')
          ELSE 'You did not get the player you claimed.' END));
    IF NOT EXISTS (SELECT 1 FROM public.waiver_claims pending WHERE pending.league_id = NEW.league_id
      AND pending.league_season_id = NEW.league_season_id AND pending.member_id = NEW.member_id
      AND pending.process_date <= NEW.process_date AND pending.status = 'pending') THEN
      PERFORM private.notif_enqueue('waivers_processed',NEW.league_season_id::text || ':' || NEW.process_date::text,
        NEW.league_id,NEW.member_id,jsonb_build_object('leagueSeasonId',NEW.league_season_id,
          'title','Waivers processed','copy','Your waiver claims were processed.'));
    END IF;
  END IF;
  IF NEW.status = 'failed_priority' AND EXISTS (
    SELECT 1 FROM public.waiver_wire_log settled
    JOIN public.waiver_claims winner ON winner.id=settled.claimed_by_claim_id
    JOIN public.leagues league ON league.id=settled.league_id AND league.waiver_mode='faab'
    WHERE settled.league_id=NEW.league_id AND settled.league_season_id=NEW.league_season_id
      AND settled.player_id=NEW.player_id AND settled.cleared_at=NEW.processed_at
      AND winner.league_id=NEW.league_id AND winner.league_season_id=NEW.league_season_id
      AND winner.player_id=NEW.player_id AND winner.status='succeeded'
      AND winner.processed_at=NEW.processed_at AND winner.bid_amount>NEW.bid_amount
  ) THEN
    PERFORM private.notif_enqueue('faab_outbid',NEW.id::text,NEW.league_id,NEW.member_id,
      jsonb_build_object('claimId',NEW.id,'playerId',NEW.player_id,
        'title','FAAB outbid','copy','You were outbid on the waiver wire.'));
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_draft_clock(p_draft_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.drafts%ROWTYPE;
  p public.snake_draft_picks%ROWTYPE;
  n public.snake_draft_picks%ROWTYPE;
  seats int;
  nominator uuid;
  next_nominator uuid;
  resets int;
BEGIN
  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id;
  IF d.status <> 'in_progress' OR d.is_mock THEN RETURN; END IF;
  IF d.draft_type = 'auction' THEN
    SELECT count(*) INTO seats FROM public.draft_orders WHERE draft_id = d.id;
    IF seats = 0 OR EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = d.id AND status = 'open') THEN RETURN; END IF;
    SELECT member_id INTO nominator FROM public.draft_orders
      WHERE draft_id = d.id AND position = ((d.current_nomination_order - 1) % seats) + 1;
    SELECT member_id INTO next_nominator FROM public.draft_orders
      WHERE draft_id = d.id AND position = (d.current_nomination_order % seats) + 1;
    -- A reset restarts the order on the same draft, so turns are keyed per reset.
    SELECT count(*) INTO resets FROM public.draft_audit_logs WHERE draft_id = d.id AND action = 'reset';
    PERFORM private.notif_enqueue('draft_on_clock',d.id::text || ':nomination:' || resets || ':' || d.current_nomination_order,d.league_id,nominator,
      jsonb_build_object('draftId',d.id,'resets',resets,'nominationOrder',d.current_nomination_order,'body','You are on the clock to nominate a player.','title','Your turn to nominate','copy','You are on the clock to nominate a player in your '||CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft.'));
    IF next_nominator IS DISTINCT FROM nominator THEN
      PERFORM private.notif_enqueue('draft_coming_soon',d.id::text || ':nomination:' || resets || ':' || (d.current_nomination_order + 1),d.league_id,next_nominator,
        jsonb_build_object('draftId',d.id,'resets',resets,'nominationOrder',d.current_nomination_order + 1,'title','You nominate next','copy','Your '||CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft nomination is next.'));
    END IF;
    RETURN;
  END IF;
  SELECT * INTO p FROM public.snake_draft_picks WHERE draft_id = d.id AND picked_at IS NULL AND skipped_at IS NULL
    ORDER BY overall_pick LIMIT 1;
  IF p.id IS NULL OR p.timer_expires_at IS NULL THEN RETURN; END IF;
  PERFORM private.notif_enqueue('draft_on_clock',p.id::text,d.league_id,p.member_id,
    jsonb_build_object('draftId',d.id,'pickId',p.id,'body',format('You are on the clock for pick %s.',p.overall_pick),'title','You are on the clock','copy',format('You are on the clock for pick %s in your %s draft.',p.overall_pick,CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END)));
  SELECT * INTO n FROM public.snake_draft_picks WHERE draft_id = d.id AND overall_pick > p.overall_pick
    AND picked_at IS NULL AND skipped_at IS NULL ORDER BY overall_pick LIMIT 1;
  IF n.id IS NOT NULL THEN
    PERFORM private.notif_enqueue('draft_coming_soon',n.id::text,d.league_id,n.member_id,
      jsonb_build_object('draftId',d.id,'pickId',n.id,'title','You are up next','copy',format('Pick %s is next in your %s draft.',n.overall_pick,CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END)));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_draft_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_event text;
  v_occurrence text;
  deadline timestamptz;
  m record;
BEGIN
  IF NEW.is_mock THEN RETURN NEW; END IF;
  IF TG_NARGS > 0 AND TG_ARGV[0] = 'turns' THEN
    PERFORM private.notif_draft_clock(NEW.id);
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    v_event := CASE WHEN NEW.status = 'in_progress' AND TG_OP = 'UPDATE' AND OLD.status = 'paused' THEN 'draft_resumed'
      WHEN NEW.status = 'in_progress' THEN 'draft_started'
      WHEN NEW.status = 'paused' THEN 'draft_paused' WHEN NEW.status = 'completed' THEN 'draft_finished' END;
    v_occurrence := CASE WHEN v_event IN ('draft_paused','draft_resumed') THEN NEW.id::text || ':' || gen_random_uuid()::text ELSE NEW.id::text END;
    IF v_event IS NOT NULL AND v_event<>'draft_resumed' THEN
      FOR m IN SELECT id FROM public.league_members WHERE league_id = NEW.league_id LOOP
        PERFORM private.notif_enqueue(v_event,v_occurrence,NEW.league_id,m.id,jsonb_build_object('draftId',NEW.id,
          'title',CASE v_event WHEN 'draft_started' THEN 'Draft started' WHEN 'draft_paused' THEN 'Draft paused' ELSE 'Draft finished' END,
          'copy',CASE v_event WHEN 'draft_started' THEN 'Your '||CASE NEW.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft has started.'
            WHEN 'draft_paused' THEN 'Your '||CASE NEW.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft is paused.'
            ELSE 'Your '||CASE NEW.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft is finished.' END));
      END LOOP;
    END IF;
  END IF;
  -- Auction turns are keyed by the reset generation, which a reset writes after
  -- this statement; the deferred triggers compute them from the settled draft.
  IF NEW.draft_type IS DISTINCT FROM 'auction' THEN
    PERFORM private.notif_draft_clock(NEW.id);
  END IF;
  IF v_event='draft_resumed' THEN
    SELECT timer_expires_at INTO deadline FROM public.snake_draft_picks
      WHERE draft_id=NEW.id AND picked_at IS NULL AND skipped_at IS NULL ORDER BY overall_pick LIMIT 1;
    IF deadline>clock_timestamp() THEN
      UPDATE public.notification_outbox SET available_at=greatest(clock_timestamp(),
        CASE WHEN event_type='draft_timer_expiring' THEN deadline-interval '1 minute' ELSE clock_timestamp() END)
        WHERE data->>'draftId'=NEW.id::text
          AND event_type IN ('draft_on_clock','draft_coming_soon','draft_timer_expiring')
          AND delivered_at IS NULL AND dead_lettered_at IS NULL AND suppressed_at IS NULL AND expo_ticket_id IS NULL;
      IF EXISTS (SELECT 1 FROM public.notification_outbox WHERE data->>'draftId'=NEW.id::text AND event_type='draft_on_clock'
        AND delivered_at IS NULL AND dead_lettered_at IS NULL AND suppressed_at IS NULL AND expo_ticket_id IS NULL
        AND NOT private.notif_is_stale(event_type,data)) THEN
        BEGIN
          PERFORM public.invoke_edge_function('process-trades');
        EXCEPTION WHEN OTHERS THEN
          RAISE LOG 'Resumed draft notification wake failed; minute dispatcher will retry: %',SQLSTATE;
        END;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_draft_audit_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.drafts%ROWTYPE;
  m record;
BEGIN
  SELECT * INTO d FROM public.drafts WHERE id = NEW.draft_id;
  IF NOT d.is_mock AND NEW.action = 'auto_pick' THEN
    PERFORM private.notif_enqueue('draft_auto_picked',NEW.id::text,d.league_id,(NEW.metadata->>'memberId')::uuid,
      jsonb_build_object('draftId',d.id,'playerId',NEW.metadata->>'playerId',
        'title','Auto-picked for you','copy','A player was auto-picked for you in your '||CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft.'));
  ELSIF NOT d.is_mock AND NEW.action='resume' AND d.status='in_progress'
    AND (NEW.metadata->>'previousStatus'='paused'
      OR NEW.metadata->>'reason'='member_absent_rejoined') THEN
    FOR m IN SELECT id FROM public.league_members WHERE league_id=d.league_id LOOP
      PERFORM private.notif_enqueue('draft_resumed',NEW.id::text,d.league_id,m.id,
        jsonb_build_object('draftId',d.id,'title','Draft resumed','copy','Your '||CASE d.draft_type WHEN 'auction' THEN 'auction' ELSE 'rookie' END||' draft has resumed.'));
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_player_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  r record;
  v_occurrence text := NEW.id::text || ':' || gen_random_uuid()::text;
  v_player text;
BEGIN
  IF OLD.injury_status IS NOT DISTINCT FROM NEW.injury_status THEN RETURN NEW; END IF;
  v_player := private.notif_name(NEW.display_name, 'A player');
  FOR r IN SELECT DISTINCT roster.league_id,roster.member_id FROM public.roster_players roster
    JOIN public.league_seasons season ON season.id = roster.league_season_id AND season.is_current
    WHERE roster.player_id = NEW.id LOOP
    PERFORM private.notif_enqueue('owned_player_status',v_occurrence,r.league_id,r.member_id,
      jsonb_build_object('playerId',NEW.id,'body',NEW.display_name || ': ' || COALESCE(NEW.injury_status,'Available'),
        'title',format('%s status update',v_player),
        'copy',CASE WHEN NEW.injury_status IS NULL OR lower(NEW.injury_status) IN ('healthy','active','available')
          THEN format('%s is available again.',v_player)
          ELSE format('%s is now listed as %s.',v_player,NEW.injury_status) END));
    IF NEW.injury_status IS NOT NULL AND lower(NEW.injury_status) NOT IN ('healthy','active','available') THEN
      PERFORM private.notif_enqueue('owned_player_injured',v_occurrence,r.league_id,r.member_id,
        jsonb_build_object('playerId',NEW.id,'title','Player injured','copy',format('%s is listed as %s.',v_player,COALESCE(NEW.injury_status,'injured'))));
    END IF;
    IF lower(NEW.injury_status) IN ('out','o','ruled out') THEN
      PERFORM private.notif_enqueue('owned_player_ruled_out',v_occurrence,r.league_id,r.member_id,
        jsonb_build_object('playerId',NEW.id,'title','Player ruled out','copy',format('%s is ruled out.',v_player)));
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_announcement_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE m record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.league_members WHERE id=NEW.author_member_id AND league_id=NEW.league_id AND role IN ('commissioner','co_commissioner')) THEN
    RAISE EXCEPTION 'Commissioner author required' USING ERRCODE='42501';
  END IF;
  FOR m IN SELECT id FROM public.league_members WHERE league_id=NEW.league_id AND id<>NEW.author_member_id LOOP
    PERFORM private.notif_enqueue('commissioner_announcement',NEW.id::text,NEW.league_id,m.id,
      jsonb_build_object('announcementId',NEW.id,'body',NEW.body,'title','Commissioner announcement'));
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_league_trade_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m record;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.status <> 'completed' THEN RETURN NEW; END IF;
  FOR m IN SELECT id FROM public.league_members member WHERE league_id = NEW.league_id
    AND NOT EXISTS (SELECT 1 FROM public.trade_participants participant WHERE participant.trade_id = NEW.id AND participant.member_id = member.id)
  LOOP
    PERFORM private.notif_enqueue('league_trade',NEW.id::text,NEW.league_id,m.id,
      jsonb_build_object('tradeId',NEW.id,'title','League trade','copy','A trade was completed in your league. Open the trade for details.'));
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_matchup_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m record;
  v_loser uuid;
BEGIN
  IF OLD.is_finalized OR NOT NEW.is_finalized OR NEW.is_voided OR NEW.matchup_type = 'regular_season' OR NEW.winner_member_id IS NULL THEN RETURN NEW; END IF;
  v_loser := CASE WHEN NEW.winner_member_id = NEW.home_member_id THEN NEW.away_member_id ELSE NEW.home_member_id END;
  PERFORM private.notif_enqueue('playoff_eliminated',NEW.id::text,NEW.league_id,v_loser,
    jsonb_build_object('matchupId',NEW.id,'title','Season over',
      'copy',format('Your season ended in week %s.',COALESCE(NEW.end_week_number,NEW.week_number))));
  IF NEW.matchup_type = 'playoff_final' THEN
    FOR m IN SELECT id FROM public.league_members WHERE league_id = NEW.league_id LOOP
      PERFORM private.notif_enqueue('champion',NEW.league_season_id::text,NEW.league_id,m.id,
        jsonb_build_object('matchupId',NEW.id,'winnerMemberId',NEW.winner_member_id,'title','League champion',
          'copy',CASE WHEN m.id = NEW.winner_member_id THEN 'You won the league title!'
            ELSE 'The league title has been decided.' END));
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_season_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m record;
  seeds uuid[];
BEGIN
  IF TG_OP = 'INSERT' AND NEW.is_current AND EXISTS (
    SELECT 1 FROM public.league_seasons WHERE league_id = NEW.league_id AND season_year < NEW.season_year
  ) THEN
    FOR m IN SELECT id FROM public.league_members WHERE league_id = NEW.league_id LOOP
      PERFORM private.notif_enqueue('season_rollover',NEW.id::text,NEW.league_id,m.id,
        jsonb_build_object('leagueSeasonId',NEW.id,'title','New season',
          'copy',format('The %s season is underway.',NEW.season_year)));
    END LOOP;
  END IF;
  seeds := COALESCE(NEW.playoff_bracket_seed_ids,NEW.playoff_seed_member_ids);
  IF seeds IS NOT NULL AND (TG_OP = 'INSERT' OR COALESCE(OLD.playoff_bracket_seed_ids,OLD.playoff_seed_member_ids) IS DISTINCT FROM seeds) THEN
    FOR m IN SELECT unnest(seeds) AS id LOOP
      PERFORM private.notif_enqueue('playoff_seeding',NEW.id::text,NEW.league_id,m.id,
        jsonb_build_object('leagueSeasonId',NEW.id,'title','Playoff seeding',
          'copy',format('You are the #%s seed in the playoffs.',array_position(seeds,m.id))));
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_league_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  m record;
  v_occurrence text := NEW.id::text || ':' || gen_random_uuid()::text;
  v_ignored text[] := ARRAY['id','created_at','updated_at','status','deleted_at','deleted_by','invite_code','slug','taxi_rule'];
BEGIN
  IF (to_jsonb(OLD) - v_ignored) IS NOT DISTINCT FROM (to_jsonb(NEW) - v_ignored) THEN RETURN NEW; END IF;
  FOR m IN SELECT id FROM public.league_members WHERE league_id = NEW.id LOOP
    PERFORM private.notif_enqueue('league_settings_changed',v_occurrence,NEW.id,m.id,
      jsonb_build_object('leagueId',NEW.id,'title','League settings changed',
        'copy',format('%s settings were updated.',private.notif_name(NEW.name,'Your league'))));
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_weekly_limit_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_limit int;
BEGIN
  SELECT weekly_add_limit INTO v_limit FROM public.leagues WHERE id = NEW.league_id;
  IF v_limit IS NOT NULL AND v_limit > 0 AND NEW.add_count >= v_limit
    AND (TG_OP = 'INSERT' OR OLD.add_count < v_limit) THEN
    PERFORM private.notif_enqueue('waiver_limit_reached',NEW.league_season_id::text || ':' || NEW.week_number::text,
      NEW.league_id,NEW.member_id,jsonb_build_object('leagueSeasonId',NEW.league_season_id,'week',NEW.week_number,
        'title','Weekly limit reached','copy',format('You have used all %s waiver adds for week %s.',v_limit,NEW.week_number)));
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_watch_drop_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE watcher record;
BEGIN
  FOR watcher IN SELECT w.member_id FROM public.player_watches w JOIN public.league_members m ON m.id=w.member_id AND m.league_id=w.league_id
    WHERE w.league_id=NEW.league_id AND w.player_id=NEW.player_id AND w.member_id IS DISTINCT FROM NEW.dropped_by_member_id
  LOOP
    PERFORM private.notif_enqueue('watched_player_dropped',NEW.id::text,NEW.league_id,watcher.member_id,
      jsonb_build_object('playerId',NEW.player_id,'waiverLogId',NEW.id,'title','Watched player dropped',
        'copy','A watched player was dropped to waivers.'));
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_scan_lineups(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM private.notif_lineup_candidates(p_now) LOOP
    PERFORM private.notif_enqueue(r.event_type,r.league_id || ':' || r.game_date || COALESCE(':' || r.player_id,''),r.league_id,r.member_id,
      jsonb_build_object('memberId',r.member_id,'gameDate',r.game_date,'playerId',r.player_id,
        'title',CASE r.event_type WHEN 'lineup_inactive' THEN 'Inactive starter' ELSE 'Empty starter slot' END,
        'copy',CASE r.event_type
          WHEN 'lineup_inactive' THEN 'A starter in your lineup is inactive today.'
          WHEN 'lineup_empty' THEN 'You have an empty starter slot today.' END));
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION private.scan_notification_member(p_member_id uuid,p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE member record; candidate record; first_day date; today date:=(p_now AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT m.id,m.league_id,league.status,league.trade_deadline,season.id AS season_id,season.season_year
    INTO member FROM public.league_members m JOIN public.leagues league ON league.id=m.league_id AND league.deleted_at IS NULL
    LEFT JOIN public.league_seasons season ON season.league_id=league.id AND season.is_current WHERE m.id=p_member_id;
  IF NOT FOUND THEN RETURN; END IF;
  FOR candidate IN SELECT pick.id,draft.id AS draft_id FROM public.snake_draft_picks pick
    JOIN public.drafts draft ON draft.id=pick.draft_id
    WHERE pick.member_id=p_member_id AND draft.status='in_progress' AND NOT draft.is_mock
      AND pick.picked_at IS NULL AND pick.skipped_at IS NULL
      AND pick.timer_expires_at>p_now AND pick.timer_expires_at<=p_now+interval '1 minute'
  LOOP
    PERFORM private.notif_enqueue('draft_timer_expiring',candidate.id::text,member.league_id,p_member_id,
      jsonb_build_object('draftId',candidate.draft_id,'pickId',candidate.id,'title','Draft timer expiring','copy','Your pick is about to expire.'));
  END LOOP;
  IF member.season_id IS NULL THEN RETURN; END IF;
  IF member.status IN('active','playoffs') AND EXISTS(SELECT 1 FROM public.nba_games game WHERE game.game_date=today
      AND private.lineup_game_available(game.status,game.game_status_text) AND game.game_time<=p_now+interval '2 hours')
    AND EXISTS(SELECT 1 FROM public.nba_games game WHERE game.game_date=today
      AND private.lineup_game_available(game.status,game.game_status_text) AND game.status='Scheduled' AND game.game_time>p_now
      AND (game.started_at IS NULL OR game.started_at>p_now)) THEN
    FOR candidate IN SELECT * FROM private.notif_lineup_candidates_scoped(p_now,member.league_id,p_member_id) LOOP
      PERFORM private.notif_enqueue(candidate.event_type,candidate.league_id||':'||candidate.game_date||COALESCE(':'||candidate.player_id,''),
        candidate.league_id,candidate.member_id,jsonb_build_object('memberId',candidate.member_id,'gameDate',candidate.game_date,'playerId',candidate.player_id,
          'title',CASE candidate.event_type WHEN 'lineup_inactive' THEN 'Inactive starter' ELSE 'Empty starter slot' END,
          'copy',CASE candidate.event_type
            WHEN 'lineup_inactive' THEN 'A starter in your lineup is inactive today.'
            WHEN 'lineup_empty' THEN 'You have an empty starter slot today.' END));
    END LOOP;
  END IF;
  IF member.status='active' THEN
    SELECT cached.first_day INTO first_day FROM private.notification_season_scan_cache cached
      WHERE cached.season_id=member.season_id AND cached.cycle=(SELECT cycle FROM private.notification_scan_state WHERE id);
    IF NOT FOUND THEN
      SELECT CASE WHEN today BETWEEN week.week_start AND week.week_end THEN private.notif_first_scoring_day(member.season_id) END
        INTO first_day FROM public.season_weeks week JOIN public.league_seasons season ON season.id=member.season_id
        WHERE week.season_year=member.season_year AND NOT week.week_number=ANY(season.skipped_weeks)
        ORDER BY week.week_number LIMIT 1;
      INSERT INTO private.notification_season_scan_cache(season_id,cycle,first_day)
        SELECT member.season_id,cycle,first_day FROM private.notification_scan_state WHERE id
      ON CONFLICT(season_id) DO UPDATE SET cycle=EXCLUDED.cycle,first_day=EXCLUDED.first_day;
    END IF;
    IF today=first_day THEN
      PERFORM private.notif_enqueue('season_started',member.season_id::text,member.league_id,p_member_id,
        jsonb_build_object('leagueSeasonId',member.season_id,'title','Season started',
          'copy',format('The %s season starts today.',member.season_year)));
    END IF;
    IF private.trade_deadline_for_season(member.trade_deadline,member.season_year)>today
      AND private.trade_deadline_for_season(member.trade_deadline,member.season_year)<=today+3 THEN
      PERFORM private.notif_enqueue('trade_deadline_approaching',member.season_id::text,member.league_id,p_member_id,
        jsonb_build_object('leagueSeasonId',member.season_id,'title','Trade deadline soon',
          'copy','The trade deadline is within three days.'));
    END IF;
  END IF;
  FOR candidate IN SELECT matchup.*,ending.week_end FROM public.matchups matchup
    JOIN public.season_weeks first_week ON first_week.season_year=member.season_year AND first_week.week_number=matchup.week_number
    JOIN public.season_weeks ending ON ending.season_year=member.season_year AND ending.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
    JOIN public.league_seasons season ON season.id=member.season_id
    WHERE matchup.league_season_id=member.season_id AND p_member_id IN(matchup.home_member_id,matchup.away_member_id)
      AND NOT matchup.is_finalized AND NOT matchup.is_voided AND today BETWEEN first_week.week_start AND ending.week_end
      AND NOT matchup.week_number=ANY(season.skipped_weeks)
  LOOP
    PERFORM private.notif_enqueue('matchup_started',candidate.id::text,member.league_id,p_member_id,
      jsonb_build_object('matchupId',candidate.id,'title','Matchup started',
        'copy','Your matchup started this week.'));
    IF today=candidate.week_end AND candidate.home_points IS NOT NULL AND candidate.away_points IS NOT NULL
      AND abs(candidate.home_points-candidate.away_points)<=greatest(10,(candidate.home_points+candidate.away_points)*0.025) THEN
      PERFORM private.notif_enqueue('matchup_close',candidate.id::text,member.league_id,p_member_id,
        jsonb_build_object('matchupId',candidate.id,'title','Close matchup',
          'copy',CASE
            WHEN candidate.home_points = candidate.away_points
              THEN format('You are tied %s–%s in week %s.',CASE WHEN candidate.home_member_id=p_member_id THEN candidate.home_points ELSE candidate.away_points END,CASE WHEN candidate.home_member_id=p_member_id THEN candidate.away_points ELSE candidate.home_points END,candidate.week_number)
            WHEN (candidate.home_member_id=p_member_id AND candidate.home_points>candidate.away_points)
              OR (candidate.away_member_id=p_member_id AND candidate.away_points>candidate.home_points)
              THEN format('You lead %s–%s in week %s.',CASE WHEN candidate.home_member_id=p_member_id THEN candidate.home_points ELSE candidate.away_points END,CASE WHEN candidate.home_member_id=p_member_id THEN candidate.away_points ELSE candidate.home_points END,candidate.week_number)
            ELSE format('You trail %s–%s in week %s.',CASE WHEN candidate.home_member_id=p_member_id THEN candidate.home_points ELSE candidate.away_points END,CASE WHEN candidate.home_member_id=p_member_id THEN candidate.away_points ELSE candidate.home_points END,candidate.week_number)
          END));
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION private.playoff_clinched_standings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  season record;
  clincher record;
  team_count int;
  entrants int;
BEGIN
  FOR season IN
    SELECT DISTINCT s.id, s.league_id, s.season_year, s.skipped_weeks,
      l.playoff_start_week, l.playoff_entrants
    FROM clinch_standings changed
    JOIN public.league_seasons s ON s.id = changed.league_season_id AND s.league_id = changed.league_id
    JOIN public.leagues l ON l.id = s.league_id
    WHERE s.is_current AND l.status = 'active'
      AND changed.week_number < l.playoff_start_week
      AND NOT (changed.week_number = ANY(s.skipped_weeks))
  LOOP
    SELECT count(*) INTO team_count FROM public.league_members WHERE league_id = season.league_id;
    entrants := COALESCE(season.playoff_entrants, CASE WHEN team_count >= 10 THEN 6 ELSE 4 END);
    IF entrants < 2 OR entrants > team_count THEN CONTINUE; END IF;
    IF EXISTS (
      SELECT 1 FROM generate_series(1, season.playoff_start_week - 1) expected(week_number)
      LEFT JOIN public.season_weeks w ON w.season_year = season.season_year AND w.week_number = expected.week_number
      WHERE NOT (expected.week_number = ANY(season.skipped_weeks)) AND w.id IS NULL
    ) THEN CONTINUE; END IF;
    IF EXISTS (
      SELECT w.week_number
      FROM public.season_weeks w
      LEFT JOIN public.matchups m ON m.league_season_id = season.id AND m.week_number = w.week_number
        AND m.matchup_type = 'regular_season'
      WHERE w.season_year = season.season_year AND w.week_number < season.playoff_start_week
        AND NOT (w.week_number = ANY(season.skipped_weeks))
      GROUP BY w.week_number HAVING count(m.id) <> team_count / 2
    ) THEN CONTINUE; END IF;
    FOR clincher IN
      WITH bounds AS MATERIALIZED (
        SELECT ranking.*,
          count(matchup.id) FILTER (WHERE NOT matchup.is_finalized) AS remaining
        FROM private.playoff_seed_rankings(season.league_id, season.id, season.playoff_start_week) ranking
        LEFT JOIN public.matchups matchup ON matchup.league_season_id = season.id
          AND matchup.matchup_type = 'regular_season'
          AND matchup.week_number < season.playoff_start_week
          AND NOT (matchup.week_number = ANY(season.skipped_weeks))
          AND NOT matchup.is_voided
          AND ranking.member_id IN (matchup.home_member_id, matchup.away_member_id)
        GROUP BY ranking.member_id, ranking.wins, ranking.ties, ranking.games_played, ranking.points_for, ranking.max_possible_points,
          ranking.points_against, ranking.tie_token, ranking.seed_rank, ranking.group_start
      )
      SELECT candidate.member_id FROM bounds candidate
      WHERE CASE WHEN NOT EXISTS (SELECT 1 FROM bounds WHERE remaining > 0)
        THEN candidate.seed_rank <= entrants
        ELSE (SELECT count(*) FROM bounds opponent WHERE opponent.member_id <> candidate.member_id
          AND (opponent.wins + 0.5 * opponent.ties + opponent.remaining) / greatest(opponent.games_played + opponent.remaining, 1)
            >= (candidate.wins + 0.5 * candidate.ties) / greatest(candidate.games_played + candidate.remaining, 1)) < entrants
        END
    LOOP
      PERFORM private.notif_enqueue('playoff_clinched', season.id::text, season.league_id, clincher.member_id,
        jsonb_build_object('leagueSeasonId', season.id, 'seasonYear', season.season_year,
          'playoffEntrants', entrants, 'phase', 'qualification', 'body', 'Your team has clinched a playoff spot.', 'title', 'Playoff spot clinched'));
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;


REVOKE ALL ON FUNCTION private.notif_name(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.notif_reason(text) FROM PUBLIC;
