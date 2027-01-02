BEGIN;
\ir rules-support.sql
\ir hold-dispatcher.sql
-- Start with both stops set, as a local dispatcher can leave them between recipes.
UPDATE private.worker_controls SET paused=true,scheduler_level='paused' WHERE id;
SELECT set_config('request.jwt.claim.role','service_role',true);
-- Indexed admission and completion, bounded history writes, and one shared background lease.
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
  -- trades-actions-values.sql commits a dated publication, and its date would give this undated work another generation.
  UPDATE private.trade_value_sync_state SET content_sha256=f.source,fetched_at=NULL WHERE id;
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
DECLARE f record; page jsonb; rows jsonb; result jsonb; continuation bigint; old_ts timestamptz;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  page:=public.get_pick_prediction_page(f.league_id);
  SELECT jsonb_agg(jsonb_build_object('id',pick.id,'slot',1,'slotProjectedAt',pick.slot_projected_at,'priced',true,
    'value',700,'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1))) INTO rows
    FROM public.draft_picks pick WHERE pick.id=f.used_pick;
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    (page->>'membership'),f.work_id);
  PERFORM pg_temp.check_rules(result->>'updated'='1','one historical page writes its changed real-slot price');
  PERFORM pg_temp.check_rules((SELECT predicted_trade_value=700 AND prediction_source_sha256=f.source
    FROM public.draft_picks WHERE id=f.used_pick),'the history page persists the exact source and tier value');
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    (page->>'membership'),f.work_id);
  PERFORM pg_temp.check_rules(result->>'updated'='0','identical history replay writes nothing');
  -- Simulate the stored timestamp from an earlier committed transaction: an unchanged replay must preserve it.
  PERFORM set_config('pancake.pick_slot_refresh',f.league_id::text,true);
  UPDATE public.draft_picks SET predicted_at=now()-interval '1 day' WHERE id=f.used_pick;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  SELECT predicted_at INTO old_ts FROM public.draft_picks WHERE id=f.used_pick;
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    (page->>'membership'),f.work_id);
  PERFORM pg_temp.check_rules(result->>'updated'='0' AND (SELECT predicted_at=old_ts FROM public.draft_picks WHERE id=f.used_pick),
    'an unchanged history replay in a later transaction preserves its stored timestamp');
  UPDATE private.work_items SET lease_token=gen_random_uuid(),invocation_key='11111111-1111-4111-8111-111111111111'
    WHERE id=f.work_id;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"22222222-2222-4222-8222-222222222222"}',true);
  PERFORM pg_temp.check_rules(NOT private.pick_work_lease_current(f.work_id,f.league_id,true),
    'a reclaimed invocation cannot own the item lease');
  result:=public.save_pick_price_page(f.league_id,jsonb_set(rows,'{0,value}','699'),(page->>'readAt')::timestamptz,f.source,
    (page->>'membership'),f.work_id);
  PERFORM pg_temp.check_rules(result->>'stale'='lease','a running item reclaimed by another invocation rejects the old save');
  PERFORM pg_temp.check_rules((SELECT predicted_trade_value=700 FROM public.draft_picks WHERE id=f.used_pick),
    'a save from an old invocation does not change the stored price');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  continuation:=public.continue_pick_history(f.work_id,f.used_pick);
  PERFORM pg_temp.check_rules(continuation IS NOT NULL,'the current invocation retains its exact history continuation lease');
  PERFORM set_config('request.headers','{}',true);
  PERFORM pg_temp.check_rules(continuation IS NOT NULL AND EXISTS(SELECT 1 FROM private.work_items
    WHERE id=continuation AND payload->>'historyAfter'=f.used_pick::text AND status='pending'
      AND payload->>'sourceVersion'=f.source),
    'a history cursor and its original source become a durable queue unit before its parent succeeds');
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
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.work_items
    WHERE kind='pick-slot-projections' AND league_id=f.league_id
      AND payload->>'leagueId'=f.league_id::text
      AND payload->>'day'=(now() AT TIME ZONE 'America/New_York')::date::text),
    'replayed daily admission never duplicates the running league unit');
  PERFORM pg_temp.check_rules((SELECT scan_complete FROM private.pick_refresh_runs
    WHERE path='daily' AND revision=(now() AT TIME ZONE 'America/New_York')::date::text),
    'a small stable page reaches its durable terminal cursor without an all-league enqueue');
END;
$$;

DO $$
DECLARE f record; scan jsonb; second bigint; completion_work bigint; completion_items integer; token uuid; rev bigint;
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
  SELECT lease_token INTO token FROM private.work_items WHERE id=completion_work;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"44444444-4444-4444-8444-444444444444"}',true);
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(f.source,completion_work),
    'a reclaimed invocation cannot release source completion');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"33333333-3333-4333-8333-333333333333"}',true);
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(f.source,completion_work),
    'a running league unit still blocks the source barrier before its terminal transition');
  PERFORM set_config('request.headers','{}',true);
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(completion_work,f.league_id,rev,0,1,1,NULL::uuid[],(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(f.league_id)));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.work_finish(completion_work,token);
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NOT NULL FROM private.pick_refresh_runs
    WHERE path='source' AND revision=f.source),
    'the terminal transition releases the completed source once its durable per-league coverage is verified');
  SELECT count(*) INTO completion_items FROM private.work_items WHERE kind='pick-source-completion';
  PERFORM pg_temp.check_rules(completion_items=1,'the once-only release enqueues one bounded downstream completion unit');
  PERFORM pg_temp.check_rules(public.complete_pick_prediction_refresh(f.source),
    'duplicate completion remains a safe successful replay');
  PERFORM pg_temp.check_rules((SELECT count(*)=completion_items FROM private.work_items WHERE kind='pick-source-completion'),
    'duplicate completion does not release downstream work twice');
END;
$$;

DO $$
DECLARE f record; claimed bigint; child bigint; pick_claims integer; page jsonb; rows jsonb; result jsonb;
  other_work bigint; claimed_candidate jsonb;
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
  DELETE FROM private.work_items;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','fair-parent',f.league_id,jsonb_build_object('leagueId',f.league_id,'day','2093-01-01'),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO claimed;
  INSERT INTO private.work_items(kind,key,league_id,payload)
    VALUES('pick-predictions','fair-source',f.league_id,jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source)),
    ('pick-predictions','fair-next-one',f.league_id,jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source,'detail','next one')),
    ('pick-predictions','fair-next-two',f.league_id,jsonb_build_object('leagueId',f.league_id,'sourceVersion',f.source,'detail','next two'));
  UPDATE private.work_kinds SET last_claimed_at=CASE WHEN kind='pick-predictions' THEN now()-interval '1 hour' ELSE now() END
    WHERE kind IN ('pick-predictions','pick-slot-projections');
  UPDATE private.work_items SET invocation_key='11111111-1111-4111-8111-111111111111' WHERE id=claimed;
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  UPDATE private.worker_controls SET paused=false WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'a scheduler pause still blocks attachment after the operator resumes work');
  UPDATE private.worker_controls SET scheduler_level='normal' WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed)->>'kind'='pick-predictions',
    'an attached small-league batch uses the same cross-path fairness as scheduler admission');
  SELECT id INTO child FROM private.work_items WHERE key IN ('fair-source','fair-next-one','fair-next-two')
    AND status='running' AND id<>claimed LIMIT 1;
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.work_items attached
    WHERE attached.id=child AND attached.invocation_key IS NULL
      AND attached.lease_token=(SELECT lease_token FROM private.work_items WHERE id=claimed)),
    'an attached unit shares the parent lease without duplicating its unique invocation key');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"22222222-2222-4222-8222-222222222222"}',true);
  PERFORM pg_temp.check_rules(NOT private.pick_work_lease_current(child,f.league_id,true),
    'a reclaimed invocation cannot own an attached child lease');
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'an invocation without the parent lease cannot attach to its reclaimed unit');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"11111111-1111-4111-8111-111111111111"}',true);
  -- A wrong-kind parent cannot attach even with an eligible candidate waiting.
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('notification-scan','wrong-parent',f.league_id,'{}'::jsonb,'running',gen_random_uuid(),now()+interval '5 minutes')
    RETURNING id INTO other_work;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(other_work) IS NULL,
    'a non-pick parent cannot attach a small league even when one is due');
  page:=public.get_pick_prediction_page(f.league_id);
  SELECT jsonb_agg(jsonb_build_object('id',pick.id,'slot',1,'slotProjectedAt',pick.slot_projected_at,'priced',true,
    'value',650,'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1))) INTO rows
    FROM public.draft_picks pick WHERE pick.id=f.used_pick;
  result:=public.save_pick_price_page(f.league_id,rows,(page->>'readAt')::timestamptz,f.source,
    (page->>'membership'),child);
  PERFORM pg_temp.check_rules(result->>'updated'='1','an attached child saves through its shared parent invocation');
  PERFORM pg_temp.check_rules(public.finish_pick_batch_item(child,claimed,0,0,0,0),
    'the parent invocation can finish an attached child exactly once');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL,invocation_key=NULL WHERE id=other_work;
  -- Positive control: a due small league attaches under normal operation.
  claimed_candidate:=public.claim_pick_work_batch(claimed);
  PERFORM pg_temp.check_rules(claimed_candidate IS NOT NULL AND claimed_candidate->>'id' IS NOT NULL,
    'a due small league attaches under normal operation');
  PERFORM pg_temp.check_rules(public.finish_pick_batch_item((claimed_candidate->>'id')::bigint,claimed,0,0,0,0),
    'the positive-control child finishes under the parent lease');
  UPDATE private.worker_controls SET paused=true WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'operator pause stops an existing invocation before it attaches another small league');
  UPDATE private.worker_controls SET paused=false,scheduler_level='shed' WHERE id;
  PERFORM pg_temp.check_rules(public.claim_pick_work_batch(claimed) IS NULL,
    'shed mode also stops additional background pick units');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.work_items WHERE status IN ('pending','failed')
    AND key LIKE 'fair-next-%'),'paused and shed checks still have an eligible remaining candidate');
  UPDATE private.worker_controls SET scheduler_level='normal' WHERE id;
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
  UPDATE private.trade_value_sync_state SET content_sha256='retry-source' WHERE id;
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
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='missed-source' AND completed_at IS NULL),
    'retention protects an unresolved incomplete coverage record instead of aging it out');
  UPDATE private.pick_refresh_runs SET completed_at=now()-interval '91 days'
    WHERE path='daily' AND revision='missed-source';
  PERFORM private.retain_pick_refresh_runs(now());
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='missed-source'),
    'retention removes a completed run after 90 days');
END;
$$;

