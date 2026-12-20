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
  DELETE FROM private.work_items WHERE kind='trade-estimate';
  PERFORM public.queue_trade_estimate_reanalysis();
  SELECT count(*) INTO before_count FROM private.work_items WHERE kind='trade-estimate' AND payload->>'reanalysisVersion'='onenumber-trade-curve-v6';
  PERFORM public.queue_trade_estimate_reanalysis();
  SELECT count(*) INTO after_count FROM private.work_items WHERE kind='trade-estimate' AND payload->>'reanalysisVersion'='onenumber-trade-curve-v6';
  PERFORM pg_temp.check_rules(before_count=1 AND before_count=after_count,'queue request is idempotent and queues one bounded continuation');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status='pending'
    AND payload->>'reanalysisBatch'='true' AND payload->>'afterTradeId' IS NULL
    AND payload->>'targetTradeId'=(SELECT t.id::text FROM public.trades t WHERE t.status IN('pending','accepted','completed')
      AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='onenumber-trade-curve-v6')
      ORDER BY t.id LIMIT 1)),
    'queues one continuation carrying the first missing target and its cursor');
  round:=0; saved_count:=0; successor_while_running:=false;
  LOOP
    round:=round+1;
    SELECT id,payload INTO work_row FROM private.work_items
      WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'='onenumber-trade-curve-v6'
      ORDER BY id LIMIT 1 FOR UPDATE;
    EXIT WHEN NOT FOUND;
    SELECT COALESCE(array_agg(batch_id),'{}') INTO batch FROM public.get_trade_estimate_reanalysis_batch('onenumber-trade-curve-v6',
      NULLIF(work_row.payload->>'afterTradeId','')::uuid) batch_id;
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
    IF array_length(batch,1)>0 THEN
      PERFORM public.queue_trade_estimate_reanalysis('onenumber-trade-curve-v6',work_row.id,batch[array_length(batch,1)]);
    END IF;
    IF EXISTS(SELECT 1 FROM private.work_items successor WHERE successor.kind='trade-estimate'
      AND successor.status='pending' AND successor.id<>work_row.id
      AND successor.payload->>'runVersion'='onenumber-trade-curve-v6'
      AND NOT (successor.payload=work_row.payload)) THEN successor_while_running:=true; END IF;
    UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=work_row.id;
    EXIT WHEN round>5;
  END LOOP;
  PERFORM pg_temp.check_rules(round=3,'a 27-trade backlog drains through bounded continuations leaving no stranded work');
  PERFORM pg_temp.check_rules(saved_count=27,'the continuation queue drains all 27 trades without manual saves');
  PERFORM pg_temp.check_rules(successor_while_running,'the next continuation is queued while the current batch item is still running');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status IN ('pending','running')),'draining leaves no stranded continuation');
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
DECLARE f record; target uuid; missing uuid[]; work_id bigint; queued bigint; after_cursor uuid; pending_count integer;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9593);
  SELECT array_agg(t.id ORDER BY t.id) INTO missing FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version='dead-cont');
  target:=missing[1];
  INSERT INTO private.work_items(kind,key,status,attempts,completed_at,payload)
    VALUES('trade-estimate','reanalysis:dead-cont:cont:start:start','dead',3,now(),
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion','dead-cont',
        'targetTradeId',target,'afterTradeId',NULL,'reanalysisBatch',true))
    RETURNING id INTO work_id;
  queued:=public.queue_trade_estimate_reanalysis('dead-cont',work_id);
  SELECT (payload->>'afterTradeId')::uuid INTO after_cursor FROM private.work_items
    WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'='dead-cont' ORDER BY id DESC LIMIT 1;
  SELECT count(*) INTO pending_count FROM private.work_items item WHERE item.kind='trade-estimate'
    AND item.status='pending' AND item.payload->>'runVersion'='dead-cont';
  PERFORM pg_temp.check_rules(queued=1 AND pending_count=1 AND after_cursor=target
    AND (SELECT status='dead' FROM private.work_items WHERE id=work_id),
    'a dead continuation queues one successor past its first missing target without resurrecting dead work');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('authenticated','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.get_trade_estimate_reanalysis_batch(text,uuid)','EXECUTE')
    AND has_function_privilege('service_role','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE'),
    'reanalysis queue RPCs remain service-role only');
