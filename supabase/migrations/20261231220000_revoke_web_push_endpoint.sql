BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE OR REPLACE FUNCTION public.revoke_web_push_endpoint_atomic(
  p_endpoint text,
  p_expected_generation bigint,
  p_credential_hash text,
  p_next_credential_hash text
)
RETURNS TABLE (applied boolean, generation bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_control private.web_push_controls%ROWTYPE;
  v_generation bigint;
BEGIN
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' OR octet_length(p_endpoint) > 2048
     OR p_expected_generation IS NULL OR p_expected_generation < 0 OR p_expected_generation >= 9007199254740991
     OR p_credential_hash IS NULL OR p_credential_hash !~ '^[0-9a-f]{64}$'
     OR p_next_credential_hash IS NULL OR p_next_credential_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid Web Push revocation.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('web-push-endpoint'), hashtext(p_endpoint));
  SELECT * INTO v_control FROM private.web_push_controls WHERE endpoint = p_endpoint FOR UPDATE;
  IF NOT FOUND OR v_control.generation <> p_expected_generation
     OR v_control.credential_hash IS DISTINCT FROM p_credential_hash THEN
    RETURN QUERY SELECT false, NULL::bigint;
    RETURN;
  END IF;
  v_generation := v_control.generation + 1;
  UPDATE private.web_push_controls
     SET generation = v_generation, credential_hash = p_next_credential_hash, owner_id = NULL
   WHERE endpoint = p_endpoint;
  DELETE FROM public.web_push_subscriptions WHERE endpoint = p_endpoint;
  RETURN QUERY SELECT true, v_generation;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_web_push_endpoint_atomic(text,bigint,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_web_push_endpoint_atomic(text,bigint,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
