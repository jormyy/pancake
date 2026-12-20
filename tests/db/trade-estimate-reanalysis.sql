BEGIN;
\ir rules-support.sql
DO $$
DECLARE f record; other record; ids uuid[]:='{}'; v_trade uuid; inputs jsonb; old_quote uuid; new_quote uuid; retry_quote uuid;
  original jsonb; analysis jsonb:='{"teams":[],"assets":[]}'::jsonb; before_count bigint; after_count bigint;
  round integer:=0; batch uuid[]; work_row record; saved_count integer:=0; successor_while_running boolean:=false;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9590);
  SELECT * INTO other FROM pg_temp.rules_fixture(2,9591);
  FOR n IN 1..27 LOOP
    v_trade:=gen_random_uuid(); ids:=array_append(ids,v_trade);
    INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
      VALUES(v_trade,CASE WHEN n=27 THEN other.league_id ELSE f.league_id END,
        CASE WHEN n=27 THEN other.season_id ELSE f.season_id END,
        CASE WHEN n=27 THEN other.member_ids[1] ELSE f.member_ids[1] END,
        CASE WHEN n=27 THEN other.member_ids[2] ELSE f.member_ids[2] END,
        CASE WHEN n%2=0 THEN 'pending' ELSE 'completed' END::public.trade_status);
    INSERT INTO public.trade_items(trade_id,from_member_id,to_member_id,faab_amount,side)
      VALUES(v_trade,CASE WHEN n=27 THEN other.member_ids[1] ELSE f.member_ids[1] END,
        CASE WHEN n=27 THEN other.member_ids[2] ELSE f.member_ids[2] END,10,'proposer');
    INSERT INTO public.trade_participants(trade_id,member_id,sort_order,is_initiator)
      VALUES(v_trade,CASE WHEN n=27 THEN other.member_ids[1] ELSE f.member_ids[1] END,0,true),
        (v_trade,CASE WHEN n=27 THEN other.member_ids[2] ELSE f.member_ids[2] END,1,false);
  END LOOP;
  inputs:=public.get_trade_estimate_reanalysis_inputs(ids[1]);
  INSERT INTO public.trade_estimate_quotes(league_id,league_season_id,member_id,terms,inputs,analysis,model_version,input_version)
    VALUES(f.league_id,f.season_id,f.member_ids[1],inputs->'terms',inputs,analysis,'old-model','original-input') RETURNING trade_estimate_quotes.id INTO old_quote;
  INSERT INTO public.trade_estimates(trade_id,quote_id) VALUES(ids[1],old_quote);
  SELECT to_jsonb(q) INTO original FROM public.trade_estimate_quotes q WHERE q.id=old_quote;
  INSERT INTO public.trade_estimates(trade_id,unavailable_reason) VALUES(ids[2],'Original estimate unavailable');
  UPDATE public.leagues SET deleted_at=now() WHERE id=other.league_id;
  UPDATE public.league_seasons SET is_current=false WHERE id=other.season_id;
  PERFORM pg_temp.check_rules((SELECT count(*)<=25 AND count(*)>0 FROM public.get_trade_estimate_reanalysis_batch()),'work uses bounded nonempty batches');
  DELETE FROM private.work_items WHERE kind='trade-estimate';
  PERFORM public.queue_trade_estimate_reanalysis();
  SELECT count(*) INTO before_count FROM private.work_items WHERE kind='trade-estimate' AND payload->>'reanalysisVersion'='onenumber-trade-curve-v6';
  PERFORM public.queue_trade_estimate_reanalysis();
  SELECT count(*) INTO after_count FROM private.work_items WHERE kind='trade-estimate' AND payload->>'reanalysisVersion'='onenumber-trade-curve-v6';
  PERFORM pg_temp.check_rules(before_count=1 AND before_count=after_count,'queue request is idempotent and queues one real target');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status='pending'
    AND payload->>'reanalysisVersion'='onenumber-trade-curve-v6'
    AND payload->>'targetTradeId'=(SELECT t.id::text FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='onenumber-trade-curve-v6')
      ORDER BY t.id LIMIT 1)),
    'queues re-analysis for the first missing trade with its own target payload');
  round:=0; saved_count:=0; successor_while_running:=false;
  LOOP
    round:=round+1;
    SELECT id,payload INTO work_row FROM private.work_items
      WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'='onenumber-trade-curve-v6'
      ORDER BY id LIMIT 1 FOR UPDATE;
    EXIT WHEN NOT FOUND;
    SELECT COALESCE(array_agg(batch_id),'{}') INTO batch FROM public.get_trade_estimate_reanalysis_batch('onenumber-trade-curve-v6') batch_id;
    UPDATE private.work_items SET status='running',attempts=1,lease_token=gen_random_uuid(),
      lease_until=now()+interval '5 minutes' WHERE id=work_row.id;
    FOREACH v_trade IN ARRAY batch LOOP
      inputs:=public.get_trade_estimate_reanalysis_inputs(v_trade);
      CONTINUE WHEN inputs IS NULL;
      new_quote:=public.save_trade_estimate_reanalysis(v_trade,inputs,analysis);
      retry_quote:=public.save_trade_estimate_reanalysis(v_trade,inputs,analysis);
      PERFORM pg_temp.check_rules(new_quote=retry_quote,'save replay preserves quote '||v_trade);
      saved_count:=saved_count+1;
    END LOOP;
    PERFORM public.queue_trade_estimate_reanalysis();
    IF EXISTS(SELECT 1 FROM private.work_items successor WHERE successor.kind='trade-estimate'
      AND successor.status='pending' AND successor.id<>work_row.id
      AND successor.payload->>'runVersion'='onenumber-trade-curve-v6'
      AND NOT (successor.payload=work_row.payload)) THEN successor_while_running:=true; END IF;
    UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=work_row.id;
    EXIT WHEN round>5;
  END LOOP;
  PERFORM pg_temp.check_rules(round=3,'a 27-trade backlog drains in the original 25-then-2 batches');
  PERFORM pg_temp.check_rules(saved_count=27,'the queue drains all 27 trades without manual saves');
  PERFORM pg_temp.check_rules(successor_while_running,'the successor work item is queued while the first batch item is still running');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status IN ('pending','running')),'draining the batch queue leaves no stranded work');
  PERFORM pg_temp.check_rules((SELECT count(*)=54 FROM public.trade_estimate_history WHERE trade_id=ANY(ids)),'every trade has both history records');
  PERFORM pg_temp.check_rules((SELECT h.snapshot->'quote'=original FROM public.trade_estimate_history h WHERE h.trade_id=ids[1] AND formula_version='original'),'original quote snapshot remains exact');
  PERFORM pg_temp.check_rules((SELECT snapshot->'estimate'->>'unavailable_reason'='Original estimate unavailable' FROM public.trade_estimate_history WHERE trade_id=ids[2] AND formula_version='original'),'original unavailable state remains exact');
  PERFORM pg_temp.check_rules((SELECT count(*)=27 FROM public.trade_estimates e JOIN public.trade_estimate_quotes q ON q.id=e.quote_id WHERE e.trade_id=ANY(ids) AND q.model_version='onenumber-trade-curve-v6'),'all saved estimates use the new formula');
  PERFORM pg_temp.check_rules(public.get_trade_estimate_reanalysis_inputs(ids[1]) IS NULL,'completed input request skips replay');
  PERFORM pg_temp.check_rules((SELECT NOT EXISTS(SELECT 1 FROM public.get_trade_estimate_reanalysis_batch() x WHERE x=ANY(ids))),'completed work leaves the batch');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('authenticated','public.get_trade_estimate_reanalysis_inputs(uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.save_trade_estimate_reanalysis(uuid,jsonb,jsonb,text)','EXECUTE'),'reanalysis RPCs stay service-only');
  PERFORM pg_temp.check_rules(NOT has_table_privilege('authenticated','public.trade_estimate_history','INSERT'),'history cannot be changed by clients');
  PERFORM set_config('request.jwt.claim.sub',f.user_ids[1]::text,true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO after_count FROM public.trade_estimate_history WHERE trade_id=ANY(ids);
  RESET ROLE;
  PERFORM pg_temp.check_rules(after_count=52,'history reads stay inside visible trade participants');
  UPDATE public.trade_estimate_quotes q SET expires_at=now()-interval '10 days' WHERE q.id IN(SELECT quote_id FROM public.trade_estimate_history WHERE trade_id=ANY(ids));
  PERFORM public.cleanup_trade_estimate_quotes();
  PERFORM private.retain_trade_estimate_quotes();
  PERFORM pg_temp.check_rules((SELECT count(*)=28 FROM public.trade_estimate_quotes q WHERE q.id IN(SELECT quote_id FROM public.trade_estimate_history WHERE trade_id=ANY(ids))),'both retention paths keep original and reanalysed quotes');
END;
$$;
DO $$
DECLARE f record; target uuid; work_id bigint; queued bigint; pending_count integer;
BEGIN
  -- First missing trade for this run is deterministic; the running caller is that target.
  SELECT t.id INTO target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='exclude-run')
    ORDER BY t.id LIMIT 1;
  INSERT INTO private.work_items(kind,key,status,attempts,lease_token,lease_until,payload)
    VALUES('trade-estimate','reanalysis:exclude-run:'||target::text,'running',1,gen_random_uuid(),now()+interval '5 minutes',
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion','exclude-run','targetTradeId',target))
    RETURNING id INTO work_id;
  queued:=public.queue_trade_estimate_reanalysis('exclude-run',work_id);
  SELECT count(*) INTO pending_count FROM private.work_items item WHERE item.kind='trade-estimate'
    AND item.id<>work_id AND item.status='pending' AND item.payload->>'runVersion'='exclude-run'
    AND item.payload->>'targetTradeId'=target::text;
  PERFORM pg_temp.check_rules(queued=1 AND pending_count=1,
    'a running caller is not counted as its own runnable successor');
END;
$$;
DO $$
DECLARE f record; missing uuid[]; n integer; target uuid; queued bigint; pending_target text;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9593);
  FOR n IN 1..52 LOOP
    target:=gen_random_uuid();
    INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
      VALUES(target,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'pending');
  END LOOP;
  SELECT array_agg(t.id ORDER BY t.id) INTO missing FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='past-fifty');
  PERFORM pg_temp.check_rules(array_length(missing,1)>52,'fixture has more than fifty missing trades');
  FOR n IN 1..51 LOOP
    INSERT INTO private.work_items(kind,key,status,completed_at,payload)
      SELECT 'trade-estimate','reanalysis:past-fifty:'||missing[n]::text||CASE WHEN rec=0 THEN '' ELSE ':recovery:'||rec::text END,
        'succeeded',now(),jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion','past-fifty',
          'targetTradeId',missing[n]::text)
      FROM generate_series(0,3) rec;
  END LOOP;
  queued:=public.queue_trade_estimate_reanalysis('past-fifty');
  SELECT payload->>'targetTradeId' INTO pending_target FROM private.work_items
    WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'='past-fifty' ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules(queued=1 AND pending_target=missing[52]::text,
    'queue skips more than fifty exhausted targets and reaches the next independent trade');
