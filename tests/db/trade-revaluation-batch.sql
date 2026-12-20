BEGIN;
\ir rules-support.sql
\ir perf-l4-trade-batch-fixture.sql
SELECT pg_temp.l4_batch_fixture(25,false);
DO $$
DECLARE f record; v_result jsonb; v_trade uuid; v_fingerprint text; v_count integer;
BEGIN
  SELECT * INTO f FROM l4_batch_context;
  PERFORM pg_temp.check_rules((SELECT count(*)=25 AND bool_and(input.input_version=private.trade_revaluation_input_version(input.trade_id))
    FROM private.trade_revaluation_input_versions(f.league_id) input),'batch fingerprints equal individual fingerprints');
  v_result:=private.refresh_queue_trade_revaluations(f.season_id,1,'batch-fixture');
  PERFORM pg_temp.check_rules(v_result='{"queued":25}','one scan queues every changed open trade');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE league_id=f.league_id AND kind='trade-revaluation-check'),
    'the scan creates no per-trade check invocations');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE league_id=f.league_id AND kind='trade-revaluation-scan'),
    'more than twenty trades need no continuation scan');
  PERFORM pg_temp.check_rules((SELECT bool_and(payload->>'inputFingerprint'=private.trade_revaluation_input_version((payload->>'tradeId')::uuid))
    FROM private.work_items WHERE league_id=f.league_id AND kind='trade-revaluation'),'queued fingerprints match current inputs');
  INSERT INTO public.trade_value_cache(trade_id,league_id,league_season_id,revaluation,valid_until,version)
    SELECT unnest(f.trade_ids),f.league_id,f.season_id,'{}','infinity',0;
  INSERT INTO private.trade_value_publications(trade_id,version,valid_until,input_fingerprint,model_version)
    SELECT input.trade_id,0,now()-interval '1 hour',input.input_version,'batch-fixture' FROM private.trade_revaluation_input_versions(f.league_id) input;
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE league_id=f.league_id;
  PERFORM pg_temp.check_rules(private.refresh_queue_trade_revaluations(f.season_id,2,'batch-fixture')='{"queued":0}',
    'unchanged fingerprints skip revaluation');
  PERFORM pg_temp.check_rules((SELECT bool_and(published.version=queued.version AND published.valid_until='infinity')
    FROM private.trade_value_publications published JOIN public.trades trade ON trade.id=published.trade_id
    JOIN private.screen_refresh_queue queued ON queued.league_season_id=trade.league_season_id WHERE trade.league_id=f.league_id),
    'unchanged values advance freshness without recomputing');
  PERFORM pg_temp.check_rules(private.refresh_queue_trade_revaluations(f.season_id,2,'changed-model')='{"queued":25}',
    'a changed model requeues open trades');
  v_trade:=f.trade_ids[1];
  v_fingerprint:=private.trade_revaluation_input_version(v_trade);
  UPDATE public.trade_items SET faab_amount=faab_amount+1 WHERE trade_id=v_trade AND faab_amount>0;
  PERFORM pg_temp.check_rules(v_fingerprint<>private.trade_revaluation_input_version(v_trade),'changed FAAB assets change the fingerprint');
  PERFORM pg_temp.check_rules(private.refresh_queue_trade_revaluations(f.season_id,3,'batch-fixture')='{"queued":1}',
    'only the changed trade is requeued');
  UPDATE public.league_members SET team_name=team_name||' changed' WHERE id=f.member_ids[2];
  PERFORM pg_temp.check_rules((SELECT bool_and(input.input_version=private.trade_revaluation_input_version(input.trade_id))
    FROM private.trade_revaluation_input_versions(f.league_id) input),'pick owner labels preserve fingerprint parity');
  INSERT INTO public.faab_balances(league_id,league_season_id,member_id,balance) VALUES(f.league_id,f.season_id,f.member_ids[1],27) ON CONFLICT(league_id,league_season_id,member_id) DO UPDATE SET balance=EXCLUDED.balance;
  PERFORM pg_temp.check_rules((SELECT bool_and(input.input_version=private.trade_revaluation_input_version(input.trade_id))
    FROM private.trade_revaluation_input_versions(f.league_id) input),'explicit FAAB balances preserve fingerprint parity');
  UPDATE public.leagues SET scoring_settings='{"points":2}' WHERE id=f.league_id;
  PERFORM pg_temp.check_rules((SELECT bool_and(input.input_version=private.trade_revaluation_input_version(input.trade_id))
    FROM private.trade_revaluation_input_versions(f.league_id) input),'scoring changes preserve fingerprint parity');
  UPDATE public.trades SET status='completed' WHERE id=v_trade;
  PERFORM pg_temp.check_rules((SELECT count(*)=24 FROM private.trade_revaluation_input_versions(f.league_id)),
    'closed trades are excluded');
  SELECT id INTO v_trade FROM public.trades WHERE league_id=f.league_id ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules(private.refresh_queue_trade_revaluations(f.season_id,4,'after-fixture',v_trade)='{"queued":0}',
    'old continuation cursors remain compatible');
  PERFORM pg_temp.check_rules(private.refresh_queue_trade_revaluations(gen_random_uuid(),4,'fixture')='{"queued":0}',
    'missing seasons create no work');
  PERFORM pg_temp.check_rules(NOT has_function_privilege('authenticated','private.trade_revaluation_input_versions(uuid)','EXECUTE')
    AND NOT has_function_privilege('service_role','private.trade_revaluation_input_versions(uuid)','EXECUTE'),
    'only the private refresh entrypoint can execute the bulk helper');
