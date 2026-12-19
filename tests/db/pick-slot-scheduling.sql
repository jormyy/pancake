BEGIN;
\ir rules-support.sql
SELECT set_config('request.jwt.claim.role','service_role',true);
-- Approved PANC-61 part 2: indexed admission and completion, bounded history writes, and one shared background lease.
CREATE TEMP TABLE scheduling_fixture AS SELECT f.*,ARRAY[]::uuid[] AS pick_ids,NULL::uuid AS used_pick,NULL::bigint AS work_id,
  'scheduler-source'::text AS source FROM pg_temp.rules_fixture(3,2093) f;
DO $$
DECLARE f record; picks uuid[]:=ARRAY[]::uuid[]; member integer; pick uuid; work bigint;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  FOR member IN 1..3 LOOP
    pick:=gen_random_uuid(); picks:=picks||pick;
    INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
      VALUES(pick,f.league_id,2093,1,f.member_ids[member],f.member_ids[member]);
    pick:=gen_random_uuid(); picks:=picks||pick;
    INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
      VALUES(pick,f.league_id,2094,1,f.member_ids[member],f.member_ids[member]);
  END LOOP;
  pick:=gen_random_uuid();
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at)
    VALUES(pick,f.league_id,2093,2,f.member_ids[1],f.member_ids[1],true,now());
  UPDATE scheduling_fixture SET pick_ids=picks,used_pick=pick;
  WITH historical_draft AS (
    INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock,rounds)
      SELECT gen_random_uuid(),scheduling_fixture.league_id,scheduling_fixture.season_id,'snake','completed',false,2
      FROM scheduling_fixture RETURNING id
  ) INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
    SELECT historical_draft.id,4,2,1,scheduling_fixture.member_ids[1],scheduling_fixture.used_pick
    FROM historical_draft,scheduling_fixture;
  UPDATE public.draft_picks SET projected_slot=1,projected_slot_odds='{1,0,0}',slot_projection_version='slot-sim-v1',
    slot_projected_at=now()-interval '1 hour' WHERE id=pick;
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    VALUES(2093,1,'early',700,false,now()),(2093,1,'mid',500,false,now()),(2093,1,'late',300,false,now()),
      (2094,1,'early',700,false,now()),(2094,1,'mid',500,false,now()),(2094,1,'late',300,false,now()),
      (2093,2,'early',700,false,now()),(2093,2,'mid',500,false,now()),(2093,2,'late',300,false,now());
  UPDATE private.trade_value_sync_state SET content_sha256=f.source WHERE id;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections',gen_random_uuid()::text,f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',(now() AT TIME ZONE 'America/New_York')::date),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO work;
  UPDATE scheduling_fixture SET work_id=work;
END;
$$;

SELECT pg_temp.check_rules(jsonb_array_length(current_input->'picks')=6
  AND jsonb_array_length(public.get_pick_prediction_page(f.league_id)->'picks')=1,
  'current and historical inputs page separately without dropping a used real-slot pick')
FROM scheduling_fixture f,public.get_pick_prediction_inputs(f.league_id,'current') current_input;
SELECT pg_temp.check_rules(page->>'hasMore'='false' AND page->>'nextCursor'=f.used_pick::text,
  'the history page exposes a stable terminal cursor') FROM scheduling_fixture f,public.get_pick_prediction_page(f.league_id) page;

