-- Canonical SQL source for public.accept_trade_with_plan_atomic.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