DO $$
DECLARE parent_work bigint; continuation bigint; claimed jsonb; alerts integer;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  UPDATE private.worker_controls SET paused=false,scheduler_level='normal' WHERE id;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL,invocation_key=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions') AND status='running';
  DELETE FROM private.work_items WHERE kind='pick-predictions' AND status IN ('pending','failed');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,pick_saved)
    SELECT 'pick-slot-projections','cpu-counter-parent',league_id,
      jsonb_build_object('leagueId',league_id,'day','cpu-counter'),'running',gen_random_uuid(),now()+interval '5 minutes',true
    FROM scheduling_fixture RETURNING id INTO parent_work;
  PERFORM public.record_pick_work_outcome(parent_work,1,16,75,0,NULL,NULL,NULL,1,true);
  PERFORM pg_temp.check_rules((SELECT cpu_ms IS NULL FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter'),
    'an unavailable first CPU measurement remains null');
  PERFORM pg_temp.check_rules((SELECT cpu_unavailable=1 AND picks_changed=1 AND priced=1 AND processed=0
    FROM private.pick_refresh_runs WHERE path='daily' AND revision='cpu-counter'),
    'a continued stage commits its changes once while recording unavailable CPU');
  continuation:=public.continue_pick_history(parent_work,(SELECT used_pick FROM scheduling_fixture));
  claimed:=public.claim_pick_work_batch(parent_work);
  PERFORM pg_temp.check_rules((claimed->>'id')::bigint=continuation,
    'a real history cursor supplies the attached unit for the mixed CPU counter fixture');
  PERFORM pg_temp.check_rules(public.finish_pick_batch_item(continuation,parent_work,0,8,12,7),
    'a positive unit measurement is recorded under its exact parent lease');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter' AND processed=1 AND cpu_ms=7 AND cpu_unavailable=1),
    'a no-op final page does not inflate coverage while a later known measurement contributes seven milliseconds');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='cpu-counter' AND cpu_ms=7 AND cpu_unavailable=1),
    'the dashboard does not erase known CPU or present unavailable CPU as a zero measurement');
  PERFORM pg_temp.check_rules((SELECT processed=1 AND stages=2 AND unchanged=0 AND picks_changed=1 AND priced=1
    FROM private.pick_refresh_runs WHERE path='daily' AND revision='cpu-counter'),
    'committed stage totals aggregate once per league revision and a no-op final page leaves them intact');
  -- Duplicate delivery of the same attempt changes nothing.
  PERFORM public.record_pick_work_outcome(parent_work,1,16,75,0,NULL,NULL,NULL,1,true);
  PERFORM pg_temp.check_rules((SELECT processed=1 AND stages=2 AND picks_changed=1 AND priced=1 FROM private.pick_refresh_runs
    WHERE path='daily' AND revision='cpu-counter'),
    'duplicate outcome delivery for one attempt does not increment league or stage totals');

  -- Independent alert evaluation sees stalled, absent and unsupported coverage.
  PERFORM private.ensure_pick_refresh_run('daily','stalled-progress');
  UPDATE private.pick_refresh_runs SET created_at=now()-interval '2 hours',last_progress_at=now()-interval '2 hours'
    WHERE path='daily' AND revision='stalled-progress';
  PERFORM pg_temp.check_rules((SELECT alert='stalled-coverage' FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='stalled-progress'),'a quiet incomplete run reports stalled coverage');
  UPDATE private.trade_value_sync_state SET content_sha256='unsupported-source' WHERE id;
  PERFORM private.ensure_pick_refresh_run('source','unsupported-source');
  UPDATE private.pick_refresh_runs SET scan_complete=true,unsupported=1,created_at=now(),last_progress_at=now()
    WHERE path='source' AND revision='unsupported-source';
  PERFORM pg_temp.check_rules((SELECT alert='unsupported-coverage' FROM public.pick_refresh_dashboard()
    WHERE path='source' AND revision='unsupported-source'),'a completed unsupported source reports its coverage gap');
  alerts:=public.record_pick_coverage_alerts();
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.sync_runs WHERE function_name='pick-coverage-alert'
    AND (error LIKE 'stalled-coverage: daily pick refresh stalled-progress'
      OR error LIKE 'unsupported-coverage: source pick refresh unsupported-source')),
    'independent alert recording persists stalled and unsupported coverage');
  PERFORM private.ensure_pick_refresh_run('daily','finished-history');
  PERFORM private.ensure_pick_refresh_run('daily','finished-exhausted');
  UPDATE private.pick_refresh_runs SET completed_at=now(),
    alert_state=CASE WHEN revision='finished-exhausted' THEN 'coordinator-exhausted' END
    WHERE path='daily' AND revision IN ('finished-history','finished-exhausted');
  PERFORM pg_temp.check_rules((SELECT array_agg(revision)=ARRAY['finished-exhausted'] FROM public.pick_refresh_dashboard(true)
    WHERE revision IN ('finished-history','finished-exhausted')),
    'alert evaluation skips finished history but keeps an exhausted run that has not alerted');
  PERFORM pg_temp.check_rules(public.record_pick_coverage_alerts()=1,'a finished exhausted run alerts once');
  -- An absent daily run raises its alert once for that day.
  PERFORM pg_temp.check_rules(public.record_pick_coverage_alerts('2095-07-02 08:30:00+00'::timestamptz)=0,
    'absent coverage waits for the real five-hour Eastern cadence instead of alerting two hours early');
  alerts:=public.record_pick_coverage_alerts('2095-07-02 09:00:00+00'::timestamptz);
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.sync_runs WHERE function_name='pick-coverage-alert'
    AND error='absent-coverage: daily pick refresh 2095-07-02'),
    'a missed daily coordinator still raises an absent-coverage alert at its real cadence boundary');
  PERFORM pg_temp.check_rules(public.record_pick_coverage_alerts('2095-07-02 09:05:00+00'::timestamptz)=0,
    'absent coverage alerts once instead of repeating every minute');
END;
$$;

DO $$
DECLARE f record; first_day_run text:='2093-01-02'; coordinator bigint; queued integer;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  DELETE FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions');
  PERFORM private.ensure_pick_refresh_run('daily',first_day_run);
  PERFORM private.enqueue_cadenced_work('2093-01-02 05:00 America/New_York'::timestamptz);
  SELECT id INTO coordinator FROM private.work_items
    WHERE kind='pick-slot-projections' AND league_id IS NULL AND key=first_day_run;
  PERFORM pg_temp.check_rules(coordinator IS NOT NULL AND (SELECT payload->>'day'=first_day_run FROM private.work_items WHERE id=coordinator),
    'a real cadenced root carries its scheduled day in the payload');
  UPDATE private.work_items SET status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
    WHERE id=coordinator;
  queued:=public.enqueue_pick_slot_projections();
  PERFORM pg_temp.check_rules(queued>=1 AND EXISTS(SELECT 1 FROM private.work_items
    WHERE kind='pick-slot-projections' AND league_id=f.league_id AND payload->>'day'=first_day_run),
    'a daily scan crossing midnight resumes its queued day instead of restarting today');
  PERFORM pg_temp.check_rules((SELECT scan_complete AND cursor IS NOT NULL FROM private.pick_refresh_runs
    WHERE path='daily' AND revision=first_day_run),
    'the resumed day advances its own durable cursor');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items
    WHERE kind='pick-slot-projections' AND league_id=f.league_id
      AND payload->>'day'=(now() AT TIME ZONE 'America/New_York')::date::text AND status='pending'),
    'the rollover call never admits leagues under the new day');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE kind='pick-slot-projections';
END;
$$;

DO $$
DECLARE f record; scan jsonb; unit bigint; token uuid; old_unit bigint; run_generation text; rev bigint;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions');
  DELETE FROM private.work_items WHERE kind IN ('pick-source-completion','pick-predictions');
  UPDATE public.draft_picks SET predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,
    prediction_details=NULL,prediction_version=NULL,prediction_source_sha256=NULL WHERE id=f.used_pick;
  UPDATE private.trade_value_sync_state SET content_sha256='gen-A',fetched_at='2095-01-01 00:00:00+00' WHERE id;
  scan:=public.enqueue_pick_prediction_refresh('gen-A');
  SELECT run.generation INTO run_generation FROM private.pick_refresh_runs run WHERE path='source' AND revision='gen-A';
  PERFORM pg_temp.check_rules(run_generation IS NOT NULL AND run_generation<>'','a source scan records its publication generation');
  SELECT id INTO unit FROM private.work_items WHERE kind='pick-predictions' AND payload->>'sourceVersion'='gen-A' ORDER BY id LIMIT 1;
  PERFORM pg_temp.check_rules((SELECT payload->>'generation'=run_generation FROM private.work_items WHERE id=unit),
    'source units carry their publication generation');
  UPDATE public.draft_picks SET prediction_source_sha256='gen-A' WHERE id=f.used_pick;
  UPDATE private.work_items SET status='running',attempts=1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE id=unit;
  SELECT lease_token INTO token FROM private.work_items WHERE id=unit;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(unit,f.league_id,rev,0,1,1,NULL::uuid[],(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(f.league_id)));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.work_finish(unit,token);
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NOT NULL FROM private.pick_refresh_runs WHERE path='source' AND revision='gen-A'),
    'the first publication generation releases its barrier');
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='pick-predictions' AND payload->>'sourceVersion'='gen-A';

  UPDATE private.trade_value_sync_state SET content_sha256='gen-B',fetched_at='2095-01-02 00:00:00+00' WHERE id;
  scan:=public.enqueue_pick_prediction_refresh('gen-B');
  SELECT id INTO unit FROM private.work_items WHERE kind='pick-predictions' AND payload->>'sourceVersion'='gen-B' ORDER BY id LIMIT 1;
  UPDATE public.draft_picks SET prediction_source_sha256='gen-B' WHERE id=f.used_pick;
  UPDATE private.work_items SET status='running',attempts=1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE id=unit;
  SELECT lease_token INTO token FROM private.work_items WHERE id=unit;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(unit,f.league_id,rev,0,1,1,NULL::uuid[],(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(f.league_id)));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.work_finish(unit,token);
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='pick-predictions' AND payload->>'sourceVersion'='gen-B';

  -- Republishing A on a later day is a new generation, not duplicate delivery.
  INSERT INTO private.work_items(kind,key,league_id,payload,status)
    SELECT 'pick-predictions','old-generation-open',sf.league_id,
      jsonb_build_object('leagueId',sf.league_id,'sourceVersion','gen-A','generation',run_generation),'pending' FROM scheduling_fixture sf
    RETURNING id INTO old_unit;
  UPDATE private.trade_value_sync_state SET content_sha256='gen-A',fetched_at='2095-01-03 00:00:00+00' WHERE id;
  scan:=public.enqueue_pick_prediction_refresh('gen-A');
  PERFORM pg_temp.check_rules((scan->>'scanComplete')::boolean AND (scan->>'queued')::integer>0,
    'republishing an earlier digest creates a new scan instead of reusing its completed previous generation');
  PERFORM pg_temp.check_rules((SELECT run.generation IS DISTINCT FROM run_generation AND run.rearmed_at IS NULL
    FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision='gen-A'),
    'the republished scan starts with fresh generation state');
  PERFORM pg_temp.check_rules((SELECT status='dead' FROM private.work_items WHERE id=old_unit),
    'superseded-generation units are retired instead of running against a newer publication');
  PERFORM pg_temp.check_rules((SELECT count(*)=0 FROM private.pick_refresh_league_progress
    WHERE path='source' AND revision='gen-A' AND generation=run_generation),
    'old-generation coverage evidence is removed when its generation is superseded');
END;
$$;

DO $$
DECLARE f record; first_work bigint; second_work bigint; token_one uuid; token_two uuid; releases bigint; run_generation text;
  rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM scheduling_fixture;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions','pick-source-completion','trade-estimate');
  DELETE FROM private.work_items WHERE kind IN ('pick-source-completion','pick-predictions','trade-estimate');
  DELETE FROM private.pick_refresh_league_progress;
  DELETE FROM private.pick_refresh_runs WHERE path='source' AND revision='pair-source';
  UPDATE private.trade_value_sync_state SET content_sha256='pair-source',fetched_at='2095-02-01 00:00:00+00' WHERE id;
  UPDATE public.draft_picks SET prediction_source_sha256='pair-source' WHERE id=f.used_pick;
  PERFORM private.start_pick_source_run('pair-source');
  SELECT run.generation INTO run_generation FROM private.pick_refresh_runs run WHERE path='source' AND revision='pair-source';
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision='pair-source';
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-predictions','pair-parent',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'sourceVersion','pair-source','generation',run_generation,'unit','parent'),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO first_work;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-predictions','pair-child',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'sourceVersion','pair-source','generation',run_generation,'unit','child'),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO second_work;
  SELECT lease_token INTO token_one FROM private.work_items WHERE id=first_work;
  SELECT lease_token INTO token_two FROM private.work_items WHERE id=second_work;
  -- The first finisher records priced evidence through the guarded save accounting helper and outcome but its sibling is still open,
  -- so no release happens yet.
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(first_work,f.league_id,rev,0,1,1,NULL::uuid[],(SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),'')) FROM public.get_dynasty_pick_values(f.league_id)));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.record_pick_work_outcome(first_work,0,0,10,5,NULL,NULL,NULL,1,false);
  PERFORM private.work_finish(first_work,token_one);
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NULL FROM private.pick_refresh_runs WHERE path='source' AND revision='pair-source'),
    'a finished parent cannot release a source while its final child is still running');
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
    AND revision='pair-source' AND generation=run_generation AND league_id=f.league_id AND decision='priced'),
    'the finished league records durable priced coverage evidence');
  PERFORM private.record_pick_work_outcome(second_work,0,0,10,5,NULL,NULL,NULL,0,false);
  PERFORM private.work_finish(second_work,token_two);
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NOT NULL FROM private.pick_refresh_runs WHERE path='source' AND revision='pair-source'),
    'the terminal child transition releases the source exactly once');
  SELECT count(*) INTO releases FROM private.work_items WHERE kind='pick-source-completion' AND payload->>'sourceVersion'='pair-source';
  PERFORM pg_temp.check_rules(releases=1,'the parent-child completion race enqueues one downstream completion');
  -- Eligibility changes invalidate that league's coverage evidence.
  UPDATE public.draft_picks SET current_owner_id=f.member_ids[2] WHERE id=f.used_pick;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
    AND revision='pair-source' AND league_id=f.league_id AND decision IS NOT NULL),
    'eligibility changes invalidate stored coverage evidence');
  -- Finishing an eligible league without committed save evidence stays unresolved rather than pricing itself.
  DELETE FROM private.work_items WHERE kind IN ('pick-source-completion','trade-estimate');
  DELETE FROM private.pick_refresh_runs WHERE path='source' AND revision='missing-save';
  UPDATE private.trade_value_sync_state SET content_sha256='missing-save',fetched_at='2095-02-02 00:00:00+00' WHERE id;
  UPDATE public.draft_picks SET prediction_source_sha256='missing-save' WHERE id=f.used_pick;
  PERFORM private.start_pick_source_run('missing-save');
  SELECT run.generation INTO run_generation FROM private.pick_refresh_runs run WHERE path='source' AND revision='missing-save';
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision='missing-save';
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-predictions','missing-save-leaf',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'sourceVersion','missing-save','generation',run_generation),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO first_work;
  SELECT lease_token INTO token_one FROM private.work_items WHERE id=first_work;
  PERFORM private.work_finish(first_work,token_one);
  PERFORM pg_temp.check_rules((SELECT decision='unresolved' FROM private.pick_refresh_league_progress
    WHERE path='source' AND revision='missing-save' AND generation=run_generation AND league_id=f.league_id)
    AND (SELECT rearmed_at IS NULL FROM private.pick_refresh_runs WHERE path='source' AND revision='missing-save'),
    'a completed unit without committed save evidence stays unresolved and does not release');
  -- An unsupported unit leaves unresolved coverage that blocks release instead of succeeding silently.
  DELETE FROM private.work_items WHERE kind IN ('pick-source-completion','trade-estimate');
  DELETE FROM private.pick_refresh_runs WHERE path='source' AND revision='unsupported-gap';
  UPDATE private.trade_value_sync_state SET content_sha256='unsupported-gap',fetched_at='2095-03-01 00:00:00+00' WHERE id;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used)
    SELECT gen_random_uuid(),sf.league_id,2093,3,sf.member_ids[1],sf.member_ids[1],false FROM scheduling_fixture sf LIMIT 1;
  PERFORM private.start_pick_source_run('unsupported-gap');
  SELECT run.generation INTO run_generation FROM private.pick_refresh_runs run WHERE path='source' AND revision='unsupported-gap';
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision='unsupported-gap';
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    SELECT 'pick-predictions','unsupported-leaf',sf.league_id,
      jsonb_build_object('leagueId',sf.league_id,'sourceVersion','unsupported-gap','generation',run_generation),
      'running',gen_random_uuid(),now()+interval '5 minutes' FROM scheduling_fixture sf RETURNING id INTO first_work;
  UPDATE private.work_items SET pick_unsupported=true WHERE id=first_work;
  SELECT lease_token INTO token_one FROM private.work_items WHERE id=first_work;
  PERFORM private.work_finish(first_work,token_one);
  PERFORM pg_temp.check_rules((SELECT decision='unresolved' FROM private.pick_refresh_league_progress
    WHERE path='source' AND revision='unsupported-gap' AND generation=run_generation AND league_id=f.league_id),
    'a league whose eligible picks remain unpriced records unresolved evidence');
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NULL FROM private.pick_refresh_runs
    WHERE path='source' AND revision='unsupported-gap'),'unresolved evidence blocks the source barrier');