END;
$$;
DO $$
DECLARE f record; active_target uuid; active_work bigint; queued bigint; count_after integer; exhausted bigint;
  withdrawn uuid; inputs jsonb; saved uuid; history_after integer;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9594);
  -- Active fourth identity keeps the target selectable and is not counted as exhausted.
  SELECT t.id INTO active_target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='active-fourth')
    ORDER BY t.id LIMIT 1;
  INSERT INTO private.work_items(kind,key,status,payload)
    SELECT 'trade-estimate','reanalysis:active-fourth:'||active_target::text||CASE WHEN n=0 THEN '' ELSE ':recovery:'||n::text END,
      CASE WHEN n=3 THEN 'pending' ELSE 'succeeded' END,
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion','active-fourth','targetTradeId',active_target,
        'recoveryAttempt',CASE WHEN n=0 THEN NULL ELSE n END)
    FROM generate_series(0,3) n;
  SELECT count(*) INTO count_after FROM private.work_items WHERE kind='trade-estimate' AND payload->>'runVersion'='active-fourth';
  queued:=public.queue_trade_estimate_reanalysis('active-fourth');
  PERFORM pg_temp.check_rules(queued=1 AND count_after=4
    AND (SELECT count(*)=4 FROM private.work_items WHERE kind='trade-estimate' AND payload->>'runVersion'='active-fourth'),
    'an active fourth identity is returned as runnable and is not pruned by exhaustion filtering');
  -- All missing targets exhausted returns -1 instead of zero.
  FOR withdrawn IN SELECT t.id FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='all-exhausted') LOOP
    INSERT INTO private.work_items(kind,key,status,completed_at,payload)
      SELECT 'trade-estimate','reanalysis:all-exhausted:'||withdrawn::text||CASE WHEN rec=0 THEN '' ELSE ':recovery:'||rec::text END,
        'succeeded',now(),jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion','all-exhausted',
          'targetTradeId',withdrawn::text,'recoveryAttempt',CASE WHEN rec=0 THEN NULL ELSE rec END)
      FROM generate_series(0,3) rec;
  END LOOP;
  exhausted:=public.queue_trade_estimate_reanalysis('all-exhausted');
  PERFORM pg_temp.check_rules(exhausted=-1,
    'a backlog whose every missing target retains four terminal identities reports exhaustion with -1');
  -- Withdrawn or expired targets are ineligible for both read and locked save.
  withdrawn:=gen_random_uuid();
  INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(withdrawn,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'withdrawn');
  inputs:=public.get_trade_estimate_reanalysis_inputs(withdrawn,'eligibility-run');
  saved:=public.save_trade_estimate_reanalysis(withdrawn,'{"teams":[],"assets":[]}'::jsonb,'{"teams":[],"assets":[]}'::jsonb,'eligibility-run');
  SELECT count(*) INTO history_after FROM public.trade_estimate_history WHERE trade_id=withdrawn;
  PERFORM pg_temp.check_rules(inputs IS NULL AND saved IS NULL AND history_after=0,
    'an ineligible target is skipped by both the input read and the locked save');
  withdrawn:=gen_random_uuid();
  INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(withdrawn,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'expired');
  PERFORM pg_temp.check_rules(public.get_trade_estimate_reanalysis_inputs(withdrawn,'eligibility-run') IS NULL
    AND public.save_trade_estimate_reanalysis(withdrawn,'{"teams":[],"assets":[]}'::jsonb,'{"teams":[],"assets":[]}'::jsonb,'eligibility-run') IS NULL,
    'an expired target is also skipped without raising');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('authenticated','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE')
    AND NOT has_function_privilege('anon','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE')
    AND has_function_privilege('service_role','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE'),
    'queue reanalysis is executable only by service_role');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
