SET lock_timeout = '5s';
SET statement_timeout = '2min';

CREATE TABLE private.trade_settlement_retries (
  trade_id uuid PRIMARY KEY REFERENCES public.trades(id) ON DELETE CASCADE,
  last_attempt_at timestamptz NOT NULL
);
REVOKE ALL ON private.trade_settlement_retries FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.retention_rules(relation_name, retention_rule) VALUES
  ('private.trade_settlement_retries', 'One turn per trade; removed on queue completion or trade deletion');
INSERT INTO private.retention_status(relation_name) VALUES ('private.trade_settlement_retries');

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
  v_asset record;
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

  FOR v_asset IN
    SELECT key.league_id, key.id FROM private.trade_lock_keys(v_trade_ids) AS key
     ORDER BY key.league_id, key.kind, key.id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext(v_asset.league_id::text), hashtext(v_asset.id::text));
  END LOOP;

  FOR v_trade IN
    SELECT
      trade.id,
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
    BEGIN
      PERFORM public.complete_accepted_trade_atomic(v_trade.id);

      RETURN QUERY
      SELECT
        v_trade.id,
        v_trade.proposer_member_id,
        v_trade.recipient_member_id,
        v_trade.participant_member_ids,
        CASE WHEN EXISTS(SELECT 1 FROM trades WHERE id=v_trade.id AND jsonb_array_length(legality_issues)>0) THEN 'deferred' ELSE 'completed' END::text,
        NULL::text,
        NULL::text;
    EXCEPTION
      WHEN SQLSTATE 'PA004' OR SQLSTATE 'PA010' OR SQLSTATE 'PT409' THEN
        v_error_code := SQLSTATE;
        v_error_message := SQLERRM;

        PERFORM public.hold_trade_for_legality_atomic(v_trade.id, v_error_message);

        RETURN QUERY
        SELECT
          v_trade.id,
          v_trade.proposer_member_id,
          v_trade.recipient_member_id,
          v_trade.participant_member_ids,
          'deferred'::text,
          v_error_code,
          v_error_message;
      WHEN SQLSTATE 'PA011' THEN
        v_error_code := SQLSTATE;
        v_error_message := SQLERRM;

        RETURN QUERY
        SELECT
          v_trade.id,
          v_trade.proposer_member_id,
          v_trade.recipient_member_id,
          v_trade.participant_member_ids,
          'deferred'::text,
          v_error_code,
          v_error_message;
      WHEN serialization_failure OR deadlock_detected OR lock_not_available THEN
        v_error_code := SQLSTATE;
        v_error_message := SQLERRM;

        RETURN QUERY
        SELECT
          v_trade.id,
          v_trade.proposer_member_id,
          v_trade.recipient_member_id,
          v_trade.participant_member_ids,
          'failed_retryable'::text,
          v_error_code,
          v_error_message;
    END;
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

RESET statement_timeout;
RESET lock_timeout;