END;
$$;

DO $$
DECLARE f record; g record; pick_g uuid; draft_g uuid; gen text; rev_f_before bigint; rev_g_before bigint;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  SELECT * INTO g FROM pg_temp.rules_fixture(2,2093);
  UPDATE private.trade_value_sync_state SET content_sha256='scope-check' WHERE id;
  gen:=private.pick_source_generation();
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('source','scope-check',gen,true)
    ON CONFLICT(path,revision) DO UPDATE SET generation=EXCLUDED.generation,scan_complete=true
    RETURNING generation INTO gen;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
    VALUES(gen_random_uuid(),g.league_id,2093,1,g.member_ids[1],g.member_ids[1]) RETURNING id INTO pick_g;
  INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock,rounds)
    VALUES(gen_random_uuid(),g.league_id,g.season_id,'snake','completed',false,2) RETURNING id INTO draft_g;
  SELECT revision INTO rev_f_before FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  SELECT revision INTO rev_g_before FROM private.pick_refresh_league_revisions WHERE league_id=g.league_id;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,decision,eligibility,eligibility_revision,verified_at)
    VALUES('source','scope-check',gen,f.league_id,'priced','0',0,now()),
      ('source','scope-check',gen,g.league_id,'priced','0',0,now());
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
    VALUES(draft_g,1,1,1,g.member_ids[1],pick_g);
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=f.league_id)
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=g.league_id AND decision IS NOT NULL),
    'a slot insert invalidates only the affected league through its draft pick');
  PERFORM pg_temp.check_rules((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id)
    IS NOT DISTINCT FROM rev_f_before
    AND (SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=g.league_id)>COALESCE(rev_g_before,0),
    'a slot insert advances only the affected league revision');
  UPDATE private.pick_refresh_league_progress SET decision='priced',eligibility='0',eligibility_revision=0,verified_at=now()
    WHERE path='source' AND revision='scope-check' AND generation=gen AND league_id=g.league_id;
  UPDATE public.snake_draft_picks SET pick_in_round=2 WHERE draft_id=draft_g;
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=f.league_id)
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=g.league_id AND decision IS NOT NULL),
    'a slot update invalidates only the affected league through its draft pick');
  UPDATE private.pick_refresh_league_progress SET decision='priced',eligibility='0',eligibility_revision=0,verified_at=now()
    WHERE path='source' AND revision='scope-check' AND generation=gen AND league_id=g.league_id;
  DELETE FROM public.snake_draft_picks WHERE draft_id=draft_g;
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=f.league_id)
    AND NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=g.league_id AND decision IS NOT NULL),
    'a slot delete invalidates only the affected league through its draft pick');
  -- Real versus mock draft eligibility changes also invalidate the league's evidence.
  UPDATE private.pick_refresh_league_progress SET decision='priced',eligibility='0',eligibility_revision=0,verified_at=now()
    WHERE path='source' AND revision='scope-check' AND generation=gen AND league_id=g.league_id;
  UPDATE public.drafts SET is_mock=true WHERE id=draft_g;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress WHERE path='source'
      AND revision='scope-check' AND league_id=g.league_id AND decision IS NOT NULL),
    'changing real versus mock draft eligibility invalidates that league evidence');
END;
$$;

DO $$
DECLARE f record; rows jsonb; picks jsonb; t1 timestamptz:=now()-interval '10 minutes';
  t2 timestamptz:=now()-interval '8 minutes'; t3 timestamptz:=now()-interval '6 minutes';
  source_a text; v_generation text; root record;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  DELETE FROM private.work_items WHERE kind IN ('pick-predictions','pick-source-completion');
  UPDATE private.trade_value_sync_state SET fetched_at=NULL,content_sha256=NULL WHERE id;
  SELECT jsonb_agg(jsonb_build_object('source_id','publisher-'||i,'name','Publisher '||i,'team','BOS',
    'positions',jsonb_build_array('PG'),'rank',i,'value',10,'player_id',NULL,'reason','synthetic','candidate_ids','[]'::jsonb))
    INTO rows FROM generate_series(1,450) i;
  SELECT jsonb_agg(jsonb_build_object('year',year,'round',round,'tier',tier,'value',10)) INTO picks
    FROM generate_series(2027,2029) year CROSS JOIN generate_series(1,2) round CROSS JOIN unnest(ARRAY['early','mid','late']) tier;
  PERFORM public.publish_trade_values(rows,picks,'publisher-A',t1,'json');
  PERFORM public.publish_trade_values(rows,picks,'publisher-B',t2,'json');
  PERFORM public.publish_trade_values(rows,picks,'publisher-A',t3,'json');
  source_a:=encode(extensions.digest('publisher-A','sha256'),'hex');
  v_generation:=to_char(t3 AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS');
  SELECT * INTO root FROM private.work_items WHERE kind='pick-predictions' AND league_id IS NULL
    AND payload->>'sourceVersion'=source_a ORDER BY id DESC LIMIT 1;
  PERFORM pg_temp.check_rules(root.payload->>'generation'=v_generation AND root.key='source:'||source_a||':'||v_generation||':root',
    'the real publisher keys and carries the new publication generation for a same-day A-B-A republish');
  PERFORM pg_temp.check_rules((SELECT run.generation=v_generation AND run.rearmed_at IS NULL
    FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=source_a),
    'republishing an earlier digest same day starts its own fresh generation instead of deduplicating');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='pick-predictions'
      AND league_id IS NULL AND status IN ('pending','running','failed')
      AND payload->>'sourceVersion'<>source_a),
    'superseded same-day coordinator roots are retired while the current publication stays runnable');
END;
$$;

DO $$
DECLARE f record; stale jsonb; queued integer;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  UPDATE private.trade_value_sync_state SET content_sha256='trade-current',fetched_at='2095-05-01 00:00:00+00' WHERE id;
  stale:=public.view_refresh_work(NULL,NULL,jsonb_build_object('operation','queue-trades','seasonId',f.season_id,
    'version',1,'modelVersion','test-model','sourceVersion','trade-current','generation','wrong-generation'));
  PERFORM pg_temp.check_rules(stale->>'stale'='true' AND (stale->>'queued')::integer=0,
    'the trade worker rejects an obsolete publication generation before queueing any trade');
  UPDATE private.trade_value_sync_state SET content_sha256='trade-current',fetched_at='2095-05-02 00:00:00+00' WHERE id;
  stale:=public.view_refresh_work(NULL,NULL,jsonb_build_object('operation','queue-trades','seasonId',f.season_id,
    'version',1,'modelVersion','test-model','sourceVersion','trade-current',
    'generation',to_char('2095-05-02 00:00:00+00'::timestamptz AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS')));
  PERFORM pg_temp.check_rules(COALESCE((stale->>'stale')::boolean,false)=false,
    'the trade worker accepts the current publication generation');
END;
$$;

DO $$
DECLARE f record; i integer;
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  DELETE FROM private.pick_refresh_runs WHERE path='daily' AND revision='threshold-day';
  DELETE FROM private.pick_refresh_runs WHERE path='daily' AND revision=(now() AT TIME ZONE 'America/New_York')::date::text;
  PERFORM private.ensure_pick_refresh_run('daily','threshold-day');
  FOR i IN 1..32 LOOP
    INSERT INTO private.work_items(kind,key,league_id,payload,status)
      VALUES('pick-slot-projections','threshold-unit-'||i,f.league_id,
        jsonb_build_object('leagueId',f.league_id,'day','threshold-day','i',i),'pending');
  END LOOP;
  PERFORM pg_temp.check_rules((SELECT alert='approaching-limit' FROM public.pick_refresh_dashboard()
    WHERE path='daily' AND revision='threshold-day'),
    'approaching-limit alerts at the real 32-unit path window');
  DELETE FROM private.work_items WHERE kind='pick-slot-projections' AND key LIKE 'threshold-unit-%';
  DELETE FROM private.pick_refresh_runs WHERE path='daily' AND revision='threshold-day';
END;
$$;

DO $$
DECLARE root_id bigint; token uuid:=gen_random_uuid();
BEGIN
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,invocation_key)
    VALUES('pick-predictions','legacy-root-fence',NULL,
      jsonb_build_object('sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id)),
      'running',token,now()+interval '5 minutes','44444444-4444-4444-8444-444444444444') RETURNING id INTO root_id;
  PERFORM set_config('request.headers','{}',true);
  PERFORM pg_temp.check_rules(NOT private.pick_work_lease_current(root_id),
    'a legacy generation-less coordinator root is not valid without its own invocation fence');
  PERFORM set_config('request.headers','{"x-pancake-work-key":"44444444-4444-4444-8444-444444444444"}',true);
  PERFORM pg_temp.check_rules(private.pick_work_lease_current(root_id),
    'a legacy root stays valid through its own matching invocation while its source is current');
  PERFORM set_config('request.headers','{}',true);
  DELETE FROM private.work_items WHERE id=root_id;
END;
$$;

DO $$
DECLARE rec record; page jsonb; ids uuid[]; eligible uuid[]; collected uuid[]:=ARRAY[]::uuid[]; pages integer:=0;
  before_count integer;
BEGIN
  FOR i IN 1..3 LOOP
    SELECT * INTO rec FROM pg_temp.rules_fixture(2,2093);
    INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
      VALUES(gen_random_uuid(),rec.league_id,2093,1,rec.member_ids[1],rec.member_ids[1]);
  END LOOP;
  SELECT array_agg(league.id ORDER BY league.id) INTO eligible FROM public.leagues league
    WHERE league.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
      AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used);
  PERFORM pg_temp.check_rules(cardinality(eligible)>=4,'rotation fixture has at least four eligible leagues');
  PERFORM private.ensure_pick_refresh_run('daily','rotation-test');
  INSERT INTO private.pick_refresh_scan_cursors(path,cursor) VALUES('daily',eligible[2])
    ON CONFLICT(path) DO UPDATE SET cursor=EXCLUDED.cursor;
  before_count:=cardinality(eligible);
  LOOP
    page:=private.pick_refresh_next_page('daily','rotation-test','',2);
    collected:=collected||ARRAY(SELECT jsonb_array_elements_text(page->'ids'))::uuid[];
    pages:=pages+1;
    EXIT WHEN NOT (page->>'more')::boolean OR pages>100;
  END LOOP;
  PERFORM pg_temp.check_rules(cardinality(collected)=before_count
    AND (SELECT count(DISTINCT id)=before_count FROM unnest(collected) id)
    AND NOT EXISTS(SELECT 1 FROM unnest(eligible) id WHERE id<>ALL(collected)),
    'rotated pages visit every eligible league exactly once across the wrap boundary');
END;
$$;


DO $$
DECLARE f record; gap uuid:='20000000-0000-4000-8000-0000000000b1'; cursor uuid:='10000000-0000-4000-8000-000000000001';
  digest text; rev bigint; leaf bigint; token uuid:=gen_random_uuid(); history_work bigint; day text:='2093-04-01';
BEGIN
  PERFORM set_config('request.headers','{}',true);
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  SELECT * INTO f FROM scheduling_fixture;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at,
    predicted_trade_value,predicted_at,prediction_source_sha256,prediction_version)
    VALUES(gap,f.league_id,2081,1,f.member_ids[1],f.member_ids[1],true,now(),700,now(),'scheduler-source','slot-sim-v1');
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
    FROM public.get_dynasty_pick_values(f.league_id) INTO digest;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,band_basis,
    priced_revision_min,priced_revision_max,stage,stage_cursor)
    VALUES('daily',day,'',f.league_id,true,digest,rev,rev,'history',cursor);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r30-cleanup-leaf',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',token,now()+interval '5 minutes') RETURNING id INTO leaf;
  INSERT INTO private.work_items(kind,key,league_id,payload,status)
    VALUES('pick-slot-projections','r30-history-next',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'historyStage','history','historyAfter',cursor::text),'pending')
    RETURNING id INTO history_work;
  PERFORM private.work_finish(leaf,token);
  PERFORM pg_temp.check_rules((SELECT status='pending' FROM private.work_items WHERE id=history_work)
    AND (SELECT band_basis=digest AND stage='history' FROM private.pick_refresh_league_progress
      WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id),
    'a live history successor covering the remaining removed slot keeps daily progress running');
