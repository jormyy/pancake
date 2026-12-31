-- Canonical SQL source for public.process_due_accepted_trades_atomic.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
