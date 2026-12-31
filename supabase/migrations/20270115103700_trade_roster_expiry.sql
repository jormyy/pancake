BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

ALTER TABLE private.trade_settlement_retries ADD COLUMN IF NOT EXISTS roster_held_since timestamptz;

CREATE OR REPLACE FUNCTION public.hold_trade_for_legality_atomic(p_trade_id uuid,p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_trade trades%ROWTYPE;
  v_teams jsonb;
  v_reasons jsonb;
  v_message text;
  v_prior_issues jsonb;
  v_next_issues jsonb;
  v_has_new_issue boolean;
BEGIN
  SELECT * INTO STRICT v_trade FROM trades WHERE id=p_trade_id AND status='accepted' FOR UPDATE;
  SELECT public.get_trade_roster_preview(p_trade_id,user_id) INTO v_teams FROM league_members WHERE id=v_trade.proposer_member_id;
  SELECT COALESCE(jsonb_agg(reason),'[]'),string_agg(reason->>'message',' ') INTO v_reasons,v_message
    FROM jsonb_array_elements(v_teams) team CROSS JOIN LATERAL jsonb_array_elements(team->'reasons') reason;
  IF jsonb_array_length(v_reasons)=0 THEN
    v_message:=COALESCE(p_reason,'Review this trade before execution.');
    v_reasons:=jsonb_build_array(jsonb_build_object('rule','execution','message',v_message,'suggestedMoves','[]'::jsonb));
  END IF;
  -- An unreadable offer, a budget shortfall or a new diagnostic is not evidence of a roster problem.
  -- Record the first observation even if a pre-upgrade hold needs no new notice.
  IF v_trade.veto_window_expires_at <= now() AND EXISTS (
    SELECT FROM jsonb_array_elements(v_reasons) issue WHERE issue->>'rule' IN (
      'ir_eligibility', 'taxi_eligibility', 'ir_trade_eligibility', 'taxi_trade_eligibility', 'ownership',
      'destination_slot', 'taxi_incoming_only', 'planned_move', 'roster_size', 'active_slots',
      'ir_limit', 'taxi_limit', 'reserved_capacity')
  ) THEN
    INSERT INTO private.trade_settlement_retries AS retry(trade_id, last_attempt_at, roster_held_since)
      VALUES (p_trade_id, now(), now())
      ON CONFLICT (trade_id) DO UPDATE SET roster_held_since = EXCLUDED.roster_held_since
        WHERE retry.roster_held_since IS NULL;
  ELSE
    UPDATE private.trade_settlement_retries SET roster_held_since = NULL
      WHERE trade_id = p_trade_id AND roster_held_since IS NOT NULL;
  END IF;
  -- Deduplicate attention notices on structural issues alone so volatile suggestedMoves, copy edits, or retention pruning do not re-alert on 1-minute retries.
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('memberId', issue.member_id, 'rule', issue.rule, 'playerId', issue.player_id)
      ORDER BY issue.member_id, issue.rule, issue.player_id
    ),
    '[]'::jsonb
  ) INTO v_prior_issues
    FROM (
      SELECT DISTINCT
        COALESCE(reason->>'memberId', '') AS member_id,
        COALESCE(reason->>'rule', '') AS rule,
        COALESCE(reason->>'playerId', '') AS player_id
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(v_trade.legality_issues) = 'array' THEN v_trade.legality_issues ELSE '[]'::jsonb END
      ) AS reason
    ) AS issue;
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('memberId', issue.member_id, 'rule', issue.rule, 'playerId', issue.player_id)
      ORDER BY issue.member_id, issue.rule, issue.player_id
    ),
    '[]'::jsonb
  ) INTO v_next_issues
    FROM (
      SELECT DISTINCT
        COALESCE(reason->>'memberId', '') AS member_id,
        COALESCE(reason->>'rule', '') AS rule,
        COALESCE(reason->>'playerId', '') AS player_id
      FROM jsonb_array_elements(v_reasons) AS reason
    ) AS issue;
  IF v_trade.legality_issues IS DISTINCT FROM v_reasons
    OR v_trade.completion_failure_reason IS DISTINCT FROM v_message THEN
    UPDATE trades SET legality_issues=v_reasons,completion_failure_reason=v_message WHERE id=p_trade_id;
  END IF;
  v_has_new_issue := jsonb_array_length(v_prior_issues) = 0
    OR EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_next_issues) AS next_issue
       WHERE NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(v_prior_issues) AS prior_issue
          WHERE prior_issue = next_issue
       )
    );
  IF v_has_new_issue THEN
    INSERT INTO notification_outbox(dedupe_key,member_id,event_type,title,body,data,category)
    SELECT format('trade_attention:%s:%s:%s',p_trade_id,participant.member_id,md5(v_next_issues::text)),
      participant.member_id,'trade_needs_attention','Trade needs attention',
      rtrim(COALESCE(v_message,'This trade needs a change.'),'.')||'.',
      jsonb_build_object('tradeId',p_trade_id,'leagueId',v_trade.league_id,'reasons',v_reasons),'trade'
      FROM trade_participants AS participant
     WHERE participant.trade_id=p_trade_id
       AND EXISTS (
         SELECT 1
           FROM league_members AS member
          WHERE member.id=participant.member_id
            AND member.league_id=v_trade.league_id
       )
    ON CONFLICT(dedupe_key) DO NOTHING;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_trade_roster_plan_atomic(
  p_trade_id uuid, p_member_id uuid, p_user_id uuid,
  p_taxi_player_ids uuid[], p_ir_player_ids uuid[], p_drop_player_ids uuid[], p_roster_moves jsonb DEFAULT '[]'::jsonb
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  __request_context jsonb;
  v_trade trades%ROWTYPE;
  v_all uuid[];
BEGIN
  PERFORM set_config('pancake.trade_write','true',true);
  PERFORM set_config('lock_timeout','100ms',true);
  IF jsonb_typeof(p_roster_moves) IS DISTINCT FROM 'array' OR jsonb_array_length(p_roster_moves)>100 THEN
    RAISE EXCEPTION 'Roster moves must be an array of at most 100 players.' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_roster_moves) move WHERE jsonb_typeof(move) IS DISTINCT FROM 'object'
    OR move->>'destination' IS NULL OR move->>'destination' NOT IN ('active','ir','taxi')
    OR move->>'playerId' IS NULL OR move->>'playerId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'Each roster move requires a player and a Regular, IR, or taxi destination.' USING ERRCODE='22023';
  END IF;
  v_all := p_taxi_player_ids || p_ir_player_ids || p_drop_player_ids || ARRAY(SELECT (move->>'playerId')::uuid FROM jsonb_array_elements(p_roster_moves) move);
  IF p_taxi_player_ids IS NULL OR p_ir_player_ids IS NULL OR p_drop_player_ids IS NULL
    OR cardinality(v_all) > 100 OR EXISTS (SELECT 1 FROM unnest(v_all) id GROUP BY id HAVING id IS NULL OR count(*) > 1) THEN
    RAISE EXCEPTION 'Placements and drops must be unique players.' USING ERRCODE = '22023';
  END IF;
  v_trade := private.begin_trade_action(p_trade_id, p_member_id, p_user_id, 'plan', '{}', v_all);
  __request_context := private.request_begin('public.set_trade_roster_plan_atomic', jsonb_build_array(p_trade_id, p_member_id, p_user_id, p_taxi_player_ids, p_ir_player_ids, p_drop_player_ids, p_roster_moves), NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN; END IF;
  <<request_write>>
DECLARE v_preview jsonb;
BEGIN
  IF v_trade.status NOT IN ('pending','accepted') OR v_trade.status='accepted' AND jsonb_array_length(v_trade.legality_issues)=0
    OR v_trade.status='pending' AND v_trade.expires_at <= now() THEN
    RAISE EXCEPTION 'Choose placements and drops while the trade is pending.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_roster_moves) move WHERE move->>'destination'='taxi') THEN
    RAISE EXCEPTION 'Only incoming players can be placed on Taxi.' USING ERRCODE='PT422',DETAIL='TRADE_TAXI_INCOMING_ONLY';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_taxi_player_ids) choice(player_id)
    WHERE NOT private.taxi_player_eligible(v_trade.league_id,choice.player_id)) THEN
    RAISE EXCEPTION 'Taxi requires a rookie or fewer than 65 known career games.' USING ERRCODE='PT422',DETAIL='TRADE_TAXI_INELIGIBLE';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_taxi_player_ids || p_ir_player_ids) choice(player_id) WHERE NOT EXISTS
    (SELECT 1 FROM trade_items WHERE trade_id = p_trade_id AND to_member_id = p_member_id AND player_id = choice.player_id)) THEN
    RAISE EXCEPTION 'Placements must belong to incoming players.';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_drop_player_ids) choice(player_id) WHERE NOT EXISTS
    (SELECT 1 FROM roster_players WHERE league_season_id = v_trade.league_season_id AND member_id = p_member_id AND player_id = choice.player_id)
    OR EXISTS (SELECT 1 FROM trade_items WHERE trade_id = p_trade_id AND player_id = choice.player_id)) THEN
    RAISE EXCEPTION 'Drop choices must be your rostered players outside this offer.';
  END IF;
  IF EXISTS (SELECT 1 FROM roster_players WHERE league_season_id=v_trade.league_season_id AND player_id=ANY(p_ir_player_ids) AND is_on_taxi) THEN
    RAISE EXCEPTION 'Traded taxi players must remain on taxi with their original tenure.' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_roster_moves) move
    WHERE NOT EXISTS (SELECT 1 FROM roster_players roster WHERE roster.league_season_id=v_trade.league_season_id
      AND roster.member_id=p_member_id AND roster.player_id=(move->>'playerId')::uuid)
      OR EXISTS (SELECT 1 FROM trade_items WHERE trade_id=p_trade_id AND player_id=(move->>'playerId')::uuid)) THEN
    RAISE EXCEPTION 'Moves must be retained players from your own roster.' USING ERRCODE='22023';
  END IF;
  UPDATE trade_items item SET to_taxi = item.player_id = ANY(p_taxi_player_ids) OR EXISTS
    (SELECT 1 FROM roster_players WHERE league_season_id = v_trade.league_season_id AND player_id = item.player_id AND is_on_taxi),
    to_ir = item.player_id = ANY(p_ir_player_ids)
  WHERE item.trade_id = p_trade_id AND item.to_member_id = p_member_id AND item.player_id IS NOT NULL;
  UPDATE trade_participants SET drop_player_ids = p_drop_player_ids, roster_moves=p_roster_moves WHERE trade_id = p_trade_id AND member_id = p_member_id;
  IF v_trade.status='accepted' AND jsonb_array_length(v_trade.legality_issues)>0 THEN
    v_preview:=public.get_trade_roster_preview(p_trade_id,p_user_id);
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_preview) team WHERE NOT (team->>'legal')::boolean) THEN
      PERFORM public.hold_trade_for_legality_atomic(p_trade_id,NULL);
    ELSE
      UPDATE trades SET legality_issues='[]',completion_failure_reason=NULL WHERE id=p_trade_id;
      -- A different problem can arise before the worker next sees this repair.
      UPDATE private.trade_settlement_retries SET roster_held_since = NULL
        WHERE trade_id = p_trade_id AND roster_held_since IS NOT NULL;
    END IF;
  ELSIF EXISTS (SELECT 1 FROM trade_participants WHERE trade_id=p_trade_id AND member_id=p_member_id AND accepted_at IS NOT NULL) THEN
    PERFORM private.validate_trade_rosters(p_trade_id, p_member_id);
  END IF;