END;
$$;

DO $$
DECLARE f record; gap uuid:='20000000-0000-4000-8000-0000000000b1'; day text:='2093-04-02'; root bigint;
  root_token uuid:=gen_random_uuid();
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM scheduling_fixture;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_started,cursor,scan_complete)
    VALUES('daily',day,'',true,'ffffffff-ffff-ffff-ffff-ffffffffffff',false);
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    VALUES('daily',day,'',f.league_id,true);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections',day,NULL,jsonb_build_object('day',day,'coordinator',true),
      'running',root_token,now()+interval '5 minutes') RETURNING id INTO root;
  PERFORM public.enqueue_pick_slot_projections();
  PERFORM pg_temp.check_rules((SELECT scan_complete AND completed_at IS NULL FROM private.pick_refresh_runs
      WHERE path='daily' AND revision=day)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.payload->>'day'=day
      AND item.key LIKE day||':recover:'||f.league_id::text||':%' AND item.status='pending'),
    'final daily admission cannot close on uncleaned removed slots and keeps bounded recovery runnable');
END;
$$;

DO $$
DECLARE f record; day text:='2093-04-03'; cursor uuid:='30000000-0000-4000-8000-000000000001';
  current_work bigint; current_token uuid:=gen_random_uuid(); completed_work bigint; returned bigint; rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at,prediction_source_sha256)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now(),
      (SELECT content_sha256 FROM private.trade_value_sync_state WHERE id));
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,source_version,league_id,scanned,stage,stage_cursor,
    saved,decision,validated,priced_revision_min,priced_revision_max,band_basis)
    VALUES('daily',day,'',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),f.league_id,true,'history',cursor,true,'priced',1,rev,rev,
      private.pick_band_digest(f.league_id));
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r30-current-replay',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',current_token,now()+interval '5 minutes')
    RETURNING id INTO current_work;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,completed_at)
    VALUES('pick-slot-projections','r30-history-completed',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'historyStage','history','historyAfter',cursor::text,
        'historyRetries',7),'succeeded',now())
    RETURNING id INTO completed_work;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',2);
  PERFORM pg_temp.check_rules(returned IS NULL
    AND (SELECT (payload->>'historyRetries')::int=7 FROM private.work_items WHERE id=completed_work)
    AND (SELECT count(*)=2 FROM private.work_items WHERE kind='pick-slot-projections' AND league_id=f.league_id
      AND payload->>'day'=day),
    'a replayed current yield recognizes the completed history descendant without reporting continued work or spending retries');
END;
$$;

DO $$
DECLARE f record; day text:='2093-04-05'; predecessor bigint; completed bigint;
  predecessor_token uuid:=gen_random_uuid(); returned bigint; rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at,prediction_source_sha256)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now(),
      (SELECT content_sha256 FROM private.trade_value_sync_state WHERE id));
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,source_version,league_id,scanned,stage,stage_cursor,terminal_state,
    saved,decision,validated,priced_revision_min,priced_revision_max,band_basis)
    VALUES('daily',day,'',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),f.league_id,true,'history',NULL,'processed',true,'priced',1,rev,rev,
      private.pick_band_digest(f.league_id));
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r31-current-retry',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'historyStage','current','historyRetries',1),
      'running',predecessor_token,now()+interval '5 minutes') RETURNING id INTO predecessor;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,completed_at)
    VALUES('pick-slot-projections','r31-first-history',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'historyStage','history','fromWorkId',predecessor::text,
        'historyRetries',0),'succeeded',now()) RETURNING id INTO completed;
  returned:=public.continue_pick_history(predecessor,NULL,NULL,'current',1);
  PERFORM pg_temp.check_rules(returned IS NULL
    AND (SELECT count(*)=2 FROM private.work_items WHERE kind='pick-slot-projections' AND league_id=f.league_id
      AND payload->>'day'=day)
    AND (SELECT status='succeeded' FROM private.work_items WHERE id=completed)
    AND (SELECT terminal_state='processed' FROM private.pick_refresh_league_progress
      WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id),
    'a retried current yield recognizes a completed first history page without spending retries or rejecting a duplicate key');
END;
$$;

DO $$
DECLARE f record; gap uuid:='20000000-0000-4000-8000-0000000000c2'; gen text; source text:='legacy-modern-gap';
BEGIN
  SELECT * INTO f FROM scheduling_fixture;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at,
    predicted_trade_value,predicted_at,prediction_source_sha256,prediction_version)
    VALUES(gap,f.league_id,2082,1,f.member_ids[1],f.member_ids[1],true,now(),700,now(),source,'slot-sim-v1');
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at=now() WHERE id;
  PERFORM private.start_pick_source_run(source);
  SELECT run.generation INTO gen FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=source;
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=source;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    VALUES('source',source,gen,f.league_id,true);
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(source),
    'a no-work-id legacy completion cannot bypass modern removed-slot cleanup gaps on an existing run');
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NULL FROM private.pick_refresh_runs
      WHERE path='source' AND revision=source)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.payload->>'sourceVersion'=source AND item.payload->>'generation'=gen
      AND item.status='pending'),
    'the existing modern run keeps bounded repair work instead of releasing through the legacy path');
END;
$$;

DO $$
DECLARE g record; pick uuid:=gen_random_uuid(); gen text; source text:='legacy-started-gap';
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO g FROM pg_temp.rules_fixture(2,2097);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at,
    predicted_trade_value,predicted_at,prediction_source_sha256,prediction_version)
    VALUES(pick,g.league_id,2097,1,g.member_ids[1],g.member_ids[1],true,now(),700,now(),'legacy-started-old','slot-sim-v1');
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at=now() WHERE id;
  PERFORM private.start_pick_source_run(source);
  SELECT run.generation INTO gen FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=source;
  UPDATE private.pick_refresh_runs SET scan_started=true,scan_complete=true WHERE path='source' AND revision=source;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.pick_refresh_league_progress
      WHERE path='source' AND revision=source AND generation=gen),
    'a started scan with no surviving progress rows has no modern evidence yet');
  PERFORM pg_temp.check_rules(NOT public.complete_pick_prediction_refresh(source),
    'a no-work-id legacy completion cannot certify a modern scan that started before any progress row existed');
  PERFORM pg_temp.check_rules((SELECT rearmed_at IS NULL FROM private.pick_refresh_runs
      WHERE path='source' AND revision=source)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions'
      AND item.payload->>'sourceVersion'=source AND item.payload->>'generation'=gen
      AND item.league_id=g.league_id AND item.status='pending'),
    'the started modern scan keeps bounded repair work for its retained removed-slot price instead of releasing');
END;
$$;

DO $$
DECLARE h record; source text:='replayed-source-coverage'; gen text; rev bigint; digest text;
  leaf bigint; token uuid:=gen_random_uuid(); pick uuid:=gen_random_uuid();
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO h FROM pg_temp.rules_fixture(2,2096);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,
    slot_projection_version,projected_slot,projected_slot_odds,slot_projected_at,prediction_source_sha256)
    VALUES(pick,h.league_id,2096,1,h.member_ids[1],h.member_ids[1],false,
      'slot-sim-v1',1,ARRAY[1,0]::real[],now()-interval '1 hour',source);
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at=now() WHERE id;
  PERFORM private.start_pick_source_run(source);
  SELECT run.generation INTO gen FROM private.pick_refresh_runs run WHERE run.path='source' AND run.revision=source;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-predictions','replayed-source-coverage-leaf',h.league_id,
      jsonb_build_object('leagueId',h.league_id,'sourceVersion',source,'generation',gen),
      'running',token,now()+interval '5 minutes') RETURNING id INTO leaf;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=h.league_id),0) INTO rev;
  SELECT md5(COALESCE(string_agg(concat_ws(':',draft_year,round,tier,trade_value),'|' ORDER BY draft_year,round,tier),''))
    FROM public.get_dynasty_pick_values(h.league_id) INTO digest;
  PERFORM set_config('pancake.pick_slot_refresh',(h.league_id)::text,true);
  PERFORM private.note_pick_save(leaf,h.league_id,rev,0,1,1,ARRAY[pick],digest,'current');
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.record_pick_work_outcome(leaf,0,0,10,5,NULL,NULL,NULL,1,true);
  PERFORM private.work_finish(leaf,token);
  PERFORM pg_temp.check_rules((SELECT decision='priced' FROM private.pick_refresh_league_progress
      WHERE path='source' AND revision=source AND generation=gen AND league_id=h.league_id)
    AND (SELECT pick_continued FROM private.work_items WHERE id=leaf),
    'verified same-pass coverage stands as priced even when a continued flag was recorded');
END;
$$;

DO $$
DECLARE f record; day text:='2093-04-06'; cursor uuid:='30000000-0000-4000-8000-000000000009';
  current_work bigint; current_token uuid:=gen_random_uuid(); completed_work bigint; returned bigint;
  attempt_after integer; basis_after text; band_after text;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,stage,stage_cursor)
    VALUES('daily',day,'',f.league_id,true,'history',cursor);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r33-current-replay',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',current_token,now()+interval '5 minutes')
    RETURNING id INTO current_work;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,completed_at)
    VALUES('pick-slot-projections','r33-history-incomplete',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'historyStage','history','historyAfter',cursor::text,
        'fromWorkId',current_work::text),'succeeded',now())
    RETURNING id INTO completed_work;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',2);
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>completed_work
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=returned AND item.status='pending'
      AND item.payload->>'historyStage'='history'),
    'a succeeded successor without completed pricing evidence stays incomplete and gets a runnable continuation');
  SELECT recovery_attempts,recovery_basis INTO attempt_after,basis_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(attempt_after=1 AND basis_after LIKE '%|1|1'
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=returned AND item.key LIKE '%:reopen:1:1'),
    'an incomplete terminal replay charges the durable recovery sequence and keys its successor');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=returned;
  UPDATE private.pick_refresh_league_progress SET recovery_attempts=3,
    recovery_basis=split_part(recovery_basis,'|',1)||'|9|3'
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',2);
  SELECT recovery_attempts,recovery_basis,band_basis INTO attempt_after,basis_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned=-1 AND attempt_after=3 AND basis_after LIKE '%|9|3' AND band_after='reset',
    'exhausted continuation persists its reset without advancing the denied sequence');
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',2);
  SELECT recovery_attempts,recovery_basis,band_basis INTO attempt_after,basis_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned=-1 AND attempt_after=3 AND basis_after LIKE '%|9|3' AND band_after='reset'
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.id<>current_work AND item.status IN ('pending','running','failed')),
    'replaying after exhaustion is idempotent through the reset branch without enqueuing work');