END $$;
DO $$
DECLARE f record; root_id bigint; token uuid; result jsonb; page2_id bigint; session jsonb;
  second_id bigint; second_token uuid;
BEGIN
  DELETE FROM l4_batch_context;
  PERFORM pg_temp.l4_batch_fixture(101,false);
  SELECT * INTO f FROM l4_batch_context;
  DELETE FROM private.work_items WHERE kind='trade-revaluation-scan' AND league_id=f.league_id;
  INSERT INTO private.work_items(kind,key,league_id,status,attempts,lease_token,lease_until,payload)
    VALUES('trade-revaluation-scan',f.season_id::text||':test-root',f.league_id,'running',1,gen_random_uuid(),
      now()+interval '5 minutes',jsonb_build_object('revaluationScan',true,'leagueId',f.league_id,
        'seasonId',f.season_id,'version',1,'scanModel','page-model')) RETURNING id,lease_token INTO root_id,token;
  SELECT payload||jsonb_build_object('workId',root_id,'workLease',token) INTO session FROM private.work_items WHERE id=root_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,1,'page-model',NULL,session);
  SELECT id INTO page2_id FROM private.work_items WHERE kind='trade-revaluation-scan' AND league_id=f.league_id AND status='pending' ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules((result->>'hasMore')::boolean AND page2_id IS NOT NULL
    AND EXISTS(SELECT 1 FROM private.work_items WHERE id=root_id AND payload ? 'pageFingerprints')
    AND (SELECT count(*) FROM jsonb_object_keys((SELECT payload->'pageFingerprints' FROM private.work_items WHERE id=root_id)))=100,
    '101-trade execute stores a 100-trade page fingerprint and queues page 2');
  -- Page 2 executes while parent page 1 is still running; the owner check must not call it stale.
  UPDATE private.work_items SET status='running',attempts=1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE id=page2_id;
  SELECT payload||jsonb_build_object('workId',page2_id,'workLease',lease_token) INTO session FROM private.work_items WHERE id=page2_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,1,'page-model',(session->>'after')::uuid,session);
  PERFORM pg_temp.check_rules(NOT (result ? 'stale') AND NOT (result ? 'hasMore') AND (result->>'queued')::int=1
    AND (SELECT count(*)=101 FROM jsonb_object_keys((SELECT fingerprints FROM private.trade_revaluation_scans WHERE league_season_id=f.season_id))),
    'page 2 claims and finishes while parent page 1 is still running, writing all 101 fingerprints');
  SELECT payload||jsonb_build_object('workId',root_id,'workLease',lease_token) INTO session FROM private.work_items WHERE id=root_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,1,'page-model',NULL,session);
  PERFORM pg_temp.check_rules((result->>'handedOff')::boolean AND NOT (result ? 'stale'),
    'page 1 retry hands off while page 2 is running');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=page2_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,1,'page-model',NULL,session);
  PERFORM pg_temp.check_rules((result->>'handedOff')::boolean AND NOT (result ? 'stale'),
    'page 1 retry hands off to a succeeded page 2');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=root_id;
  INSERT INTO private.work_items(kind,key,league_id,status,attempts,lease_token,lease_until,payload)
    VALUES('trade-revaluation-scan',f.season_id::text||':test-root-next-day',f.league_id,'running',1,gen_random_uuid(),
      now()+interval '5 minutes',jsonb_build_object('revaluationScan',true,'leagueId',f.league_id,
        'seasonId',f.season_id,'version',2,'scanModel','page-model')) RETURNING id,lease_token INTO second_id,second_token;
  SELECT payload||jsonb_build_object('workId',second_id,'workLease',second_token) INTO session FROM private.work_items WHERE id=second_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,2,'page-model',NULL,session);
  SELECT id INTO page2_id FROM private.work_items WHERE kind='trade-revaluation-scan' AND league_id=f.league_id AND status='pending' ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules((result->>'hasMore')::boolean AND NOT (result ? 'handedOff') AND page2_id IS NOT NULL
    AND (SELECT count(*)=100 FROM jsonb_object_keys((SELECT payload->'pageFingerprints' FROM private.work_items WHERE id=second_id))),
    'a next-day scan with unchanged inputs gets a fresh pass identity instead of reusing retained page keys');
  UPDATE private.work_items SET status='dead',completed_at=now() WHERE id=page2_id;
  SELECT payload||jsonb_build_object('workId',second_id,'workLease',lease_token) INTO session FROM private.work_items WHERE id=second_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,2,'page-model',NULL,session);
  PERFORM pg_temp.check_rules((result->>'hasMore')::boolean AND EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-revaluation-scan'
    AND league_id=f.league_id AND status='pending' AND key LIKE '%:recover:'||second_id::text),
    'a dead page 2 is recovered through a recovery key');
  SELECT id INTO page2_id FROM private.work_items WHERE kind='trade-revaluation-scan' AND league_id=f.league_id AND status='pending' ORDER BY id DESC LIMIT 1;
  UPDATE private.work_items SET status='running',attempts=1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE id=page2_id;
  UPDATE public.trade_items SET faab_amount=faab_amount+1 WHERE trade_id=(SELECT trade_id FROM public.trade_items WHERE trade_id IN (SELECT id FROM public.trades WHERE league_id=f.league_id) ORDER BY trade_id LIMIT 1) AND player_id IS NULL AND pick_id IS NULL;
  SELECT payload||jsonb_build_object('workId',page2_id,'workLease',lease_token) INTO session FROM private.work_items WHERE id=page2_id;
  result:=private.refresh_queue_trade_revaluations(f.season_id,2,'page-model',(session->>'after')::uuid,session);
  PERFORM pg_temp.check_rules((result->>'restarted')::boolean AND EXISTS(SELECT 1 FROM private.work_items WHERE kind='trade-revaluation-scan'
    AND league_id=f.league_id AND status='pending' AND key LIKE '%:restart:%'),
    'changed inputs before page 2 restart cleanly under a new pass instead of delivering the stale page');
  DECLARE v_before text:=private.trade_revaluation_source_version(f.season_id); other record; v_after text; mock_pick uuid; mock_draft uuid;
  BEGIN
    SELECT * INTO other FROM pg_temp.rules_fixture(2,9650);
    UPDATE public.leagues SET scoring_settings='{"points":9}' WHERE id=other.league_id;
    v_after:=private.trade_revaluation_source_version(f.season_id);
    PERFORM pg_temp.check_rules(v_after=v_before,'unrelated league writes leave this season source version unchanged');
    SELECT id INTO mock_pick FROM public.draft_picks WHERE league_id=f.league_id ORDER BY id LIMIT 1;
    v_before:=private.trade_revaluation_source_version(f.season_id);
    INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock,rounds)
      VALUES(gen_random_uuid(),f.league_id,f.season_id,'snake','completed',true,2) RETURNING id INTO mock_draft;
    INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
      VALUES(mock_draft,1,1,1,f.member_ids[1],mock_pick);
    UPDATE public.snake_draft_picks SET pick_in_round=2 WHERE draft_id=mock_draft;
    v_after:=private.trade_revaluation_source_version(f.season_id);
    PERFORM pg_temp.check_rules(v_after=v_before,'mock draft writes leave this season source version unchanged');
  END;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