END request_write;
  PERFORM private.request_finish(__request_context, 'null'::jsonb);
  RETURN;
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'The league is busy. Try this trade again.' USING ERRCODE='PA010';
END;
$$;

CREATE OR REPLACE FUNCTION public.process_due_accepted_trades_atomic(
  p_limit int DEFAULT 50
)
RETURNS TABLE (
  trade_id uuid,
  proposer_member_id uuid,
  recipient_member_id uuid,
  participant_member_ids uuid[],
  status text,
  error_code text,
  error_message text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 0), 200);
  -- One turn per batch, including calls in the same transaction where now() is fixed.
  v_turn timestamptz := clock_timestamp();
  v_trade record;
  v_trade_ids uuid[];
  v_lockable_ids uuid[];
  v_asset record;
  v_status text;
  v_checked_hold boolean;
  v_reason text;
  v_issues jsonb;
  v_error_code text;
  v_error_message text;
BEGIN
  SELECT COALESCE(array_agg(due.id), ARRAY[]::uuid[]) INTO v_trade_ids
  FROM (
    SELECT trade.id
    FROM public.trades AS trade
    JOIN public.league_seasons AS season
      ON season.id = trade.league_season_id
    JOIN public.leagues AS league
      ON league.id = trade.league_id
    LEFT JOIN private.trade_settlement_retries AS retry
      ON retry.trade_id = trade.id
    WHERE trade.status = 'accepted'::public.trade_status
      AND trade.veto_window_expires_at <= now()
      AND season.is_current = true
      AND league.status IN ('active'::public.league_status, 'playoffs'::public.league_status, 'offseason'::public.league_status, 'drafting'::public.league_status)
    -- A retry yields to trades already waiting, but keeps its place ahead of later arrivals.
    ORDER BY COALESCE(retry.last_attempt_at, trade.veto_window_expires_at),
             trade.veto_window_expires_at, trade.proposed_at, trade.id
    LIMIT v_limit
    FOR UPDATE OF trade SKIP LOCKED
  ) AS due;

  -- The shared lock scan casts saved player IDs before the per-trade savepoint.
  -- Never execute an offer we excluded from the ordered lock set.
  SELECT ARRAY(
    SELECT unnest(v_trade_ids)
    EXCEPT
    SELECT participant.trade_id
      FROM public.trade_participants AS participant
      CROSS JOIN LATERAL jsonb_array_elements(participant.roster_moves) AS move
     WHERE participant.trade_id = ANY(v_trade_ids)
       AND NOT pg_input_is_valid(move->>'playerId', 'uuid')
  ) INTO v_lockable_ids;

  FOR v_asset IN
    SELECT key.league_id, key.id FROM private.trade_lock_keys(v_lockable_ids) AS key
     ORDER BY key.league_id, key.kind, key.id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext(v_asset.league_id::text), hashtext(v_asset.id::text));
  END LOOP;

  FOR v_trade IN
    SELECT
      trade.id,
      trade.league_id,
      trade.proposer_member_id,
      trade.recipient_member_id,
      ARRAY(
        SELECT participant.member_id
          FROM public.trade_participants AS participant
         WHERE participant.trade_id = trade.id
         ORDER BY participant.sort_order, participant.member_id
      ) AS participant_member_ids
    FROM public.trades AS trade
    WHERE trade.id = ANY(v_trade_ids)
    ORDER BY trade.veto_window_expires_at, trade.proposed_at, trade.id
  LOOP
    v_error_code := NULL;
    v_error_message := NULL;
    v_checked_hold := false;
    BEGIN
      BEGIN
        IF NOT v_trade.id = ANY(v_lockable_ids) THEN
          RAISE invalid_text_representation USING MESSAGE = 'Invalid player in the saved roster plan.';
        END IF;
        PERFORM public.complete_accepted_trade_atomic(v_trade.id);
        SELECT CASE WHEN jsonb_array_length(trade.legality_issues) > 0 THEN 'deferred' ELSE 'completed' END
          INTO STRICT v_status FROM public.trades AS trade WHERE trade.id = v_trade.id;
        v_checked_hold := v_status = 'deferred';
      EXCEPTION
        -- A game lock clears on its own. It needs no roster change or alert.
        WHEN SQLSTATE 'PA011' THEN
          v_status := 'deferred';
          v_error_code := SQLSTATE;
          v_error_message := SQLERRM;
        -- Match application families, row data and constraints only. Schema,
        -- permission, resource and internal failures must abort the whole run.
        WHEN SQLSTATE 'PA000' OR SQLSTATE 'PT000' OR SQLSTATE 'PF000' OR SQLSTATE 'PW000'
          OR raise_exception OR no_data_found OR too_many_rows OR cardinality_violation
          OR data_exception OR integrity_constraint_violation THEN
          v_status := 'deferred';
          v_error_code := SQLSTATE;
          v_reason := CASE WHEN left(SQLSTATE, 2) = '22'
            THEN 'The saved trade details could not be read. Review the roster plan.'
            ELSE 'This trade could not be completed. Review the players, picks and budget in the offer.' END;
          -- Keep existing worker diagnostics separate from text shown to managers.
          v_error_message := CASE WHEN SQLSTATE IN ('PA004','PA010','PT409') THEN SQLERRM ELSE v_reason END;
          BEGIN
            PERFORM public.hold_trade_for_legality_atomic(v_trade.id, v_reason);
            v_checked_hold := true;
          EXCEPTION
            WHEN SQLSTATE 'PA000' OR SQLSTATE 'PT000' OR SQLSTATE 'PF000' OR SQLSTATE 'PW000'
              OR raise_exception OR no_data_found OR too_many_rows OR cardinality_violation
              OR data_exception OR integrity_constraint_violation THEN
              -- Preview can need the same broken data. Persist the hold without
              -- reading the plan again, even after old notices have been pruned.
              v_reason := 'The roster plan could not be checked. Review the trade details.';
              v_issues := jsonb_build_array(jsonb_build_object(
                'rule', 'execution', 'message', v_reason, 'suggestedMoves', '[]'::jsonb));
              UPDATE public.trades AS trade
                 SET completion_failure_reason = v_reason, legality_issues = v_issues
               WHERE trade.id = v_trade.id AND trade.status = 'accepted'
                 AND (trade.legality_issues IS DISTINCT FROM v_issues
                      OR trade.completion_failure_reason IS DISTINCT FROM v_reason);
              IF FOUND THEN
                INSERT INTO public.notification_outbox(dedupe_key, member_id, event_type, title, body, data, category)
                SELECT format('trade_attention:%s:%s:execution', v_trade.id, member.id), member.id,
                  'trade_needs_attention', 'Trade needs attention', v_reason,
                  jsonb_build_object('tradeId', v_trade.id, 'leagueId', v_trade.league_id, 'reasons', v_issues), 'trade'
                  FROM public.league_members AS member
                 WHERE member.league_id = v_trade.league_id AND member.id = ANY(v_trade.participant_member_ids)
                ON CONFLICT (dedupe_key) DO NOTHING;
              END IF;
          END;
      END;

      -- Try completion first: an old timer cannot overrule a recovered roster.
      IF v_status = 'deferred' AND NOT v_checked_hold THEN
        -- A game lock or an unreadable preview cannot carry an earlier roster hold forward.
        UPDATE private.trade_settlement_retries AS retry SET roster_held_since = NULL
          WHERE retry.trade_id = v_trade.id AND retry.roster_held_since IS NOT NULL;
      ELSIF v_checked_hold AND EXISTS (
        SELECT FROM private.trade_settlement_retries AS retry WHERE retry.trade_id = v_trade.id
          AND retry.roster_held_since <= now() - interval '48 hours'
      ) THEN
        BEGIN
          v_reason := 'The roster still did not qualify 48 hours after the trade was put on hold.';
          PERFORM public.expire_trade_completion_failure_atomic(v_trade.id, v_reason);
          v_status := 'expired_terminal_failure';
          v_error_code := 'PT001';
          v_error_message := v_reason;
        EXCEPTION
          -- An invalid activity or notice must not roll back transfers in other leagues.
          WHEN SQLSTATE 'PA000' OR SQLSTATE 'PT000' OR SQLSTATE 'PF000' OR SQLSTATE 'PW000'
            OR raise_exception OR no_data_found OR too_many_rows OR cardinality_violation
            OR data_exception OR integrity_constraint_violation THEN
            v_error_code := SQLSTATE;
            v_error_message := 'The trade could not be expired. Review the trade details.';
        END;
      END IF;
    EXCEPTION
      -- A lock failure during the hold is just as retryable as one during transfer.
      WHEN serialization_failure OR deadlock_detected OR lock_not_available THEN
        v_status := 'failed_retryable';
        v_error_code := SQLSTATE;
        v_error_message := SQLERRM;
    END;

    RETURN QUERY SELECT
      v_trade.id,
      v_trade.proposer_member_id,
      v_trade.recipient_member_id,
      v_trade.participant_member_ids,
      v_status, v_error_code, v_error_message;
  END LOOP;

  -- An unchanged hold must rotate too, without rewriting the trade or republishing it.
  MERGE INTO private.trade_settlement_retries AS retry
  USING (
    SELECT trade.id, trade.status FROM public.trades AS trade WHERE trade.id = ANY(v_trade_ids)
  ) AS attempted ON retry.trade_id = attempted.id
  WHEN MATCHED AND attempted.status = 'accepted' THEN UPDATE SET last_attempt_at = v_turn
  WHEN MATCHED THEN DELETE
  WHEN NOT MATCHED AND attempted.status = 'accepted' THEN
    INSERT (trade_id, last_attempt_at) VALUES (attempted.id, v_turn);
END;
$$;

COMMIT;