END;
$$;
DO $$
DECLARE f record; day text:='2093-04-07'; token uuid:=gen_random_uuid(); w bigint;
  decision_after text; unsupported_after boolean; state_after text;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,saved,band_basis)
    VALUES('daily',day,'',f.league_id,true,true,'reset');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','daily-unsupported-outcome',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',token,now()+interval '5 minutes')
    RETURNING id INTO w;
  PERFORM private.record_pick_work_outcome(w,0,0,10,5,NULL,'Unsupported league inputs',NULL,0,false);
  PERFORM private.work_finish(w,token);
  state_after:=private.pick_league_state('daily',day,'',f.league_id)->>'state';
  PERFORM pg_temp.check_rules(state_after='unsupported'
    AND NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='pick-slot-projections' AND league_id=f.league_id
      AND payload->>'day'=day AND status IN ('pending','running','failed')),
    'a deterministic unsupported daily outcome persists its decision and is not requeued');
  UPDATE public.draft_picks SET projected_slot=2 WHERE league_id=f.league_id;
  SELECT decision,unsupported INTO decision_after,unsupported_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(decision_after IS NULL AND NOT unsupported_after,
    'a pricing input change clears the revision-bound unsupported decision for retry');
END;
$$;

DO $$
DECLARE gap record; blocked record; day text:='2093-05-01'; blocked_rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO gap FROM pg_temp.rules_fixture(3,2098);
  SELECT * INTO blocked FROM pg_temp.rules_fixture(3,2099);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),gap.league_id,2098,1,gap.member_ids[1],gap.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=blocked.league_id),0)
    INTO blocked_rev;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false);
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,
    recovery_attempts,recovery_basis,updated_at)
    VALUES('daily',day,'',blocked.league_id,true,1,
      day||'::'||blocked_rev::text||':'||private.pick_band_digest(blocked.league_id)||'|9|1',
      now()-interval '2 hours'),
      ('daily',day,'',gap.league_id,true,0,NULL,now());
  PERFORM private.pick_reconcile_page('daily',day,'',1);
  PERFORM pg_temp.check_rules(
    EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=gap.league_id AND item.payload->>'day'=day AND item.status='pending')
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=blocked.league_id AND item.payload->>'day'=day),
    'a nine-total exhausted row does not fill the page ahead of a later runnable league');
END;
$$;
DO $$
DECLARE f record; day text:='2093-04-08'; cursor uuid:='30000000-0000-4000-8000-000000000010';
  current_work bigint; current_token uuid:=gen_random_uuid(); returned bigint; first_id bigint;
  attempt_after integer; basis_after text; band_after text; digest text; round integer; rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  SELECT private.pick_band_digest(f.league_id) INTO digest;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,stage,stage_cursor,
    band_basis,recovery_attempts,recovery_basis)
    VALUES('daily',day,'',f.league_id,true,'history',cursor,digest,3,
      day||'::'||rev::text||':'||digest||'|3|3');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r43-final-history',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'historyStage','history','historyAfter',cursor::text),
      'running',current_token,now()+interval '5 minutes') RETURNING id INTO current_work;
  returned:=public.continue_pick_history(current_work,cursor,NULL,'history',0);
  SELECT recovery_attempts,recovery_basis,band_basis INTO attempt_after,basis_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>current_work AND attempt_after=3
    AND basis_after LIKE '%|3|3|1' AND band_after=digest
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=returned AND item.status='pending'
      AND item.payload->>'historyStage'='history'),
    'a pre-save budget yield on the next history item of a third same-basis recovery preserves its basis and stage');
  first_id:=returned;
  FOR round IN 1..3 LOOP
    UPDATE private.work_items SET status='succeeded',lease_token=NULL,lease_until=NULL,completed_at=now()
      WHERE id=current_work;
    UPDATE private.work_items SET status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',
      pick_saved=false WHERE id=returned;
    current_work:=returned;
    returned:=public.continue_pick_history(current_work,cursor,NULL,'history',0);
  END LOOP;
  SELECT recovery_attempts,recovery_basis,band_basis INTO attempt_after,basis_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned=-1 AND attempt_after=3 AND basis_after LIKE '%|3|3|3'
    AND band_after=digest AND current_work<>first_id
    AND (SELECT count(*)=1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.payload->>'day'=day AND item.status IN ('pending','running','failed')),
    'the pre-save deferral bound stops without resetting the admitted third-attempt basis proof');
END;
$$;
DO $$
DECLARE f record; day text:='2093-04-09'; current_work bigint; current_token uuid:=gen_random_uuid();
  returned bigint; attempt_after integer; basis_after text; band_after text; digest text; rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  SELECT private.pick_band_digest(f.league_id) INTO digest;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,
    band_basis,recovery_attempts,recovery_basis)
    VALUES('daily',day,'',f.league_id,true,digest,2,
      day||'::'||rev::text||':'||digest||'|9|2');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r43-final-current',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',current_token,now()+interval '5 minutes')
    RETURNING id INTO current_work;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',0);
  SELECT recovery_attempts,recovery_basis,band_basis INTO attempt_after,basis_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>current_work AND attempt_after=2
    AND basis_after LIKE '%|9|2|1' AND band_after=digest
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=returned AND item.status='pending'
      AND item.payload->>'historyStage'='current'),
    'a pre-save budget yield on a current item with ninth-total second-basis recovery preserves its basis and stage');