DO $$
DECLARE f record; page jsonb; rows jsonb; result jsonb; continuation bigint;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  page:=public.get_pick_prediction_page(f.league_id);
  SELECT jsonb_agg(jsonb_build_object('id',pick.id,'slot',1,'slotProjectedAt',pick.slot_projected_at,'priced',true,
    'value',700,'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1))) INTO rows
    FROM public.draft_picks pick WHERE pick.id=f.used_pick;
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    private.pick_pricing_inputs(f.league_id)->>'membership',f.work_id);
  PERFORM pg_temp.check_rules(result->>'updated'='1','one historical page writes its changed real-slot price');
  PERFORM pg_temp.check_rules((SELECT predicted_trade_value=700 AND prediction_source_sha256=f.source
    FROM public.draft_picks WHERE id=f.used_pick),'the history page persists the exact source and tier value');
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    private.pick_pricing_inputs(f.league_id)->>'membership',f.work_id);
  PERFORM pg_temp.check_rules(result->>'updated'='0','identical history replay writes nothing');
  UPDATE private.work_items SET lease_token=gen_random_uuid(),invocation_key='11111111-1111-4111-8111-111111111111'
    WHERE id=f.work_id;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"22222222-2222-4222-8222-222222222222"}',true);
  PERFORM pg_temp.check_rules(NOT private.pick_work_lease_current(f.work_id,f.league_id,true),
    'a reclaimed invocation cannot own the item lease');
  result:=public.save_pick_price_page(f.league_id,jsonb_set(rows,'{0,value}','699'),(page->>'readAt')::timestamptz,f.source,
    private.pick_pricing_inputs(f.league_id)->>'membership',f.work_id);
  PERFORM pg_temp.check_rules(result->>'stale'='lease','a running item reclaimed by another invocation rejects the old save');
  PERFORM pg_temp.check_rules((SELECT predicted_trade_value=700 FROM public.draft_picks WHERE id=f.used_pick),
    'a save from an old invocation does not change the stored price');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  continuation:=public.continue_pick_history(f.work_id,f.used_pick);
  PERFORM pg_temp.check_rules(continuation IS NOT NULL,'the current invocation retains its exact history continuation lease');
  PERFORM set_config('request.headers','{}',true);
  PERFORM pg_temp.check_rules(continuation IS NOT NULL AND EXISTS(SELECT 1 FROM private.work_items
    WHERE id=continuation AND payload->>'historyAfter'=f.used_pick::text AND status='pending'),
    'a history cursor becomes a durable queue unit before its parent succeeds');
  BEGIN
    PERFORM public.get_pick_prediction_page(f.league_id,NULL,257);
    PERFORM pg_temp.check_rules(false,'a history read wider than 256 rows rejects');
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.check_rules(SQLSTATE='22023','a history read wider than 256 rows rejects before selecting picks');
  END;
  DELETE FROM private.work_items WHERE id=continuation;
END;
$$;

DO $$
DECLARE f record; queued integer;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  DELETE FROM private.work_items WHERE kind='pick-slot-projections' AND id<>f.work_id;
  queued:=public.enqueue_pick_slot_projections();
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.work_items WHERE id=f.work_id
    AND payload->>'leagueId'=f.league_id::text),'replayed daily admission never duplicates the running league unit');
  PERFORM pg_temp.check_rules((SELECT scan_complete FROM private.pick_refresh_runs
    WHERE path='daily' AND revision=(now() AT TIME ZONE 'America/New_York')::date::text),
    'a small stable page reaches its durable terminal cursor without an all-league enqueue');
END;
$$;

DO $$
DECLARE f record; scan jsonb; second bigint; completion_work bigint; completion_items integer;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  scan:=public.enqueue_pick_prediction_refresh(f.source);
  PERFORM pg_temp.check_rules(scan->>'scanComplete'='true' AND (scan->>'queued')::integer>0,
    'source admission uses the same league eligibility through an indexed page');
  SELECT id INTO second FROM private.work_items WHERE kind='pick-predictions' AND league_id=f.league_id
    AND payload->>'sourceVersion'=f.source LIMIT 1;
  INSERT INTO private.work_items(kind,key,league_id,payload)
    VALUES('pick-predictions','extra-source-unit',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source,'fixture','unfinished')) RETURNING id INTO second;
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(f.source),
    'the source barrier cannot finish while another committed unit is pending');
  UPDATE private.work_items SET status='succeeded',completed_at=now()
    WHERE kind='pick-predictions' AND payload->>'sourceVersion'=f.source;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,invocation_key)
    VALUES('pick-predictions','bound-completion',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source),'running',gen_random_uuid(),now()+interval '5 minutes',
      '33333333-3333-4333-8333-333333333333') RETURNING id INTO completion_work;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"44444444-4444-4444-8444-444444444444"}',true);
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(f.source,completion_work),
    'a reclaimed invocation cannot release source completion');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"33333333-3333-4333-8333-333333333333"}',true);
  PERFORM pg_temp.check_rules(public.complete_pick_prediction_refresh(f.source,completion_work),
    'the source barrier finishes after every eligible unit under its current invocation');
  PERFORM set_config('request.headers','{}',true);
  PERFORM private.work_finish(completion_work,(SELECT lease_token FROM private.work_items WHERE id=completion_work));
  SELECT count(*) INTO completion_items FROM private.work_items WHERE kind='pick-source-completion';
  PERFORM pg_temp.check_rules(public.complete_pick_prediction_refresh(f.source),
    'duplicate completion remains a safe successful replay');
  PERFORM pg_temp.check_rules((SELECT count(*)=completion_items FROM private.work_items WHERE kind='pick-source-completion'),
    'duplicate completion does not release downstream work twice');