END;
$$;
DO $$
DECLARE f record; withdrawn uuid; inputs jsonb; saved uuid; history_after integer;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9595);
  withdrawn:=gen_random_uuid();
  INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(withdrawn,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'withdrawn');
  inputs:=public.get_trade_estimate_reanalysis_inputs(withdrawn,'eligibility-run');
  saved:=public.save_trade_estimate_reanalysis(withdrawn,'{"teams":[],"assets":[]}'::jsonb,'{"teams":[],"assets":[]}'::jsonb,'eligibility-run');
  SELECT count(*) INTO history_after FROM public.trade_estimate_history WHERE trade_id=withdrawn;
  PERFORM pg_temp.check_rules(inputs IS NULL AND saved IS NULL AND history_after=0,
    'an ineligible withdrawn target is skipped by both input read and locked save');
  withdrawn:=gen_random_uuid();
  INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(withdrawn,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'expired');
  PERFORM pg_temp.check_rules(public.get_trade_estimate_reanalysis_inputs(withdrawn,'eligibility-run') IS NULL
    AND public.save_trade_estimate_reanalysis(withdrawn,'{"teams":[],"assets":[]}'::jsonb,'{"teams":[],"assets":[]}'::jsonb,'eligibility-run') IS NULL,
    'an expired target is also skipped without raising');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('anon','public.queue_trade_estimate_reanalysis(text,bigint,uuid)','EXECUTE')
    AND NOT has_function_privilege('anon','public.get_trade_estimate_reanalysis_batch(text,uuid)','EXECUTE'),
    'anonymous callers cannot queue or page reanalysis');
END;
$$;
DO $$
DECLARE f record; v uuid; ids uuid[]:='{}'; run text:='poison-wrap-run'; earlier uuid; poison uuid; healthy uuid;
  dead_id bigint; q bigint; pending_id bigint; listed uuid[];
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9597);
  FOR n IN 1..3 LOOP
    v:=gen_random_uuid(); ids:=array_append(ids,v);
    INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
      VALUES(v,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'pending');
    INSERT INTO public.trade_items(trade_id,from_member_id,to_member_id,faab_amount,side)
      VALUES(v,f.member_ids[1],f.member_ids[2],10,'proposer');
    INSERT INTO public.trade_participants(trade_id,member_id,sort_order,is_initiator)
      VALUES(v,f.member_ids[1],0,true),(v,f.member_ids[2],1,false);
  END LOOP;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot)
    SELECT id,run,'{}' FROM public.trades WHERE status IN('pending','accepted','completed') ON CONFLICT DO NOTHING;
  DELETE FROM public.trade_estimate_history WHERE formula_version=run AND trade_id=ANY(ids);
  SELECT array_agg(x ORDER BY x) INTO ids FROM unnest(ids) x;
  earlier:=ids[1]; poison:=ids[2]; healthy:=ids[3];
  INSERT INTO private.work_items(kind,key,status,attempts,completed_at,payload)
    VALUES('trade-estimate','reanalysis:'||run||':dead','dead',3,now(),
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',run,
        'targetTradeId',poison,'afterTradeId',earlier,'reanalysisBatch',true)) RETURNING id INTO dead_id;
  q:=public.queue_trade_estimate_reanalysis(run,dead_id);
  SELECT id,(payload->>'afterTradeId')::uuid INTO pending_id,v FROM private.work_items
    WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules(q=1 AND v=poison AND (SELECT payload->>'targetTradeId'=healthy::text FROM private.work_items WHERE id=pending_id)
    AND (SELECT (payload->>'targetTradeId')::uuid=poison FROM private.work_items WHERE id=dead_id),
    'a dead batch keeps its poison target recorded and queues the healthy later target');
  q:=public.queue_trade_estimate_reanalysis(run,NULL);
  PERFORM pg_temp.check_rules(q=1 AND (SELECT count(*)=1 FROM private.work_items WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run),
    'a concurrent queue call coalesces onto the active continuation');
  SELECT array_agg(x) INTO listed FROM public.get_trade_estimate_reanalysis_batch(run,NULL) x;
  PERFORM pg_temp.check_rules(healthy=ANY(listed) AND NOT poison=ANY(listed),
    'batch selection skips the recorded poison target and keeps the healthy target');
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(healthy,run,'{}') ON CONFLICT DO NOTHING;
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE id=pending_id;
  q:=public.queue_trade_estimate_reanalysis(run,NULL);
  PERFORM pg_temp.check_rules(q=1 AND EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status='pending'
    AND payload->>'runVersion'=run AND (payload->>'targetTradeId')::uuid=earlier),
    'after the later tail finishes, wrap reaches the healthy earlier target without re-entering the poison target');
  PERFORM pg_temp.check_rules(NOT poison=ANY(SELECT x FROM public.get_trade_estimate_reanalysis_batch(run,NULL) x),
    'the poison target never returns to a later batch');
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(earlier,run,'{}') ON CONFLICT DO NOTHING;
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run;
  q:=public.queue_trade_estimate_reanalysis(run,NULL);
  PERFORM pg_temp.check_rules(q=-1 AND NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run),
    'with only the recorded dead target remaining, queue reports exhaustion instead of requeueing it');
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(poison,run,'{}') ON CONFLICT DO NOTHING;
  q:=public.queue_trade_estimate_reanalysis(run,NULL);
  PERFORM pg_temp.check_rules(q=0,'a concurrently resolved last target reports complete rather than exhaustion');