END;
$$;
DO $$
DECLARE f record; day text:='2093-06-01'; rev_before bigint; rev_after bigint; decision_after text;
  stage_after text; cursor_after uuid; band_after text; mock_id uuid; current_pick uuid:=gen_random_uuid(); v_drain integer;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
    VALUES(current_pick,f.league_id,2093,1,f.member_ids[1],f.member_ids[1]);
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,stage,
    stage_cursor,band_basis)
    VALUES('daily',day,'',f.league_id,true,'priced','history','30000000-0000-4000-8000-000000000099',
      private.pick_band_digest(f.league_id));
  SELECT revision INTO rev_before FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  UPDATE public.leagues SET name='Renamed league' WHERE id=f.league_id;
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  SELECT decision,stage,stage_cursor,band_basis INTO decision_after,stage_after,cursor_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(rev_after=rev_before AND decision_after='priced' AND stage_after='history'
    AND cursor_after='30000000-0000-4000-8000-000000000099' AND band_after=private.pick_band_digest(f.league_id)
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.payload->>'day'=day),
    'a league rename leaves retained progress, revision and wakeups untouched');
  UPDATE public.league_members SET team_name='New team name' WHERE id=f.member_ids[1];
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  PERFORM pg_temp.check_rules(rev_after=rev_before,
    'a member display-name edit does not invalidate pick coverage');
  INSERT INTO public.drafts(id,league_id,league_season_id,status,is_mock)
    VALUES(gen_random_uuid(),f.league_id,f.season_id,'pending',true) RETURNING id INTO mock_id;
  UPDATE public.drafts SET status='in_progress' WHERE id=mock_id;
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,picked_at)
    VALUES(mock_id,1,1,1,f.member_ids[1],now());
  UPDATE public.snake_draft_picks SET pick_in_round=2 WHERE draft_id=mock_id;
  DELETE FROM public.snake_draft_picks WHERE draft_id=mock_id;
  DELETE FROM public.drafts WHERE id=mock_id;
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  PERFORM pg_temp.check_rules(rev_after=rev_before,
    'mock draft and mock slot edits do not invalidate pick coverage');
  UPDATE public.draft_picks SET projected_slot=1,projected_slot_odds='{1,0,0}',slot_projection_version='slot-sim-v1',
    slot_projected_at=now() WHERE id=current_pick;
  FOR v_drain IN 1..50 LOOP EXIT WHEN private.drain_pick_refresh_recheck(32)=0; END LOOP;
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  SELECT decision,stage,stage_cursor,band_basis INTO decision_after,stage_after,cursor_after,band_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(rev_after=rev_before+1 AND decision_after IS NULL AND stage_after='current'
    AND cursor_after IS NULL AND band_after=private.pick_band_digest(f.league_id)
    AND EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id IS NULL AND item.payload->>'day'=day AND item.payload->>'coordinator'='true' AND item.status='pending')
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.payload->>'day'=day AND item.status='pending'),
    'a genuine current-only input correction resets the current stage, preserves history basis and queues one bounded recheck coordinator');
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='pick-slot-projections'
    AND league_id IS NULL AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending';
  UPDATE private.pick_refresh_league_progress SET decision='priced',stage='history',
    stage_cursor='30000000-0000-4000-8000-000000000099',band_basis=private.pick_band_digest(f.league_id)
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  SELECT revision INTO rev_before FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  UPDATE public.leagues SET future_pick_years=future_pick_years+1 WHERE id=f.league_id;
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  SELECT decision,stage INTO decision_after,stage_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  FOR v_drain IN 1..50 LOOP EXIT WHEN private.drain_pick_refresh_recheck(32)=0; END LOOP;
  PERFORM pg_temp.check_rules(rev_after=rev_before+1 AND decision_after IS NULL AND stage_after='current'
    AND 1=(SELECT count(*) FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
      AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending'),
    'editing future_pick_years advances the revision, resets progress and wakes a fresh bounded coordinator');
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='pick-slot-projections'
    AND league_id IS NULL AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending';
  UPDATE private.pick_refresh_league_progress SET decision='priced',stage='history',
    stage_cursor='30000000-0000-4000-8000-000000000099',band_basis=private.pick_band_digest(f.league_id)
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  SELECT revision INTO rev_before FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  UPDATE public.draft_picks SET predicted_trade_value=COALESCE(predicted_trade_value,0)+5 WHERE id=current_pick;
  SELECT revision INTO rev_after FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id;
  SELECT decision,stage INTO decision_after,stage_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  FOR v_drain IN 1..50 LOOP EXIT WHEN private.drain_pick_refresh_recheck(32)=0; END LOOP;
  PERFORM pg_temp.check_rules(rev_after=rev_before+1 AND decision_after IS NULL AND stage_after='current'
    AND 1=(SELECT count(*) FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
      AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending'),
    'editing a forecast-only pick input advances the revision independently, resets progress and wakes a fresh coordinator');
END;
$$;
DO $$
DECLARE source_version text; gen text; stale_pending bigint; stale_running bigint; valid_pending bigint;
  claimed integer; pending_status text; running_status text; valid_status text; token uuid:=gen_random_uuid();
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT state.content_sha256 INTO source_version FROM private.trade_value_sync_state state WHERE state.id;
  gen:=private.pick_source_generation();
  INSERT INTO private.work_items(kind,key,payload,status)
    VALUES('pick-predictions','r45-stale-pending',
      jsonb_build_object('sourceVersion','stale-digest-r45','generation',gen,'coordinator',true),'pending')
    RETURNING id INTO stale_pending;
  INSERT INTO private.work_items(kind,key,payload,status,lease_token,lease_until)
    VALUES('pick-predictions','r45-stale-running',
      jsonb_build_object('sourceVersion','stale-digest-r45','generation',gen),'running',
      token,now()+interval '5 minutes')
    RETURNING id INTO stale_running;
  IF source_version IS NOT NULL THEN
    INSERT INTO private.work_items(kind,key,payload,status)
      VALUES('pick-predictions','r45-valid-pending',
        jsonb_build_object('sourceVersion',source_version,'generation',gen),'pending')
      RETURNING id INTO valid_pending;
  END IF;
  SELECT count(*) INTO claimed FROM private.work_claim(0);
  SELECT status INTO pending_status FROM private.work_items WHERE id=stale_pending;
  SELECT status INTO running_status FROM private.work_items WHERE id=stale_running;
  IF valid_pending IS NOT NULL THEN SELECT status INTO valid_status FROM private.work_items WHERE id=valid_pending; END IF;
  PERFORM pg_temp.check_rules(pending_status='dead'
    AND (SELECT last_error FROM private.work_items WHERE id=stale_pending)='Superseded source publication generation'
    AND running_status='running' AND (valid_pending IS NULL OR valid_status='pending'),
    'work_claim retires late superseded source wakeups while leaving running shared leases and current wakeups alone');
  UPDATE private.work_items SET status='dead',lease_token=NULL,lease_until=NULL WHERE id=stale_running;
  IF valid_pending IS NOT NULL THEN UPDATE private.work_items SET status='dead' WHERE id=valid_pending; END IF;
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-01'; current_work bigint; current_token uuid:=gen_random_uuid();
  returned bigint; due_at timestamptz; defer_count_after integer; defer_stage_after text; due_ok boolean;
  exhausted_after boolean; alerts integer;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    VALUES('daily',day,'',f.league_id,true);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r46-ordinary-1',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',current_token,now()+interval '5 minutes')
    RETURNING id INTO current_work;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',0);
  SELECT item.due_at INTO due_at FROM private.work_items item WHERE item.id=returned;
  SELECT defer_count,defer_stage INTO defer_count_after,defer_stage_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>current_work AND defer_count_after=1
    AND defer_stage_after='current' AND due_at>now()+interval '50 seconds' AND due_at<=now()+interval '2 minutes',
    'an ordinary no-progress yield records durable backoff and its first deferral count');
  FOR round IN 2..3 LOOP
    UPDATE private.work_items SET status='succeeded',lease_token=NULL,lease_until=NULL,completed_at=now() WHERE id=current_work;
    UPDATE private.work_items SET status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',
      pick_saved=false WHERE id=returned;
    current_work:=returned;
    returned:=public.continue_pick_history(current_work,NULL,NULL,'current',0);
    SELECT item.due_at INTO due_at FROM private.work_items item WHERE item.id=returned;
    SELECT defer_count,defer_stage INTO defer_count_after,defer_stage_after FROM private.pick_refresh_league_progress
      WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
    PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>current_work AND defer_count_after=round
      AND due_at>now()+CASE WHEN round=2 THEN interval '4 minutes' ELSE interval '14 minutes' END,
      'consecutive ordinary no-progress yield '||round||' extends durable backoff in order');
  END LOOP;
  UPDATE private.work_items SET status='succeeded',lease_token=NULL,lease_until=NULL,completed_at=now() WHERE id=current_work;
  UPDATE private.work_items SET status='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',
    pick_saved=false WHERE id=returned;
  current_work:=returned;
  returned:=public.continue_pick_history(current_work,NULL,NULL,'current',0);
  SELECT defer_exhausted INTO exhausted_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  alerts:=public.record_pick_coverage_alerts();
  PERFORM pg_temp.check_rules(returned=-1 AND exhausted_after
    AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-slot-projections'
      AND item.league_id=f.league_id AND item.payload->>'day'=day AND item.status IN ('pending','running','failed') AND item.id<>current_work)
    AND EXISTS(SELECT 1 FROM public.pick_refresh_dashboard() WHERE path='daily' AND revision=day AND alert='deferral-exhausted'),
    'consecutive ordinary no-progress yields exhaust visibly without a fresh immediately due successor');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-02'; work bigint; token uuid:=gen_random_uuid(); returned bigint;
  count_after integer; stage_after text; exhausted_after boolean; due_at timestamptz;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,
    defer_stage,defer_cursor,defer_count,defer_until)
    VALUES('daily',day,'',f.league_id,true,'current',NULL,2,now()+interval '10 minutes');
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','r46-ordinary-advance',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',token,now()+interval '5 minutes',false)
    RETURNING id INTO work;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work,f.league_id,NULL,1,0,0,NULL,private.pick_band_digest(f.league_id),'current','current',NULL,NULL,(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  returned:=public.continue_pick_history(work,NULL,NULL,'current',0);
  SELECT defer_count,defer_stage,defer_exhausted INTO count_after,stage_after,exhausted_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  SELECT item.due_at INTO due_at FROM private.work_items item WHERE item.id=returned;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND count_after=0 AND stage_after IS NULL AND NOT exhausted_after
    AND due_at<=now()+interval '5 seconds',
    'a committed save clears consecutive deferral state and resumes without backoff');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-03'; tag boolean;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,
    band_basis,defer_stage,defer_cursor,defer_count,defer_until,defer_exhausted,defer_basis)
    VALUES('daily',day,'',f.league_id,true,'stale-saved-basis','current',NULL,3,now()-interval '1 minute',true,
      private.pick_band_digest(f.league_id));
  PERFORM private.pick_schedule_recheck('daily',day,'',f.league_id);
  SELECT defer_exhausted INTO tag FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(tag,
    'terminal recheck preserves exhaustion when the stop-time basis still matches despite an older saved basis');
  UPDATE private.pick_refresh_league_progress SET defer_basis='changed-floor-basis'
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM private.pick_schedule_recheck('daily',day,'',f.league_id);
  SELECT defer_exhausted INTO tag FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(NOT tag,
    'terminal recheck rearms exhaustion when the effective basis differs from the stop-time basis');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-04'; work bigint; returned bigint; count_after integer; basis_after text;
  source_after text; old_history bigint; old_status text; stage_after text; token uuid:=gen_random_uuid();
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1],1,ARRAY[1,0,0]::real[],'slot-sim-v1',now());
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,source_version,league_id,scanned,
    defer_stage,defer_cursor,defer_count,defer_until,defer_basis)
    VALUES('daily',day,'','saved-source-b',f.league_id,true,'current',NULL,3,now()-interval '1 minute','old-floor-digest');
  INSERT INTO private.pick_slot_refresh_marks(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    VALUES(f.league_id,now(),'saved-source-b',1,true,1,now())
    ON CONFLICT(league_id) DO UPDATE SET source_version=EXCLUDED.source_version,read_at=EXCLUDED.read_at;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,last_error,pick_saved)
    VALUES('pick-slot-projections','r56-old-history-a',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion','old-source-a',
        'historyStage','history','historyAfter','00000000-0000-0000-0000-000000000000'),'failed',
      'transient worker failure',false)
    RETURNING id INTO old_history;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','r54-basis-change-stop',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion','old-source-a'),'running',token,
      now()+interval '5 minutes',false)
    RETURNING id INTO work;
  UPDATE private.pick_refresh_league_progress SET stage='current',stage_cursor=NULL,band_basis=private.pick_band_digest(f.league_id)
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  returned:=public.continue_pick_history(work,NULL,'caller-read-c','history',0);
  SELECT defer_count,defer_basis INTO count_after,basis_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  SELECT item.payload->>'sourceVersion',item.payload->>'historyStage' INTO source_after,stage_after
    FROM private.work_items item WHERE item.id=returned;
  SELECT status INTO old_status FROM private.work_items WHERE id=old_history;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned>0 AND returned<>work
    AND returned<>old_history AND count_after=1 AND basis_after=private.pick_band_digest(f.league_id)
    AND source_after='saved-source-b' AND stage_after='history' AND old_status='dead',
    'a stop on a changed band digest starts a new consecutive count, stores the same digest sample and replaces obsolete daily history work with the committed source');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-05'; pick uuid; work bigint; token uuid:=gen_random_uuid(); read_at timestamptz:=now(); rev bigint;
  result jsonb; decision_after text; state_after jsonb; recheck_decision text; deleted_state jsonb;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  pick:=gen_random_uuid();
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
    VALUES(pick,f.league_id,2093,1,f.member_ids[1],f.member_ids[1]);
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    VALUES(2093,1,'early',700,false,now()),(2093,1,'mid',500,false,now()),(2093,1,'late',300,false,now());
  UPDATE private.trade_value_sync_state SET content_sha256=NULL WHERE id;
  PERFORM private.ensure_pick_refresh_run('daily',day);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections','r57-no-source',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',token,now()+interval '5 minutes')
    RETURNING id INTO work;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  result:=public.save_pick_slot_refresh(f.league_id,true,
    jsonb_build_array(jsonb_build_object('id',pick,'slot',1,'odds','[1,0,0]'::jsonb)),
    jsonb_build_array(jsonb_build_object('id',pick,'priced',false,'slot',NULL,'slotProjectedAt',read_at)),
    'slot-sim-v1',read_at,NULL,NULL,work,rev);
  SELECT decision INTO decision_after FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  state_after:=private.pick_league_state('daily',day,'',f.league_id);
  PERFORM pg_temp.check_rules(result->>'projected'='1' AND decision_after='projection-only'
    AND state_after->>'state'='done' AND (state_after->>'projectionOnly')::boolean,
    'a guarded projection-only save completes daily work without pretending it validated prices');
  PERFORM private.pick_schedule_recheck('daily',day,'',f.league_id);
  SELECT decision INTO recheck_decision FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(recheck_decision='projection-only',
    'terminal recheck preserves the projection-only decision instead of relabeling it priced');
  UPDATE public.leagues SET deleted_at=now() WHERE id=f.league_id;
  deleted_state:=private.pick_league_state('daily',day,'',f.league_id);
  PERFORM pg_temp.check_rules(deleted_state->>'state'='done' AND (deleted_state->>'removed')::boolean,
    'a soft-deleted daily league retires as done instead of remaining a failed first forecast');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-06'; work bigint; token uuid:=gen_random_uuid(); digest text; rev bigint; pick_saved_after boolean;
  count_before integer; count_after integer; history_old timestamptz:='2020-01-01 00:00:00+00'; cursor_old uuid:='30000000-0000-4000-8000-0000000000a1';
  cursor_new uuid:='30000000-0000-4000-8000-0000000000a2'; progress_at timestamptz; failure_at timestamptz; fail_work bigint; fail_day text:='2093-07-07';
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
    VALUES(gen_random_uuid(),f.league_id,2093,1,f.member_ids[1],f.member_ids[1]);
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  digest:=private.pick_band_digest(f.league_id);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,
    saved,decision,band_basis,priced_revision_min,priced_revision_max,stage,defer_stage,defer_cursor,defer_count,
    defer_until,defer_basis)
    VALUES('daily',day,'',f.league_id,true,true,'priced',digest,rev,rev,'current','current',NULL,2,
      now()+interval '10 minutes',digest);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','r58-no-progress',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day),'running',token,now()+interval '5 minutes',false)
    RETURNING id INTO work;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work,f.league_id,rev,1,0,0,NULL,digest,'current','current',NULL,NULL,(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  SELECT pick_saved INTO pick_saved_after FROM private.work_items WHERE id=work;
  SELECT defer_count INTO count_before FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(NOT pick_saved_after AND count_before=2,
    'a fresh current-attempt save at the same revision is not verified advancement and keeps the deferral count');
  UPDATE private.work_items SET payload=payload||jsonb_build_object('historyStage','history','historyAfter',cursor_old::text),
    pick_saved=false WHERE id=work;
  UPDATE private.pick_refresh_league_progress SET stage='history',stage_cursor=cursor_old,defer_count=0,defer_stage=NULL,
    defer_basis=NULL,defer_cursor=NULL,defer_until=NULL WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  UPDATE private.pick_refresh_runs SET last_progress_at=history_old WHERE path='daily' AND revision=day;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work,f.league_id,rev,0,0,0,NULL,digest,'history','history',cursor_new,NULL,(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id));
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM private.record_pick_work_outcome(work,0,0,0,NULL,NULL,NULL,NULL,0,true);
  SELECT last_progress_at INTO progress_at FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  PERFORM pg_temp.check_rules(progress_at>now()-interval '1 minute',
    'an unchanged history page that advances the cursor with continuation refreshes the run progress clock');
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',fail_day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  UPDATE private.pick_refresh_runs SET last_progress_at=history_old WHERE path='daily' AND revision=fail_day;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    VALUES('daily',fail_day,'',f.league_id,true);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','r58-failure-clock',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',fail_day),'running',gen_random_uuid(),now()+interval '5 minutes',false)
    RETURNING id INTO fail_work;
  PERFORM private.record_pick_work_outcome(fail_work,0,0,0,NULL,NULL,NULL,'attempt failed',0,false);
  SELECT last_progress_at INTO failure_at FROM private.pick_refresh_runs WHERE path='daily' AND revision=fail_day;
  PERFORM pg_temp.check_rules(failure_at=history_old,
    'a failed attempt without verified advancement leaves the run progress clock unchanged');
END;
$$;
DO $$
DECLARE day text:='2093-07-09'; source text:='totals-wake-source'; gen text; player uuid:=gen_random_uuid();
  daily_before integer; source_before integer; daily_after integer; source_after integer; v_drain integer;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  INSERT INTO public.players(id,first_name,last_name) VALUES(player,'Wake','Totals');
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at='2099-01-01 00:00:00+00' WHERE id;
  gen:=private.start_pick_source_run(source);
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=source AND generation=gen;
  PERFORM private.ensure_pick_refresh_run('daily',day);
  SELECT count(*) INTO daily_before FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.payload->>'day'=day AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO source_before FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.league_id IS NULL AND item.payload->>'sourceVersion'=source AND item.payload->>'generation'=gen
    AND item.status IN ('pending','running','failed');
  INSERT INTO analytics.player_season_totals(player_id,season_year,games_played) VALUES(player,2093,1);
  FOR v_drain IN 1..50 LOOP EXIT WHEN private.drain_pick_refresh_recheck(32)=0; END LOOP;
  SELECT count(*) INTO daily_after FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.payload->>'day'=day AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO source_after FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.league_id IS NULL AND item.payload->>'sourceVersion'=source AND item.payload->>'generation'=gen
    AND item.status IN ('pending','running','failed');
  PERFORM pg_temp.check_rules(daily_before=0 AND source_before=0 AND daily_after=1 AND source_after=1,
    'a season totals change wakes one coalesced coordinator for each drained open daily and source run');
  UPDATE analytics.player_season_totals SET points=5 WHERE player_id=player AND season_year=2093;
  FOR v_drain IN 1..50 LOOP EXIT WHEN private.drain_pick_refresh_recheck(32)=0; END LOOP;
  SELECT count(*) INTO daily_after FROM private.work_items item WHERE item.kind='pick-slot-projections'
    AND item.league_id IS NULL AND item.payload->>'day'=day AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO source_after FROM private.work_items item WHERE item.kind='pick-predictions'
    AND item.league_id IS NULL AND item.payload->>'sourceVersion'=source AND item.payload->>'generation'=gen
    AND item.status IN ('pending','running','failed');
  PERFORM pg_temp.check_rules(daily_after=1 AND source_after=1,
    'repeated season totals changes keep one wakeup per drained open run');
