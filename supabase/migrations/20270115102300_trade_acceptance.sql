BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

-- Replace the shorter signatures so PostgREST can still resolve calls without a version.
DROP FUNCTION public.accept_trade_with_plan_atomic(uuid, uuid, uuid, uuid[], uuid[], uuid[], jsonb);
DROP FUNCTION public.accept_trade_atomic(uuid, uuid);

CREATE OR REPLACE FUNCTION public.accept_trade_atomic(
  p_trade_id uuid,
  p_accepting_member_id uuid,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  __request_context jsonb;
  __request_result jsonb;
  v_trade trades%ROWTYPE;
  v_arguments jsonb := jsonb_build_array(p_trade_id, p_accepting_member_id);
BEGIN
  v_trade := private.begin_trade_action(p_trade_id, p_accepting_member_id, NULL, 'accept');
  -- Keep the original input hash for receipts issued before clients sent a version.
  IF p_expected_version IS NOT NULL THEN
    v_arguments := v_arguments || jsonb_build_array(p_expected_version);
  END IF;
  __request_context := private.request_begin('public.accept_trade_atomic', v_arguments, NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN __request_context->'result'; END IF;
  IF p_expected_version IS NOT NULL AND v_trade.version <> p_expected_version THEN
    RAISE EXCEPTION 'This offer changed. Reopen it to see the current version.' USING ERRCODE = 'PT409';
  END IF;
  <<request_write>>
BEGIN
  __request_result := private.accept_trade_participant_atomic(
    p_trade_id,
    p_accepting_member_id
  ); EXIT request_write;
END request_write;
  PERFORM private.request_finish(__request_context, to_jsonb(__request_result));
  RETURN __request_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_trade_with_plan_atomic(
  p_trade_id uuid,p_member_id uuid,p_user_id uuid,
  p_taxi_player_ids uuid[],p_ir_player_ids uuid[],p_drop_player_ids uuid[],p_roster_moves jsonb DEFAULT '[]'::jsonb,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  __request_context jsonb;
  __request_result jsonb;
  v_trade trades%ROWTYPE;
  v_arguments jsonb := jsonb_build_array(p_trade_id, p_member_id, p_user_id, p_taxi_player_ids, p_ir_player_ids, p_drop_player_ids, p_roster_moves);
BEGIN
  v_trade := private.begin_trade_action(p_trade_id, p_member_id, p_user_id, 'accept');
  -- Keep the original input hash for receipts issued before clients sent a version.
  IF p_expected_version IS NOT NULL THEN
    v_arguments := v_arguments || jsonb_build_array(p_expected_version);
  END IF;
  __request_context := private.request_begin('public.accept_trade_with_plan_atomic', v_arguments, NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN __request_context->'result'; END IF;
  IF p_expected_version IS NOT NULL AND v_trade.version <> p_expected_version THEN
    RAISE EXCEPTION 'This offer changed. Reopen it to see the current version.' USING ERRCODE = 'PT409';
  END IF;
  <<request_write>>
BEGIN
  PERFORM public.set_trade_roster_plan_atomic(p_trade_id,p_member_id,p_user_id,p_taxi_player_ids,p_ir_player_ids,p_drop_player_ids,p_roster_moves);
  __request_result := public.accept_trade_atomic(p_trade_id,p_member_id); EXIT request_write;
END request_write;
  PERFORM private.request_finish(__request_context, to_jsonb(__request_result));
  RETURN __request_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.retract_trade_acceptance_atomic(
  p_trade_id uuid,
  p_member_id uuid,
  p_user_id uuid,
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  __request_context jsonb;
  __request_result jsonb;
  v_trade trades%ROWTYPE;
BEGIN
  PERFORM set_config('pancake.trade_write','true',true);
  PERFORM set_config('lock_timeout','100ms',true);
  v_trade := private.begin_trade_action(p_trade_id, p_member_id, p_user_id, 'retract');
  __request_context := private.request_begin('public.retract_trade_acceptance_atomic', jsonb_build_array(p_trade_id, p_member_id, p_user_id, p_expected_version), NULL, NULL);
  IF (__request_context->>'replay')::boolean THEN RETURN __request_context->'result'; END IF;
  <<request_write>>
DECLARE
  v_rows int;
BEGIN
  IF v_trade.status IN ('edited'::trade_status, 'countered'::trade_status)
    OR (p_expected_version IS NOT NULL AND v_trade.version <> p_expected_version) THEN
    RAISE EXCEPTION 'This offer changed. Reopen it to see the current version.' USING ERRCODE = 'PT409';
  END IF;

  IF v_trade.status IN ('accepted'::trade_status, 'completed'::trade_status) THEN
    RAISE EXCEPTION 'Every team has accepted this trade, so acceptance can no longer be undone.' USING ERRCODE = 'PT409';
  END IF;

  IF v_trade.status <> 'pending'::trade_status THEN
    RAISE EXCEPTION 'This trade is no longer pending.' USING ERRCODE = 'PT409';
  END IF;

  IF (SELECT count(*) FROM trade_participants WHERE trade_id = p_trade_id) < 3 THEN
    RAISE EXCEPTION 'Undo acceptance is only for trades with three or more teams.' USING ERRCODE = 'PT409';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM trade_participants
     WHERE trade_id = p_trade_id AND member_id = p_member_id AND accepted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'You have not accepted this trade.' USING ERRCODE = 'PT409';
  END IF;

  IF NOT private.can_undo_trade_acceptance(p_trade_id, p_member_id) THEN
    RAISE EXCEPTION 'Every team has accepted this trade, so acceptance can no longer be undone.' USING ERRCODE = 'PT409';
  END IF;

  UPDATE trade_participants
     SET accepted_at = NULL
   WHERE trade_id = p_trade_id
     AND member_id = p_member_id
     AND accepted_at IS NOT NULL;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'You have not accepted this trade.' USING ERRCODE = 'PT409';
  END IF;

  UPDATE trades SET version = version + 1 WHERE id = p_trade_id;

  __request_result := jsonb_build_object('ok', true, 'tradeId', p_trade_id); EXIT request_write;
END request_write;
  PERFORM private.request_finish(__request_context, to_jsonb(__request_result));
  RETURN __request_result;
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'The league is busy. Try this trade again.' USING ERRCODE='PA010';
END;
$$;

REVOKE ALL ON FUNCTION public.accept_trade_atomic(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_trade_atomic(uuid, uuid, integer) TO service_role;
REVOKE ALL ON FUNCTION public.accept_trade_with_plan_atomic(uuid, uuid, uuid, uuid[], uuid[], uuid[], jsonb, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_trade_with_plan_atomic(uuid, uuid, uuid, uuid[], uuid[], uuid[], jsonb, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