END;
$$;

DO $$
DECLARE f record; claimed bigint; child bigint; pick_claims integer; page jsonb; rows jsonb; result jsonb;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE status<>'succeeded';
  INSERT INTO private.work_items(kind,key,league_id,payload) VALUES
    ('pick-slot-projections','single-lease-daily',f.league_id,jsonb_build_object('leagueId',f.league_id,'day','2093-01-01')),
    ('pick-predictions','single-lease-source',f.league_id,jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source));
  SELECT count(*) INTO pick_claims FROM private.work_claim(4) WHERE kind IN ('pick-slot-projections','pick-predictions');
  PERFORM pg_temp.check_rules(pick_claims=1,'both pick paths admit at most one active worker');
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.work_items WHERE key IN ('single-lease-daily','single-lease-source')
    AND status='running'),'the other pick path remains due instead of overlapping the active lease');
  SELECT id INTO claimed FROM private.work_items WHERE kind IN ('pick-slot-projections','pick-predictions') AND status='running' LIMIT 1;
  DELETE FROM private.work_items;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','fair-parent',f.league_id,jsonb_build_object('leagueId',f.league_id,'day','2093-01-01'),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO claimed;
  INSERT INTO private.work_items(kind,key,league_id,payload)
    VALUES('pick-predictions','fair-source',f.league_id,jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source));
  UPDATE private.work_kinds SET last_claimed_at=CASE WHEN kind='pick-predictions' THEN now()-interval '1 hour' ELSE now() END
    WHERE kind IN ('pick-predictions','pick-slot-projections');
  UPDATE private.work_items SET invocation_key='11111111-1111-4111-8111-111111111111' WHERE id=claimed;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed)->>'kind'='pick-predictions',
    'an attached small-league batch uses the same cross-path fairness as scheduler admission');
  PERFORM pg_temp.check_rules((SELECT child.invocation_key IS NULL AND child.lease_token=parent.lease_token
    FROM private.work_items child JOIN private.work_items parent ON parent.id=claimed
    WHERE child.key='fair-source'),'an attached unit shares the parent lease without duplicating its unique invocation key');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"22222222-2222-4222-8222-222222222222"}',true);
  PERFORM pg_temp.check_rules(NOT private.pick_work_lease_current(child,f.league_id,true),
    'a reclaimed invocation cannot own an attached child lease');
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'an invocation without the parent lease cannot attach to its reclaimed unit');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  SELECT id INTO child FROM private.work_items WHERE key='fair-source';
  page:=public.get_pick_prediction_page(f.league_id);
  SELECT jsonb_agg(jsonb_build_object('id',pick.id,'slot',1,'slotProjectedAt',pick.slot_projected_at,'priced',true,
    'value',700,'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1))) INTO rows
    FROM public.draft_picks pick WHERE pick.id=f.used_pick;
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    private.pick_pricing_inputs(f.league_id)->>'membership',child);
  PERFORM pg_temp.check_rules(result->>'updated'='0','an attached child saves through its shared parent invocation');
  PERFORM pg_temp.check_rules(public.finish_pick_batch_item(child,claimed,0,0,0,0),
    'the parent invocation can finish an attached child exactly once');
  UPDATE private.worker_controls SET paused=true WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'operator pause stops an existing invocation before it attaches another small league');
  UPDATE private.worker_controls SET paused=false,scheduler_level='shed' WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'shed mode also stops additional background pick units');
  PERFORM set_config('request.headers','{}',true);
END;
$$;