END;
$$;
DO $$
DECLARE f record; v uuid; ids uuid[]:='{}'; run text:='mid-poison-run'; dead_id bigint; q bigint; pending_target uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9598);
  FOR n IN 1..3 LOOP
    v:=gen_random_uuid(); ids:=array_append(ids,v);
    INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
      VALUES(v,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'pending');
    INSERT INTO public.trade_items(trade_id,from_member_id,to_member_id,faab_amount,side)
      VALUES(v,f.member_ids[1],f.member_ids[2],10,'proposer');
    INSERT INTO public.trade_participants(trade_id,member_id,sort_order,is_initiator)
      VALUES(v,f.member_ids[1],0,true),(v,f.member_ids[2],1,false);
  END LOOP;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot)
    SELECT id,run,'{}' FROM public.trades WHERE status IN('pending','accepted','completed') ON CONFLICT DO NOTHING;
  DELETE FROM public.trade_estimate_history WHERE formula_version=run AND trade_id=ANY(ids);
  SELECT array_agg(x ORDER BY x) INTO ids FROM unnest(ids) x;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(ids[1],run,'{}') ON CONFLICT DO NOTHING;
  INSERT INTO private.work_items(kind,key,status,attempts,completed_at,payload)
    VALUES('trade-estimate','reanalysis:'||run||':dead','dead',3,now(),
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',run,
        'targetTradeId',ids[1],'afterTradeId',NULL,'reanalysisBatch',true)) RETURNING id INTO dead_id;
  q:=public.queue_trade_estimate_reanalysis(run,dead_id);
  SELECT (payload->>'targetTradeId')::uuid INTO pending_target FROM private.work_items
    WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules(q=1 AND pending_target=ids[3]
    AND (SELECT (payload->>'targetTradeId')::uuid=ids[2] FROM private.work_items WHERE id=dead_id),
    'a batch that started at a saved trade and died later records the poison target on its dead item');
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot) VALUES(ids[3],run,'{}') ON CONFLICT DO NOTHING;
  PERFORM pg_temp.check_rules(public.queue_trade_estimate_reanalysis(run,NULL)=-1,
    'the recorded mid-batch poison target is the remaining exhausted gap');
  INSERT INTO private.work_items(kind,key,status,attempts,lease_token,lease_until,payload)
    VALUES('trade-estimate','reanalysis:'||run||':callback','running',3,gen_random_uuid(),now()+interval '5 minutes',
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',run,
        'targetTradeId',ids[2],'afterTradeId',ids[1],'reanalysisBatch',true)) RETURNING id,lease_token INTO dead_id,v;
  PERFORM private.work_finish(dead_id,v,'worker failed');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.sync_runs WHERE function_name='trade-estimate-reanalysis'
    AND status='failed' AND error LIKE 'trade-reanalysis-exhausted:%'),
    'an actual terminal work_finish callback writes the durable exhaustion alert');
END;
$$;
DO $$
DECLARE f record; v uuid; ids uuid[]:='{}'; run text:='edge-chain-run'; q bigint; target uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9599);
  FOR n IN 1..2 LOOP
    v:=gen_random_uuid(); ids:=array_append(ids,v);
    INSERT INTO public.trades(id,league_id,league_season_id,proposer_member_id,recipient_member_id,status)
      VALUES(v,f.league_id,f.season_id,f.member_ids[1],f.member_ids[2],'pending');
    INSERT INTO public.trade_items(trade_id,from_member_id,to_member_id,faab_amount,side)
      VALUES(v,f.member_ids[1],f.member_ids[2],10,'proposer');
    INSERT INTO public.trade_participants(trade_id,member_id,sort_order,is_initiator)
      VALUES(v,f.member_ids[1],0,true),(v,f.member_ids[2],1,false);
  END LOOP;
  INSERT INTO public.trade_estimate_history(trade_id,formula_version,snapshot)
    SELECT id,run,'{}' FROM public.trades WHERE status IN('pending','accepted','completed') ON CONFLICT DO NOTHING;
  DELETE FROM public.trade_estimate_history WHERE formula_version=run AND trade_id=ANY(ids);
  SELECT array_agg(x ORDER BY x) INTO ids FROM unnest(ids) x;
  INSERT INTO private.work_items(kind,key,status,attempts,lease_token,lease_until,invocation_key,payload)
    VALUES('trade-estimate','reanalysis:'||run||':cont:old-edge','running',1,gen_random_uuid(),now()+interval '5 minutes',
      '11111111-1111-4111-8111-111111111111'::uuid,
      jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',run,
        'targetTradeId',ids[1],'afterTradeId',NULL,'reanalysisBatch',true));
  PERFORM set_config('request.headers',json_build_object('x-pancake-work-key','11111111-1111-4111-8111-111111111111')::text,true);
  q:=public.queue_trade_estimate_reanalysis(run,NULL);
  SELECT (payload->>'targetTradeId')::uuid INTO target FROM private.work_items
    WHERE kind='trade-estimate' AND status='pending' AND payload->>'runVersion'=run ORDER BY id DESC LIMIT 1;
  PERFORM set_config('request.headers','{}',true);
  PERFORM pg_temp.check_rules(q=1 AND target=ids[2] AND (SELECT payload->>'afterTradeId'=ids[1]::text FROM private.work_items WHERE status='pending' AND payload->>'runVersion'=run),
    'a released Edge worker identified by x-pancake-work-key advances past its own target and queues the next batch');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
