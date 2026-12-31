-- Canonical SQL source for public.hold_trade_for_legality_atomic.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
