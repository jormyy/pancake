-- Shared durable recovery allowance for continuation and reconciliation. It locks the progress row, persists
-- exhaustion under the current effective basis and run-scoped sequence, and returns the next charge for the
-- caller to record only after a runnable successor is created.
CREATE OR REPLACE FUNCTION private.pick_recovery_allowance(
  p_path text,p_revision text,p_generation text,p_league_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row private.pick_refresh_league_progress%ROWTYPE; v_state jsonb; v_identity text;
  v_attempt integer; v_total integer; v_stored text; v_revision bigint;
BEGIN
  SELECT * INTO v_row FROM private.pick_refresh_league_progress progress
    WHERE progress.path=p_path AND progress.revision=p_revision
      AND progress.generation=COALESCE(p_generation,'') AND progress.league_id=p_league_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('found',false,'allowed',false); END IF;
  v_state:=private.pick_league_state(p_path,p_revision,COALESCE(p_generation,''),p_league_id);
  v_revision:=COALESCE((v_state->>'revision')::bigint,v_row.recovery_revision);
  v_identity:=p_revision||':'||COALESCE(p_generation,'')||':'||(v_state->>'revision')||':'||(v_state->>'basis');
  IF COALESCE(v_row.recovery_basis,'') LIKE v_identity||'|%' THEN
    v_attempt:=v_row.recovery_attempts+1;
    v_total:=COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',2),'')::integer,0)+1;
  ELSE
    v_attempt:=1;
    v_total:=CASE WHEN COALESCE(v_row.recovery_basis,'') LIKE '%|%|%'
      THEN COALESCE(NULLIF(split_part(v_row.recovery_basis,'|',2),'')::integer,0)+1
      ELSE COALESCE(v_row.recovery_attempts,0)+1 END;
  END IF;
  v_stored:=v_identity||'|'||v_total||'|'||v_attempt;
  IF v_attempt>3 OR v_total>9 THEN
    UPDATE private.pick_refresh_league_progress SET band_basis='reset',
      recovery_attempts=LEAST(GREATEST(v_attempt,3),9),recovery_revision=v_revision,
      recovery_basis=v_stored,updated_at=now()
      WHERE path=p_path AND revision=p_revision AND generation=COALESCE(p_generation,'') AND league_id=p_league_id;
    RETURN jsonb_build_object('found',true,'allowed',false,'exhausted',true,'attempt',v_attempt,'total',v_total,
      'identity',v_identity,'stored',v_stored,'revision',v_revision);
  END IF;
  RETURN jsonb_build_object('found',true,'allowed',true,'exhausted',false,'attempt',v_attempt,'total',v_total,
    'identity',v_identity,'stored',v_stored,'revision',v_revision);
END;
$$;