END;
$$;
DO $$
DECLARE f record; source text:='prune-superseded-source'; old_count integer; new_count integer;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,2093);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,completed_at,scan_complete)
    VALUES('source',source,'gen-new',now()-interval '1 day',true)
    ON CONFLICT(path,revision) DO UPDATE SET generation=EXCLUDED.generation,completed_at=EXCLUDED.completed_at,scan_complete=true;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned)
    VALUES('source',source,'gen-old',f.league_id,true),('source',source,'gen-new',f.league_id,true);
  PERFORM private.retain_pick_refresh_runs(now());
  SELECT count(*) INTO old_count FROM private.pick_refresh_league_progress
    WHERE path='source' AND revision=source AND generation='gen-old';
  SELECT count(*) INTO new_count FROM private.pick_refresh_league_progress
    WHERE path='source' AND revision=source AND generation='gen-new';
  PERFORM pg_temp.check_rules(old_count=0 AND new_count=1,
    'retention drains superseded generation progress in indexed batches while keeping the current generation');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-10'; pick1 uuid:=gen_random_uuid(); pick2 uuid:=gen_random_uuid();
  work_a bigint; work_b bigint; token uuid:=gen_random_uuid(); rev bigint; digest text; cursor_a uuid:=gen_random_uuid();
  old_history bigint; source_after text; cursor_after uuid; validated_after integer; ids_after uuid[]; old_status text;
  state_value text; returned bigint; stage_after text;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  UPDATE private.trade_value_sync_state SET content_sha256='prefix-source-b',fetched_at=now() WHERE id;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at)
    VALUES(pick1,f.league_id,2093,1,f.member_ids[1],f.member_ids[1],true,now()),
      (pick2,f.league_id,2093,1,f.member_ids[2],f.member_ids[2],true,now());
  WITH historical_draft AS (
    INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock,rounds)
      SELECT gen_random_uuid(),f.league_id,f.season_id,'snake','completed',false,1 RETURNING id
  ) INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
    SELECT historical_draft.id,entry.overall_pick,entry.round,entry.pick_in_round,entry.member_id,entry.draft_pick_id
    FROM historical_draft,(VALUES (1,1,1,f.member_ids[1],pick1),(2,1,2,f.member_ids[2],pick2))
      entry(overall_pick,round,pick_in_round,member_id,draft_pick_id);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete) VALUES('daily',day,'',false);
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  digest:=private.pick_band_digest(f.league_id);
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','prefix-a',f.league_id,jsonb_build_object('leagueId',f.league_id,'day',day),
      'running',1,token,now()+interval '5 minutes',false) RETURNING id INTO work_a;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work_a,f.league_id,rev,1,2,1,ARRAY[pick1],digest,'current','history',NULL,NULL,'prefix-source-a');
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work_a,f.league_id,rev,0,1,1,ARRAY[pick2],digest,'history','history',cursor_a,NULL,'prefix-source-a');
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  UPDATE private.work_items SET status='dead',completed_at=now(),lease_token=NULL,lease_until=NULL,last_error='ack lost' WHERE id=work_a;
  INSERT INTO private.work_items(kind,key,league_id,payload,status)
    VALUES('pick-slot-projections','prefix-old-history',f.league_id,
      jsonb_build_object('leagueId',f.league_id,'day',day,'sourceVersion','prefix-source-a',
        'historyStage','history','historyAfter',cursor_a::text),'pending') RETURNING id INTO old_history;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','prefix-b',f.league_id,jsonb_build_object('leagueId',f.league_id,'day',day),
      'running',1,gen_random_uuid(),now()+interval '5 minutes',false) RETURNING id INTO work_b;
  PERFORM set_config('pancake.pick_slot_refresh',(f.league_id)::text,true);
  PERFORM private.note_pick_save(work_b,f.league_id,rev,2,1,1,ARRAY[pick2],digest,'current','history',NULL,NULL,'prefix-source-b');
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  SELECT source_version,stage_cursor,validated,validated_ids INTO source_after,cursor_after,validated_after,ids_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  SELECT status INTO old_status FROM private.work_items WHERE id=old_history;
  PERFORM pg_temp.check_rules(source_after='prefix-source-b' AND cursor_after IS NULL AND validated_after=1
    AND ids_after=ARRAY[pick2] AND old_status='dead',
    'a daily save under a new source resets the incompatible prefix and retires old-source history work even on equal bands');
  UPDATE public.draft_picks SET prediction_source_sha256='prefix-source-a',prediction_version='slot-sim-v1' WHERE id=pick1;
  UPDATE public.draft_picks SET prediction_source_sha256='prefix-source-b',prediction_version='slot-sim-v1' WHERE id=pick2;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  UPDATE private.pick_refresh_league_progress SET saved=true,decision='priced',band_basis=digest,
    priced_revision_min=rev,priced_revision_max=rev,validated=2,validated_ids=ARRAY[pick1,pick2],stage='history',stage_cursor=cursor_a
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  state_value:=private.pick_league_state('daily',day,'',f.league_id)->>'state';
  PERFORM pg_temp.check_rules(state_value<>'done',
    'daily completion stays incomplete when one eligible pick still carries another source');
  UPDATE public.draft_picks SET prediction_source_sha256='prefix-source-b' WHERE id=pick1;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  UPDATE private.pick_refresh_league_progress SET saved=true,decision='priced',band_basis=digest,
    priced_revision_min=rev,priced_revision_max=rev,validated=2,validated_ids=ARRAY[pick1,pick2],stage='history',stage_cursor=cursor_a
    WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  state_value:=private.pick_league_state('daily',day,'',f.league_id)->>'state';
  PERFORM pg_temp.check_rules(state_value='done','daily completion closes only when every eligible pick matches the committed source');
  UPDATE public.draft_picks SET prediction_source_sha256='prefix-source-c' WHERE league_id=f.league_id;
  UPDATE private.trade_value_sync_state SET content_sha256='prefix-source-c' WHERE id;
  state_value:=private.pick_league_state('daily',day,'',f.league_id)->>'state';
  PERFORM pg_temp.check_rules(state_value='stale',
    'daily completion rejects a saved prefix bound to another committed source even when current picks match that source');
  -- A continuation whose stored daily prefix source differs from the committed mark restarts from current, not after the old cursor.
  UPDATE private.pick_slot_refresh_marks AS mark SET source_version='prefix-source-b',read_at=now(),updated=true,refreshed_at=now()
    WHERE mark.league_id=f.league_id;
  INSERT INTO private.pick_slot_refresh_marks(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    SELECT f.league_id,now(),'prefix-source-b',1,true,1,now()
    WHERE NOT EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=f.league_id);
  UPDATE private.pick_refresh_league_progress SET source_version='prefix-source-a',saved=true,decision='priced',
    band_basis=digest,priced_revision_min=rev,priced_revision_max=rev,stage='history',stage_cursor=cursor_a,
    validated=2,validated_ids=ARRAY[pick1,pick2] WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=work_b;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until,pick_saved)
    VALUES('pick-slot-projections','prefix-cont',f.league_id,jsonb_build_object('leagueId',f.league_id,'day',day),
      'running',1,gen_random_uuid(),now()+interval '5 minutes',false) RETURNING id INTO work_b;
  returned:=public.continue_pick_history(work_b,NULL,NULL,'current',0);
  SELECT payload->>'historyStage' INTO stage_after FROM private.work_items WHERE id=returned;
  SELECT stage,stage_cursor,validated,validated_ids INTO source_after,cursor_after,validated_after,ids_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(returned IS NOT NULL AND returned<>work_b AND stage_after='current'
    AND source_after='current' AND cursor_after IS NULL AND validated_after=0 AND ids_after='{}'::uuid[],
    'a daily continuation with an incompatible stored source restarts current and clears the old prefix');
END;
$$;
DO $$
DECLARE f record; removed record; gap record; removed_id uuid; day text:='2093-07-12'; source text:='source-delete-rule';
  rev bigint; digest text; reconcile_after integer; state_value jsonb; decision_after text; band_after text;
  min_after bigint; max_after bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(3,2093);
  SELECT * INTO removed FROM pg_temp.rules_fixture(3,2093);
  removed_id:=removed.league_id;
  SELECT * INTO gap FROM pg_temp.rules_fixture(3,2093);
  UPDATE public.leagues SET deleted_at=now() WHERE id=removed.league_id;
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',true) ON CONFLICT(path,revision) DO NOTHING;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=gap.league_id),0) INTO rev;
  digest:=private.pick_band_digest(gap.league_id);
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,unsupported,
    eligibility_revision,saved,band_basis,priced_revision_min,priced_revision_max)
    VALUES('daily',day,'',removed.league_id,true,NULL,false,0,false,NULL,NULL,NULL),
      ('daily',day,'',gap.league_id,true,'unresolved',true,rev,true,digest,rev,rev);
  -- A removed row is not a candidate and cannot fill a reconciliation page or trigger reconcile-next beside an
  -- unsupported gap.
  PERFORM private.pick_reconcile_page('daily',day,'',1);
  SELECT count(*) INTO reconcile_after FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND payload ? 'reconcileToken';
  PERFORM pg_temp.check_rules(removed_id IS NOT NULL AND reconcile_after=0,
    'removed league progress is excluded from reconciliation candidates and does not spin reconcile-next');
  PERFORM private.pick_schedule_recheck('daily',day,'',removed_id);
  SELECT decision,band_basis,priced_revision_min,priced_revision_max INTO decision_after,band_after,min_after,max_after
    FROM private.pick_refresh_league_progress
    WHERE path='daily' AND revision=day AND generation='' AND league_id=removed_id;
  PERFORM pg_temp.check_rules(decision_after='ineligible' AND band_after='removed' AND min_after=0 AND max_after=0,
    'recheck retires removed progress with complete terminal evidence');
  -- Source keeps a soft-deleted league that still has seasons (released source rule), while removing seasonless rows.
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at=now() WHERE id;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
    SELECT gen_random_uuid(),removed_id,2093,1,removed.member_ids[1],removed.member_ids[1];
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('source',source,'gen',true) ON CONFLICT(path,revision) DO UPDATE SET generation=EXCLUDED.generation,scan_complete=true;
  state_value:=private.pick_league_state('source',source,'gen',removed_id);
  PERFORM pg_temp.check_rules(state_value->>'state'<>'done' OR NOT COALESCE((state_value->>'removed')::boolean,false),
    'a soft-deleted source league with seasons is not certified done by the daily removal shortcut');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-13'; player uuid:=gen_random_uuid(); coord bigint; coord_token uuid:=gen_random_uuid();
  seq_before bigint; seq_after bigint; scheduled_after bigint; completed_after timestamptz; successors integer;
  running_after integer; attempts_after integer; basis_after text; exhausted_after boolean;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  PERFORM set_config('pancake.pick_refresh_totals_wake','',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(2,2093);
  PERFORM private.ensure_pick_refresh_run('daily',day);
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,recovery_attempts,recovery_basis,
    defer_exhausted,defer_count)
    VALUES('daily',day,'',f.league_id,true,3,day||':gen:7:digest|total|3',true,2);
  INSERT INTO public.players(id,first_name,last_name) VALUES(player,'Wake','Sequence');
  -- A running coordinator blocks immediate scheduling; the dirty sequence survives and its finish queues a successor.
  INSERT INTO private.work_items(kind,key,payload,status,attempts,lease_token,lease_until)
    VALUES('pick-slot-projections',day||':coordinator-test',jsonb_build_object('day',day,'coordinator',true),
      'running',1,coord_token,now()+interval '5 minutes') RETURNING id INTO coord;
  INSERT INTO analytics.player_season_totals(player_id,season_year,games_played) VALUES(player,2093,1);
  SELECT recheck_seq,recheck_scheduled_seq,completed_at INTO seq_after,scheduled_after,completed_after
    FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  SELECT count(*) INTO successors FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND status IN ('pending','failed');
  PERFORM pg_temp.check_rules(seq_after=1 AND scheduled_after=0 AND successors=0,
    'a totals wake behind a running coordinator leaves the dirty sequence for its finish');
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=coord;
  -- Exercise work_finish's flush directly through a second coordinator finish below; first verify cap preservation via flush.
  PERFORM private.flush_pick_refresh_recheck('daily',day,'');
  SELECT count(*) INTO successors FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND status='pending';
  SELECT recheck_scheduled_seq,completed_at INTO scheduled_after,completed_after
    FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  SELECT recovery_attempts,recovery_basis,defer_exhausted INTO attempts_after,basis_after,exhausted_after
    FROM private.pick_refresh_league_progress WHERE path='daily' AND revision=day AND generation='' AND league_id=f.league_id;
  PERFORM pg_temp.check_rules(successors=1 AND scheduled_after=1 AND attempts_after=3 AND exhausted_after
    AND basis_after=day||':gen:7:digest|total|3',
    'flush queues one successor and never resets the three-attempt or nine-total recovery caps');
  -- A change after the closing reconciliation RPC while its coordinator runs reopens the day; finish queues next.
  UPDATE private.work_items SET status='dead',completed_at=now() WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND status='pending';
  UPDATE private.pick_refresh_runs SET completed_at=now() WHERE path='daily' AND revision=day;
  coord_token:=gen_random_uuid();
  INSERT INTO private.work_items(kind,key,payload,status,attempts,lease_token,lease_until)
    VALUES('pick-slot-projections',day||':coordinator-running',jsonb_build_object('day',day,'coordinator',true),
      'running',1,coord_token,now()+interval '5 minutes') RETURNING id INTO coord;
  PERFORM set_config('pancake.pick_refresh_totals_wake','',true);
  UPDATE analytics.player_season_totals SET points=points+1 WHERE player_id=player AND season_year=2093;
  SELECT completed_at,recheck_seq,recheck_scheduled_seq INTO completed_after,seq_after,scheduled_after
    FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  PERFORM pg_temp.check_rules(completed_after IS NULL AND seq_after=2 AND scheduled_after=1,
    'a floor change after the closing reconciliation RPC reopens the day while its coordinator runs');
  PERFORM private.work_finish(coord,coord_token,NULL);
  SELECT count(*) INTO successors FROM private.work_items WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND status='pending';
  SELECT recheck_scheduled_seq INTO scheduled_after FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  PERFORM pg_temp.check_rules(successors=1 AND scheduled_after=2,
    'the running coordinator finish schedules the dirty revision successor');
  UPDATE private.work_items SET status='dead',completed_at=now() WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day AND status='pending';
  -- Empty statements and updates to non-scoring columns do not advance the sequence.
  UPDATE private.pick_refresh_runs SET completed_at=NULL WHERE path='daily' AND revision=day;
  SELECT recheck_seq INTO seq_before FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  PERFORM set_config('pancake.pick_refresh_totals_wake','',true);
  UPDATE analytics.player_season_totals SET points=points WHERE false;
  UPDATE analytics.player_season_totals SET minutes_played=minutes_played+1 WHERE player_id=player AND season_year=2093;
  SELECT recheck_seq INTO seq_after FROM private.pick_refresh_runs WHERE path='daily' AND revision=day;
  PERFORM pg_temp.check_rules(seq_after=seq_before,
    'empty and non-scoring season totals statements skip waking pick runs');