DO $$
DECLARE retry_work bigint; alerts integer;
BEGIN
  PERFORM private.ensure_pick_refresh_run('daily','2094-02-03');
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='daily' AND revision='2094-02-03';
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until)
    SELECT 'pick-slot-projections','terminal-coverage',league_id,jsonb_build_object('leagueId',league_id,'day','2094-02-03'),
      'running',1,gen_random_uuid(),now()+interval '5 minutes' FROM scheduling_fixture
    RETURNING id INTO retry_work;
  PERFORM private.work_finish(retry_work,(SELECT lease_token FROM private.work_items WHERE id=retry_work));
  PERFORM pg_temp.check_rules((SELECT completed_at IS NOT NULL FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='2094-02-03'),'terminal queue success, not the pre-finish metrics call, completes coverage');

  PERFORM private.ensure_pick_refresh_run('daily','due-counters');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,due_at)
    SELECT 'pick-slot-projections','due-ready',league_id,jsonb_build_object('leagueId',league_id,'day','due-counters'),'pending',now()-interval '1 hour'
    FROM scheduling_fixture;
  PERFORM pg_temp.check_rules((SELECT overdue=1 FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='due-counters'),'ready work past its due time is overdue');
  UPDATE private.work_items SET due_at=now()+interval '1 hour' WHERE key='due-ready';
  PERFORM pg_temp.check_rules((SELECT overdue=0 FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='due-counters'),'future deferral is not overdue');

  PERFORM private.ensure_pick_refresh_run('source','retry-source');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until)
    SELECT 'pick-predictions','retry-outcome',league_id,jsonb_build_object('leagueId',league_id,'sourceVersion','retry-source'),
      'running',3,gen_random_uuid(),now()+interval '5 minutes' FROM scheduling_fixture
    RETURNING id INTO retry_work;
  PERFORM public.record_pick_work_outcome(retry_work,0,0,0,0,NULL,NULL,'retry fixture failure');
  PERFORM pg_temp.check_rules((SELECT retries=1 AND failed=1 FROM private.pick_refresh_runs
    WHERE path='source' AND revision='retry-source'),'one failed attempt records one retry without recounting earlier attempts');
  PERFORM private.work_finish(retry_work,(SELECT lease_token FROM private.work_items WHERE id=retry_work),'terminal failure');
  PERFORM pg_temp.check_rules((SELECT completed_at IS NULL FROM private.pick_refresh_runs
    WHERE path='source' AND revision='retry-source'),'a dead eligible unit cannot produce complete coverage');

  PERFORM private.ensure_pick_refresh_run('daily','missed-source');
  UPDATE private.pick_refresh_runs SET created_at=now()-interval '21 hours',last_progress_at=now()-interval '21 hours'
    WHERE path='daily' AND revision='missed-source';
  alerts:=public.record_pick_coverage_alerts();
  PERFORM pg_temp.check_rules(alerts>=1 AND EXISTS(SELECT 1 FROM public.sync_runs
    WHERE function_name='pick-coverage-alert' AND error LIKE 'missed-coverage: daily pick refresh missed-source'),
    'missed coverage persists a failed monitoring record without pretending its worker failed');
  UPDATE private.pick_refresh_runs SET created_at=now()-interval '91 days' WHERE path='daily' AND revision='missed-source';
  PERFORM private.retain_pick_refresh_runs(now());
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='missed-source'),'retention also bounds abandoned incomplete coverage records');
END;
$$;

DO $$
DECLARE parent_work bigint; continuation bigint; claimed jsonb;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  UPDATE private.worker_controls SET paused=false,scheduler_level='normal' WHERE id;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL,invocation_key=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions') AND status='running';
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    SELECT 'pick-slot-projections','cpu-counter-parent',league_id,
      jsonb_build_object('leagueId',league_id,'day','cpu-counter'),'running',gen_random_uuid(),now()+interval '5 minutes'
    FROM scheduling_fixture RETURNING id INTO parent_work;
  PERFORM public.record_pick_work_outcome(parent_work,0,0,75,0);
  PERFORM pg_temp.check_rules((SELECT cpu_ms IS NULL FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter'),
    'an unavailable first CPU measurement remains null');
  PERFORM pg_temp.check_rules((SELECT cpu_unavailable=1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter'),
    'an unavailable first CPU measurement increments its explicit counter');
  continuation:=public.continue_pick_history(parent_work,(SELECT used_pick FROM scheduling_fixture));
  claimed:=public.claim_pick_work_batch(parent_work);
  PERFORM pg_temp.check_rules((claimed->>'id')::bigint=continuation,
    'a real history cursor supplies the attached unit for the mixed CPU counter fixture');
  PERFORM pg_temp.check_rules(public.finish_pick_batch_item(continuation,parent_work,1,16,12,7),
    'a positive unit measurement is recorded under its exact parent lease');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter' AND processed=2 AND cpu_ms=7 AND cpu_unavailable=1),
    'unavailable CPU stays out of the total while a later known measurement contributes seven milliseconds');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='cpu-counter' AND cpu_ms=7 AND cpu_unavailable=1),
    'the dashboard does not erase known CPU or present unavailable CPU as a zero measurement');
END;
$$;

SELECT count(*) AS checks_passed FROM rules_checks;
ROLLBACK;