END;
$$;
DO $$
DECLARE f record; source text:='release-fence-source'; gen text; work bigint; token uuid:=gen_random_uuid();
  released boolean; rearmed_after timestamptz; successors integer; rev bigint;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(2,2093);
  UPDATE private.trade_value_sync_state SET content_sha256=source,fetched_at=now() WHERE id;
  gen:=private.start_pick_source_run(source);
  UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=source AND generation=gen;
  UPDATE public.draft_picks SET prediction_source_sha256=source WHERE league_id=f.league_id;
  SELECT COALESCE((SELECT revision FROM private.pick_refresh_league_revisions WHERE league_id=f.league_id),0) INTO rev;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,saved,band_basis,
    priced_revision_min,priced_revision_max,validated)
    SELECT 'source',source,gen,f.league_id,true,'priced',true,private.pick_band_digest(f.league_id),rev,rev,9999;
  -- A pending coordinator for the generation blocks rearm even with no league units active.
  INSERT INTO private.work_items(kind,key,league_id,payload,status,attempts,lease_token,lease_until)
    VALUES('pick-predictions','source:'||source||':'||gen||':fence',NULL,
      jsonb_build_object('sourceVersion',source,'generation',gen,'coordinator',true),
      'running',1,token,now()+interval '5 minutes') RETURNING id INTO work;
  released:=private.release_pick_prediction_refresh(source,true,NULL);
  SELECT rearmed_at INTO rearmed_after FROM private.pick_refresh_runs WHERE path='source' AND revision=source;
  PERFORM pg_temp.check_rules(released=false AND rearmed_after IS NULL,
    'a pending or running coordinator for the generation blocks source rearm');
  -- Finishing that coordinator with a dirty recheck sequence leaves the run unrearmed and schedules a successor.
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL WHERE id=work;
  UPDATE private.pick_refresh_runs SET recheck_seq=1,recheck_scheduled_seq=0 WHERE path='source' AND revision=source;
  released:=private.release_pick_prediction_refresh(source,true,work);
  SELECT rearmed_at INTO rearmed_after FROM private.pick_refresh_runs WHERE path='source' AND revision=source;
  SELECT count(*) INTO successors FROM private.work_items WHERE kind='pick-predictions' AND league_id IS NULL
    AND payload->>'sourceVersion'=source AND payload->>'generation'=gen AND status='pending';
  PERFORM pg_temp.check_rules(released=false AND rearmed_after IS NULL AND successors=1,
    'a dirty recheck sequence blocks rearm and queues one successor coordinator');
END;
$$;
DO $$
DECLARE f record; g record; day text:='2093-07-14'; used_pick uuid:=gen_random_uuid(); current_pick uuid:=gen_random_uuid();
  pick_f uuid; pick_g uuid; run_exists boolean; coordinators integer; league_units integer;
  f_band text; g_band text; f_history text; g_history text;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(2,2093);
  SELECT * INTO g FROM pg_temp.rules_fixture(2,2093);
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used)
    VALUES(used_pick,f.league_id,2093,1,f.member_ids[1],f.member_ids[1],true),
      (current_pick,g.league_id,2093,1,g.member_ids[1],g.member_ids[1],false);
  INSERT INTO private.pick_refresh_runs(path,revision,generation,scan_complete)
    VALUES('daily',day,'',false) ON CONFLICT(path,revision) DO NOTHING;
  INSERT INTO private.pick_refresh_league_progress(path,revision,generation,league_id,scanned,decision,stage,
    band_basis,priced_revision_min,priced_revision_max,validated)
    VALUES('daily',day,'',f.league_id,true,'priced','history',private.pick_band_digest(f.league_id),0,0,1),
      ('daily',day,'',g.league_id,true,'priced','history',private.pick_band_digest(g.league_id),0,0,1);
  INSERT INTO private.pick_slot_refresh_marks(league_id,read_at,source_version,revision,updated,picks_changed,
    refreshed_at,history_basis,history_count)
    VALUES(f.league_id,now(),'src',1,true,1,now(),'basis-f',2),(g.league_id,now(),'src',1,true,1,now(),'basis-g',2);
  UPDATE private.work_items SET status='succeeded',completed_at=now() WHERE kind='pick-slot-projections' AND league_id IS NULL
    AND payload->>'day'=day;
  -- One statement changes a used pick in f (historical) and a current-only slot in g; only f loses history proof.
  UPDATE public.draft_picks SET
    used_at=CASE WHEN id=used_pick THEN now() ELSE used_at END,
    projected_slot=CASE WHEN id=current_pick THEN 1 ELSE projected_slot END,
    projected_slot_odds=CASE WHEN id=current_pick THEN ARRAY[1,0]::real[] ELSE projected_slot_odds END,
    slot_projection_version=CASE WHEN id=current_pick THEN 'slot-sim-v1' ELSE slot_projection_version END,
    slot_projected_at=CASE WHEN id=current_pick THEN now() ELSE slot_projected_at END
    WHERE id IN (used_pick,current_pick);
  SELECT band_basis,history_basis INTO f_band,f_history FROM private.pick_refresh_league_progress p
    JOIN private.pick_slot_refresh_marks m USING(league_id) WHERE p.path='daily' AND p.revision=day AND p.league_id=f.league_id;
  SELECT band_basis,history_basis INTO g_band,g_history FROM private.pick_refresh_league_progress p
    JOIN private.pick_slot_refresh_marks m USING(league_id) WHERE p.path='daily' AND p.revision=day AND p.league_id=g.league_id;
  PERFORM pg_temp.check_rules(f_band='reset' AND f_history IS NULL AND g_band<>'reset' AND g_history='basis-g',
    'history invalidation and proof clearing apply per affected league, not statement-wide');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.work_items WHERE kind='pick-slot-projections'
    AND league_id IS NULL AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending'),
    'foreground invalidation records one durable correction without queueing synchronously');
  PERFORM private.drain_pick_refresh_recheck(32);
  SELECT count(*) INTO coordinators FROM private.work_items WHERE kind='pick-slot-projections'
    AND league_id IS NULL AND payload->>'day'=day AND payload->>'coordinator'='true' AND status='pending';
  SELECT count(*) INTO league_units FROM private.work_items WHERE kind='pick-slot-projections'
    AND league_id IS NOT NULL AND payload->>'day'=day AND status IN ('pending','running','failed');
  PERFORM pg_temp.check_rules(coordinators=1 AND league_units=0,
    'invalidation wakes one bounded coordinator instead of fanning out per league synchronously');
END;
$$;
DO $$
DECLARE f record; day text:='2093-07-15'; i integer; allowed integer:=0; refused integer:=0; coord bigint;
  blocked boolean; active_after integer;
BEGIN
  PERFORM set_config('request.headers','{}',true);
  SELECT * INTO f FROM pg_temp.rules_fixture(2,2093);
  UPDATE private.work_items SET status='succeeded',completed_at=now(),lease_token=NULL,lease_until=NULL
    WHERE kind IN ('pick-slot-projections','pick-predictions');
  DELETE FROM private.work_items WHERE kind IN ('pick-slot-projections','pick-predictions');
  PERFORM private.ensure_pick_refresh_run('daily',day);
  FOR i IN 1..32 LOOP
    IF private.pick_work_enqueue('pick-slot-projections','sat-d-'||i,now(),
      jsonb_build_object('day',day,'i',i),f.league_id) IS NOT NULL THEN allowed:=allowed+1; END IF;
  END LOOP;
  FOR i IN 1..32 LOOP
    IF private.pick_work_enqueue('pick-predictions','sat-s-'||i,now(),
      jsonb_build_object('sourceVersion','sat-source','generation','g','i',i),f.league_id) IS NOT NULL THEN allowed:=allowed+1; END IF;
  END LOOP;
  PERFORM pg_temp.check_rules(allowed=64,
    'the shared active pick window admits exactly 64 leaf units across both paths');
  blocked:=private.pick_work_enqueue('pick-slot-projections','sat-over',now(),
    jsonb_build_object('day',day,'i',999),f.league_id) IS NULL;
  coord:=private.pick_work_enqueue('pick-predictions','sat-coord-over',now(),
    jsonb_build_object('sourceVersion','sat-source','generation','g','coordinator',true,'i',999),NULL);
  SELECT count(*) INTO active_after FROM private.work_items WHERE kind IN ('pick-slot-projections','pick-predictions')
    AND status IN ('pending','running','failed');
  PERFORM pg_temp.check_rules(blocked AND coord IS NULL AND active_after=64,
    'a full shared window refuses leaf, coordinator and publication-style enqueue instead of oversubscribing');
  -- Coordinator share and per-path share: clear leaves, allow only 16 coordinators, then 32 leaves on one path
  -- while the other path remains admissible.
  UPDATE private.work_items SET status='dead',completed_at=now() WHERE kind IN ('pick-slot-projections','pick-predictions');
  allowed:=0;
  FOR i IN 1..17 LOOP
    IF private.pick_work_enqueue('pick-predictions','sat-c-'||i,now(),
      jsonb_build_object('sourceVersion','sat-source','generation','g','coordinator',true,'i',i),NULL) IS NOT NULL THEN
      allowed:=allowed+1;
    END IF;
  END LOOP;
  PERFORM pg_temp.check_rules(allowed=16,
    'the coordinator reserved share admits at most 16 active coordinators');
  allowed:=0;
  FOR i IN 1..33 LOOP
    IF private.pick_work_enqueue('pick-slot-projections','sat-path-d-'||i,now(),
      jsonb_build_object('day',day,'j',i),f.league_id) IS NOT NULL THEN allowed:=allowed+1; END IF;
  END LOOP;
  coord:=private.pick_work_enqueue('pick-predictions','sat-path-s',now(),
    jsonb_build_object('sourceVersion','sat-source','generation','g','other',1),f.league_id);
  SELECT count(*) INTO active_after FROM private.work_items WHERE kind='pick-slot-projections'
    AND league_id IS NOT NULL AND status IN ('pending','running','failed');
  PERFORM pg_temp.check_rules(allowed=32 AND active_after=32 AND coord IS NOT NULL,
    'a full per-path window refuses further units on that path while leaving the other path admissible');
END;
$$;
SELECT count(*) AS checks_passed FROM rules_checks;
ROLLBACK;
