BEGIN;
\ir rules-support.sql
SELECT set_config('request.jwt.claim.role','service_role',true);
-- The approved efficient refresh publishes odds and matching prices once, leaves identical rows untouched, and fences
-- stale source, membership, slot, read and lease revisions while retaining its one-row league watermark.
CREATE TEMP TABLE refresh_fixture AS SELECT f.*,ARRAY[]::uuid[] AS pick_ids,NULL::uuid AS used_pick,
  NULL::bigint AS work_id,now()-interval '1 minute' AS read_at,'slot-refresh-source'::text AS source,
  0::bigint AS hint_count,0::bigint AS broadcast_count
FROM pg_temp.rules_fixture(3,2093) f;
CREATE FUNCTION pg_temp.refresh_projection_rows(p_picks uuid[],p_slots int[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('id',p_picks[i],'slot',p_slots[i],
    'odds',(CASE i%3 WHEN 1 THEN '[0.6,0.3,0.1]' WHEN 2 THEN '[0.3,0.4,0.3]' ELSE '[0.1,0.3,0.6]' END)::jsonb) ORDER BY i)
  FROM generate_subscripts(p_picks,1) i
$$;
CREATE FUNCTION pg_temp.refresh_price_rows(p_picks uuid[],p_read timestamptz,p_priced boolean DEFAULT true) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('id',pick,'slot',NULL,'slotProjectedAt',p_read,'priced',p_priced) ||
    CASE WHEN p_priced THEN jsonb_build_object('value',450+100*(ordinality%3),'odds',
      (CASE ordinality%3 WHEN 1 THEN '{"early":0.6,"mid":0.3,"late":0.1}' WHEN 2 THEN '{"early":0.2,"mid":0.6,"late":0.2}'
      ELSE '{"early":0.1,"mid":0.3,"late":0.6}' END)::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
      'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1.5,'years',1)) ELSE '{}'::jsonb END ORDER BY ordinality)
  FROM unnest(p_picks) WITH ORDINALITY entry(pick,ordinality)
$$;
CREATE FUNCTION pg_temp.refresh_call(p_project boolean,p_projection jsonb,p_prices jsonb,p_read timestamptz,p_source text,
  p_work bigint DEFAULT NULL,p_membership text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.save_pick_slot_refresh(f.league_id,p_project,p_projection,p_prices,'slot-sim-v1',p_read,p_source,
    COALESCE(p_membership,private.pick_pricing_inputs(f.league_id)->>'membership'),COALESCE(p_work,f.work_id)) FROM refresh_fixture f
$$;
DO $$
DECLARE f record; picks uuid[]:=ARRAY[]::uuid[]; year integer; member integer; pick uuid; work bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  FOREACH year IN ARRAY ARRAY[2093,2094] LOOP
    FOR member IN 1..3 LOOP
      pick:=gen_random_uuid(); picks:=picks||pick;
      INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id)
        VALUES(pick,f.league_id,year,1,f.member_ids[member],f.member_ids[member]);
    END LOOP;
  END LOOP;
  pick:=gen_random_uuid();
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,is_used,used_at)
    VALUES(pick,f.league_id,2093,2,f.member_ids[1],f.member_ids[1],true,now()) RETURNING id INTO pick;
  UPDATE refresh_fixture SET pick_ids=picks,used_pick=pick;
  WITH historical_draft AS (
    INSERT INTO public.drafts(id,league_id,league_season_id,draft_type,status,is_mock,rounds)
      SELECT gen_random_uuid(),refresh_fixture.league_id,refresh_fixture.season_id,'snake','completed',false,2 FROM refresh_fixture RETURNING id
  ) INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
    SELECT historical_draft.id,4,2,1,refresh_fixture.member_ids[1],refresh_fixture.used_pick FROM historical_draft,refresh_fixture;
  UPDATE public.draft_picks SET projected_slot=1,projected_slot_odds='{1,0,0}',slot_projection_version='slot-sim-v1',
    slot_projected_at=f.read_at-interval '1 hour' WHERE id=pick;
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    VALUES(2093,1,'early',700,false,now()),(2093,1,'mid',500,false,now()),(2093,1,'late',300,false,now()),
      (2094,1,'early',700,false,now()),(2094,1,'mid',500,false,now()),(2094,1,'late',300,false,now()),
      (2093,2,'early',700,false,now()),(2093,2,'mid',500,false,now()),(2093,2,'late',300,false,now());
  UPDATE private.trade_value_sync_state SET content_sha256=f.source WHERE id;
  INSERT INTO private.work_items(kind,key,league_id,payload,status,lease_token,lease_until)
    VALUES('pick-slot-projections',gen_random_uuid()::text,f.league_id,jsonb_build_object('leagueId',f.league_id),
      'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING id INTO work;
  UPDATE refresh_fixture SET work_id=work;
END;
$$;

-- Measure this fixture's own delivery traffic, not deferred records from its setup.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.check_rules(input->'readAt'=input->'pricing'->'readAt'
  AND input->'pricing'->>'teamCount'='3' AND jsonb_array_length(input->'pricing'->'picks')=7
  AND (SELECT count(*)=1 FROM jsonb_array_elements(input->'pricing'->'picks') price WHERE price.value->>'slot'='1'),
  'the compact slot read carries the same-timestamp band read and real-slot historical pricing')
FROM refresh_fixture f,public.get_pick_slot_inputs(f.league_id) input;
SELECT pg_temp.check_rules(output=private.pick_pricing_inputs(f.league_id),'the legacy pricing reader shares the optimized band read')
FROM refresh_fixture f,public.get_pick_prediction_inputs(f.league_id) output;

CREATE TEMP TABLE refresh_pick_writes(pick_id uuid PRIMARY KEY,writes integer NOT NULL);
CREATE FUNCTION pg_temp.count_refresh_pick_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO refresh_pick_writes VALUES(NEW.id,1) ON CONFLICT(pick_id) DO UPDATE SET writes=refresh_pick_writes.writes+1;
  RETURN NULL;
END;
$$;
CREATE TRIGGER count_refresh_pick_write AFTER UPDATE ON public.draft_picks FOR EACH ROW EXECUTE FUNCTION pg_temp.count_refresh_pick_write();
DO $$
DECLARE f record; projection jsonb; prices jsonb; result jsonb; first_projection timestamptz; first_price timestamptz; revision bigint;
  hint_count bigint; broadcast_count bigint; baseline_hint_count bigint; baseline_broadcast_count bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  SELECT count(*) INTO hint_count FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks';
  SELECT count(*) INTO broadcast_count FROM realtime.messages WHERE topic='l1:league:'||f.league_id::text;
  baseline_hint_count:=hint_count; baseline_broadcast_count:=broadcast_count;
  UPDATE refresh_fixture SET hint_count=baseline_hint_count,broadcast_count=baseline_broadcast_count;
  projection:=pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[1,2,3,3,2,1]);
  prices:=pg_temp.refresh_price_rows(f.pick_ids,f.read_at) || jsonb_build_array(jsonb_build_object(
    'id',f.used_pick,'slot',1,'slotProjectedAt',f.read_at-interval '1 hour','priced',true,'value',700,
    'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1)));
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at,f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='7' AND result->>'projected'='6' AND result->>'priced'='7',
    'one statement writes each of six projections and six matching prices plus one real-slot historical price');
  PERFORM pg_temp.check_rules((SELECT count(*)=7 AND max(writes)=1 FROM refresh_pick_writes),
    'the full refresh updates each changed pick once, not once for odds and once for prices');
  PERFORM pg_temp.check_rules((SELECT predicted_trade_value=700 AND prediction_version='slot-sim-v1'
    AND projected_slot=1 AND projected_slot_odds='{1,0,0}' AND slot_projected_at=f.read_at-interval '1 hour'
    FROM public.draft_picks WHERE id=f.used_pick),
    'a used historical pick is priced from its real slot without clearing its stored projection basis');
  PERFORM pg_temp.check_rules((SELECT count(*)=hint_count+1 FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks'),
    'the initial full refresh queues exactly one compatible draft-pick payload, not one per pick');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.check_rules((SELECT count(*)=f.broadcast_count+1 FROM realtime.messages message
  CROSS JOIN refresh_fixture f WHERE message.topic='l1:league:'||f.league_id::text GROUP BY f.broadcast_count),
  'the initial full refresh delivers exactly one league batch');
SET CONSTRAINTS ALL DEFERRED;
DO $$
DECLARE f record; projection jsonb; prices jsonb; result jsonb; first_projection timestamptz; first_price timestamptz; revision bigint;
  hint_count bigint; broadcast_count bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  SELECT 0 INTO hint_count;
  SELECT count(*) INTO broadcast_count FROM realtime.messages WHERE topic='l1:league:'||f.league_id::text;
  projection:=pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[1,2,3,3,2,1]);
  prices:=pg_temp.refresh_price_rows(f.pick_ids,f.read_at) || jsonb_build_array(jsonb_build_object(
    'id',f.used_pick,'slot',1,'slotProjectedAt',f.read_at-interval '1 hour','priced',true,'value',700,
    'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1)));
  SELECT slot_projected_at,predicted_at INTO first_projection,first_price FROM public.draft_picks WHERE id=f.pick_ids[1];
  SELECT mark.revision INTO revision FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=f.league_id;
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at,f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='0' AND result->>'projected'='0' AND result->>'priced'='0',
    'identical replay writes no picks');
  PERFORM pg_temp.check_rules((SELECT count(*)=7 AND max(writes)=1 FROM refresh_pick_writes),'identical replay emits no row trigger');
  PERFORM pg_temp.check_rules((SELECT slot_projected_at=first_projection AND predicted_at=first_price FROM public.draft_picks WHERE id=f.pick_ids[1]),
    'identical replay preserves public freshness timestamps');
  PERFORM pg_temp.check_rules((SELECT mark.revision=2 AND mark.read_at=f.read_at AND NOT mark.updated FROM private.pick_slot_refresh_marks mark
    WHERE mark.league_id=f.league_id),'identical replay advances only the bounded no-op watermark');
  PERFORM pg_temp.check_rules((SELECT count(*)=hint_count FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks'),
    'the identical replay queues no additional pick payload');
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at-interval '1 minute',f.source);
  PERFORM pg_temp.check_rules(result->>'stale'='newer-read' AND (SELECT count(*)=7 AND max(writes)=1 FROM refresh_pick_writes),
    'an older reading cannot overwrite the watermark or its picks');
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at,f.source,p_membership:='different-members');
  PERFORM pg_temp.check_rules(result->>'stale'='membership','a changed membership fingerprint fences the publication');
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at,'newer-source');
  PERFORM pg_temp.check_rules(result->>'stale'='source','a changed value source fences the publication');
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at,f.source,p_work:=-1);
  PERFORM pg_temp.check_rules(result->>'stale'='lease','a missing or expired work lease fences the publication');
  UPDATE private.work_items SET lease_until=now()-interval '1 second' WHERE id=f.work_id;
  PERFORM pg_temp.check_rules(pg_temp.refresh_call(true,projection,prices,f.read_at,f.source)->>'stale'='lease',
    'an expired work lease fences both workers through the same RPC');
  UPDATE private.work_items SET lease_until=now()+interval '5 minutes' WHERE id=f.work_id;

  -- Omitted projections and every price dependent on them disappear together, with no null-odds interval.
  result:=pg_temp.refresh_call(true,pg_temp.refresh_projection_rows(f.pick_ids[1:3],ARRAY[1,2,3]),
    pg_temp.refresh_price_rows(f.pick_ids[1:3],f.read_at+interval '1 second'),f.read_at+interval '1 second',f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='3' AND result->>'projected'='3' AND result->>'priced'='3',
    format('omitted projections clear six projections and remove three prices in the same atomic publication; result=%s',result));
  PERFORM pg_temp.check_rules((SELECT count(*)=3 FROM public.draft_picks WHERE id=ANY(f.pick_ids[4:6])
    AND num_nonnulls(projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at,predicted_trade_value)=0),
    'removed odds and their prices clear together');
  PERFORM pg_temp.check_rules((SELECT count(*)=hint_count+1 FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks'),
    'the following changed refresh queues one more pick payload, never one per pick');
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.league_version_pending pending
    WHERE pending.league_id=f.league_id AND pending.topics@>ARRAY['inventory'] AND pending.sources@>ARRAY['draft_picks']),
    'the set-based publication preserves its single deferred league inventory version');
END;
$$;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.check_rules((SELECT count(*)=f.broadcast_count+2 FROM realtime.messages message
  CROSS JOIN refresh_fixture f WHERE message.topic='l1:league:'||f.league_id::text GROUP BY f.broadcast_count),
  'the initial full refresh and following omission cleanup each deliver one compatible league batch');
SELECT pg_temp.check_rules((SELECT count(*)=0 FROM private.league_version_pending pending
  CROSS JOIN refresh_fixture f WHERE pending.league_id=f.league_id),'the deferred league inventory and version queue flushes cleanly');
SET CONSTRAINTS ALL DEFERRED;

-- A real draft slot assigned after the compact read rejects the whole save instead of mixing old and new prices.
DO $$
DECLARE f record; result jsonb; prior_writes bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture; SELECT sum(refresh_pick_writes.writes) INTO prior_writes FROM refresh_pick_writes;
  INSERT INTO public.snake_draft_picks(draft_id,overall_pick,round,pick_in_round,member_id,draft_pick_id)
    SELECT draft_id,2,1,1,f.member_ids[1],f.pick_ids[1] FROM public.snake_draft_picks WHERE draft_pick_id=f.used_pick;
  result:=pg_temp.refresh_call(true,pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[1,2,3,3,2,1]),
    pg_temp.refresh_price_rows(f.pick_ids,f.read_at+interval '2 seconds'),f.read_at+interval '2 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'stale'='slot' AND (SELECT sum(refresh_pick_writes.writes)=prior_writes FROM refresh_pick_writes),
    'a real-slot race prevents any stale odds or price writes');
  DELETE FROM public.snake_draft_picks WHERE draft_pick_id=f.pick_ids[1];
END;
$$;

-- Pricing-only source publication retains odds and no-op freshness, updates historical prices only when the source
-- changes, and clears values explicitly for round-band fallback when the source disappears.
DO $$
DECLARE f record; result jsonb; projected timestamptz; priced timestamptz; revision bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  SELECT slot_projected_at,predicted_at INTO projected,priced FROM public.draft_picks WHERE id=f.pick_ids[1];
  result:=pg_temp.refresh_call(false,'[]',pg_temp.refresh_price_rows(f.pick_ids[1:3],f.read_at),
    f.read_at+interval '3 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='0' AND (SELECT slot_projected_at=projected AND predicted_at=priced
    FROM public.draft_picks WHERE id=f.pick_ids[1]),'identical source replay changes no odds, price or freshness');
  UPDATE private.trade_value_sync_state SET content_sha256=f.source||'-2' WHERE id;
  result:=pg_temp.refresh_call(false,'[]',pg_temp.refresh_price_rows(f.pick_ids[1:3],f.read_at),
    f.read_at+interval '4 seconds',f.source||'-2');
  PERFORM pg_temp.check_rules(result->>'updated'>'0' AND result->>'projected'='0'
    AND NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=f.pick_ids[1] AND slot_projected_at IS DISTINCT FROM projected),
    'a genuine source change reprices without rewriting slot-odds freshness');
  result:=pg_temp.refresh_call(false,'[]',pg_temp.refresh_price_rows(f.pick_ids[1:3],f.read_at),
    f.read_at+interval '3 seconds',f.source||'-2');
  PERFORM pg_temp.check_rules(result->>'stale'='newer-read','an older source worker cannot follow a newer source publication');
  SELECT mark.revision INTO revision FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=f.league_id;
  UPDATE private.trade_value_sync_state SET content_sha256=NULL WHERE id;
  result:=pg_temp.refresh_call(false,'[]',pg_temp.refresh_price_rows(f.pick_ids[1:3],f.read_at,false),
    f.read_at+interval '5 seconds',NULL);
  PERFORM pg_temp.check_rules(result->>'updated'='3' AND revision IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=ANY(f.pick_ids[1:3]) AND predicted_trade_value IS NOT NULL),
    'a missing source clears prices together for round-band fallback');
END;
$$;

-- A traded pick changes the compact membership/read fingerprint even when its id and real slot stay unchanged.
DO $$
DECLARE f record; members_before text; result jsonb; prior_writes bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  members_before:=private.pick_refresh_membership(f.league_id);
  UPDATE public.draft_picks SET current_owner_id=f.member_ids[2] WHERE id=f.pick_ids[1];
  SELECT sum(refresh_pick_writes.writes) INTO prior_writes FROM refresh_pick_writes;
  result:=pg_temp.refresh_call(true,pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[1,2,3,3,2,1]),
    pg_temp.refresh_price_rows(f.pick_ids,f.read_at+interval '6 seconds'),f.read_at+interval '6 seconds',NULL,
    p_membership:=members_before);
  PERFORM pg_temp.check_rules(result->>'stale'='membership' AND (SELECT sum(refresh_pick_writes.writes)=prior_writes FROM refresh_pick_writes),
    'a traded owner after the compact read fences the stale simulation and prices');
  UPDATE public.draft_picks SET current_owner_id=original_owner_id WHERE id=f.pick_ids[1];
END;
$$;

-- The publication's trigger scope is one transaction and cannot suppress unrelated league or ownership events.
DO $$
DECLARE f record; prior_hints bigint;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  SELECT count(*) INTO prior_hints FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks';
  PERFORM set_config('pancake.pick_slot_refresh',f.league_id::text,true);
  UPDATE public.draft_picks SET predicted_trade_value=predicted_trade_value+1 WHERE id=f.pick_ids[1];
  PERFORM pg_temp.check_rules((SELECT count(*)=prior_hints FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks'),
    'a projection-or-price-only write adds no per-pick hint');
  UPDATE public.draft_picks SET current_owner_id=f.member_ids[2] WHERE id=f.pick_ids[1];
  PERFORM pg_temp.check_rules((SELECT count(*)>prior_hints FROM private.live_hint_broadcasts pending
    CROSS JOIN LATERAL jsonb_array_elements(pending.changes) event
    WHERE pending.topic='l1:league:'||f.league_id::text AND event->'payload'->>'table'='draft_picks'),
    'an ownership write in the same league keeps its ordinary events');
END;
$$;

-- The previous two-save worker shares the optimized no-op watermark behind the same advisory lock.
DO $$
DECLARE f record; projection jsonb; prices jsonb; result jsonb; before jsonb; legacy_read timestamptz; saved_count integer;
BEGIN
  SELECT * INTO f FROM refresh_fixture;
  UPDATE private.trade_value_sync_state SET content_sha256=f.source WHERE id;
  projection:=pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[1,2,3,3,2,1]);
  prices:=pg_temp.refresh_price_rows(f.pick_ids,f.read_at+interval '10 seconds') || jsonb_build_array(jsonb_build_object(
    'id',f.used_pick,'slot',1,'slotProjectedAt',f.read_at-interval '1 hour','priced',true,'value',700,
    'odds','{"early":1,"mid":0,"late":0}'::jsonb,'bands','{"early":700,"mid":500,"late":300}'::jsonb,
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',1,'years',1)));
  result:=pg_temp.refresh_call(true,projection,prices,f.read_at+interval '10 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'stale' IS NULL,'the mixed-version fixture restores a current atomic projection');
  legacy_read:=f.read_at+interval '11 seconds';
  saved_count:=public.save_pick_slot_projections(f.league_id,
    pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[3,2,1,1,2,3]),'slot-sim-v1',legacy_read);
  PERFORM pg_temp.check_rules(saved_count=6,'the legacy projection writer remains available with the optimized database');
  result:=pg_temp.refresh_call(true,projection,pg_temp.refresh_price_rows(f.pick_ids,f.read_at+interval '12 seconds'),f.read_at+interval '12 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'stale' IS NULL AND result->>'updated'>'0',
    'the optimized writer advances the same watermark through legacy-published rows');
  SELECT jsonb_agg(to_jsonb(pick) ORDER BY pick.id) INTO before FROM public.draft_picks pick WHERE pick.league_id=f.league_id;
  result:=pg_temp.refresh_call(false,'[]','[]',f.read_at+interval '13 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='0' AND result->>'projected'='0' AND result->>'priced'='0'
    AND EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=f.league_id
      AND mark.read_at=f.read_at+interval '13 seconds' AND NOT mark.updated AND mark.picks_changed=0),
    'a real zero-change publication records only the no-op watermark');
  saved_count:=public.save_pick_slot_projections(f.league_id,
    pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[3,2,1,1,2,3]),'slot-sim-v1',f.read_at+interval '13 seconds');
  PERFORM pg_temp.check_rules(saved_count IS NULL AND before=(SELECT jsonb_agg(to_jsonb(pick) ORDER BY pick.id)
    FROM public.draft_picks pick WHERE pick.league_id=f.league_id),
    'a legacy reading through an optimized no-op cannot restore old odds or clear newer prices');
  result:=pg_temp.refresh_call(true,'[]','[]',f.read_at+interval '14 seconds',f.source);
  PERFORM pg_temp.check_rules(result->>'updated'='6' AND result->>'priced'='6',
    'a newer omission removes the legacy projections and their prices together');
  SELECT jsonb_agg(to_jsonb(pick) ORDER BY pick.id) INTO before FROM public.draft_picks pick WHERE pick.league_id=f.league_id;
  saved_count:=public.save_pick_slot_projections(f.league_id,
    pg_temp.refresh_projection_rows(f.pick_ids,ARRAY[3,2,1,1,2,3]),'slot-sim-v1',legacy_read);
  PERFORM pg_temp.check_rules(saved_count IS NULL AND before=(SELECT jsonb_agg(to_jsonb(pick) ORDER BY pick.id)
    FROM public.draft_picks pick WHERE pick.league_id=f.league_id),
    'a legacy reading older than an optimized omission cannot restore odds or replace cleared prices');
END;
$$;

-- The compact pricing reader must agree with the pre-change read across distinct pick years, not only the
-- common single-year case. The temporary function is the original contract, including nearest-year tie-breaking.
CREATE FUNCTION pg_temp.legacy_pick_prediction_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE season public.league_seasons%ROWTYPE; previous_id uuid; team_count integer; result jsonb;
BEGIN
  SELECT * INTO season FROM public.league_seasons WHERE league_id=p_league_id ORDER BY is_current DESC,season_year DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO previous_id FROM public.league_seasons
    WHERE league_id=p_league_id AND season_year<season.season_year ORDER BY season_year DESC LIMIT 1;
  SELECT count(*) INTO team_count FROM public.league_members WHERE league_id=p_league_id;
  WITH bands AS MATERIALIZED (
    SELECT * FROM public.get_dynasty_pick_values(p_league_id)
  )
  SELECT jsonb_build_object('leagueId',p_league_id,'seasonYear',season.season_year,
    'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'teamCount',team_count,
    'futurePickYears',(SELECT future_pick_years FROM public.leagues WHERE id=p_league_id),
    'previousStandings',previous_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.league_members member
      WHERE member.league_id=p_league_id AND NOT EXISTS(SELECT 1 FROM public.standings standing
        WHERE standing.league_id=p_league_id AND standing.league_season_id=previous_id AND standing.member_id=member.id)),
    'picks',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'draftYear',pick.season_year,'round',pick.round,
      'slot',slot.pick_in_round,
      'slotOdds',CASE WHEN NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1' THEN to_jsonb(pick.projected_slot_odds) END,
      'slotProjectedAt',pick.slot_projected_at,
      'bands',(SELECT jsonb_object_agg(value.tier,value.trade_value) FROM bands value
        WHERE value.round=pick.round AND value.draft_year=(SELECT band.draft_year FROM bands band
          WHERE band.round=pick.round ORDER BY abs(band.draft_year-(pick.season_year)),band.draft_year LIMIT 1))) ORDER BY pick.id),'[]'::jsonb) FROM public.draft_picks pick
      LEFT JOIN LATERAL (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND (NOT pick.is_used OR slot.pick_in_round IS NOT NULL))) INTO result;
  RETURN result;
END;
$$;
-- One late-third slot makes the full legacy payload from the actual price reading, including its band revision.
CREATE FUNCTION pg_temp.late_legacy_price(input jsonb,pick_id uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id',pick->>'id','value',(pick->'bands'->>'late')::numeric,'odds','{"early":0,"mid":0,"late":1}'::jsonb,
    'bands',pick->'bands','slot',pick->'slot','slotProjectedAt',pick->'slotProjectedAt',
    'details',jsonb_build_object('model','slot-sim-v1','expectedSlot',3,
      'years',(pick->>'draftYear')::integer-(input->>'seasonYear')::integer))
  FROM jsonb_array_elements(input->'picks') pick WHERE pick->>'id'=pick_id::text
$$;

DO $$
DECLARE fixture record; year integer; legacy jsonb; live jsonb; compact jsonb;
BEGIN
  SELECT * INTO fixture FROM refresh_fixture;
  SELECT season_year INTO year FROM public.league_seasons WHERE id=fixture.season_id;
  UPDATE public.draft_picks pick SET season_year=year+CASE WHEN index<=3 THEN 0 ELSE 2 END
    FROM (SELECT id,row_number() OVER() AS index FROM unnest(fixture.pick_ids) AS id) row WHERE pick.id=row.id;
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    VALUES(year+1,1,'early',620,false,now()),(year+1,1,'mid',440,false,now()),(year+1,1,'late',260,false,now())
    ON CONFLICT(draft_year,round,tier) DO UPDATE SET trade_value=EXCLUDED.trade_value;
  legacy:=pg_temp.legacy_pick_prediction_inputs(fixture.league_id);
  live:=public.get_pick_prediction_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules(live IS NOT NULL AND (SELECT count(DISTINCT item->>'draftYear')=2
    FROM jsonb_array_elements(live->'picks') item),'the legacy-read parity fixture covers two current band years and a historical real-slot pick');
  PERFORM pg_temp.check_rules(live-'readAt'-'membership'-'eligibilityRevision'=legacy,
    'the compact pricing read exactly preserves the legacy read across multiple pick years');
  SELECT season.season_year+league.future_pick_years+1 INTO year
    FROM public.league_seasons season JOIN public.leagues league ON league.id=fixture.league_id WHERE season.id=fixture.season_id;
  INSERT INTO public.draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
    VALUES(fixture.league_id,year,1,fixture.member_ids[1],fixture.member_ids[1]);
  INSERT INTO public.draft_pick_swaps(league_id,season_year,round,holder_member_id,counterparty_member_id)
    VALUES(fixture.league_id,year,1,fixture.member_ids[1],fixture.member_ids[2]);
  compact:=public.get_pick_slot_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules(jsonb_array_length(compact->'picks')=6 AND compact->'swaps'='[]'::jsonb
    AND (SELECT count(*)=8 FROM jsonb_array_elements(compact->'pricing'->'picks')),
    'the model receives only its configured year window while historical pricing still includes older and farther picks');
  UPDATE public.leagues SET deleted_at=now() WHERE id=fixture.league_id;
  live:=private.pick_pricing_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules(live IS NOT NULL AND jsonb_array_length(live->'picks')=8,
    'soft-deleted leagues keep their legacy pricing-read scope until eligibility and completion change together');
  compact:=public.get_pick_slot_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules(compact IS NULL
    AND (SELECT count(*)=1 FROM jsonb_array_elements(live->'picks') pick WHERE pick.value->>'slot'='1')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(live->'picks') pick
      WHERE pick.value->>'slot' IS NULL AND pick.value->>'slotOdds' IS NULL AND pick.value->'bands' IS NOT NULL
        AND (pick.value->>'draftYear')::integer BETWEEN (live->>'seasonYear')::integer-(live->>'previousStandings')::boolean::integer
          AND (live->>'seasonYear')::integer+(live->>'futurePickYears')::integer-1),
    'deleted-league fallback starts from an unavailable projection, a real slot and an eligible missing-odds pick');
  UPDATE public.leagues SET deleted_at=NULL WHERE id=fixture.league_id;
END;
$$;

-- A roster move can change the third-round floor without changing the provider hash, real slot or odds timestamp.
-- Capture the old worker's complete payload, publish a price-only revision, then deliver that delayed legacy save.
DO $$
DECLARE fixture record; old_input jsonb; new_input jsonb; old_late numeric; saved integer; target uuid:=gen_random_uuid();
  result jsonb; fractional jsonb;
BEGIN
  SELECT * INTO fixture FROM refresh_fixture;
  SELECT season_year INTO old_late FROM public.league_seasons WHERE id=fixture.season_id;
  INSERT INTO public.draft_picks(id,league_id,season_year,round,original_owner_id,current_owner_id,
    projected_slot,projected_slot_odds,slot_projection_version,slot_projected_at)
    SELECT target,fixture.league_id,old_late::integer,3,fixture.member_ids[1],fixture.member_ids[1],
      3,'{0,0,1}','slot-sim-v1',fixture.read_at+interval '14 seconds';
  INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
    SELECT old_late::integer,3,tier,500,false,now() FROM unnest(ARRAY['early','mid','late']) tier
    ON CONFLICT(draft_year,round,tier) DO UPDATE SET trade_value=excluded.trade_value;
  old_input:=public.get_pick_prediction_inputs(fixture.league_id);
  old_late:=(SELECT (pick->'bands'->>'late')::numeric FROM jsonb_array_elements(old_input->'picks') pick
    WHERE pick->>'id'=target::text);
  PERFORM pg_temp.check_rules(old_late=500,'the late-writer fixture starts with the real five-hundred third-round floor');
  UPDATE public.dynasty_pick_values SET trade_value=old_late+100
    WHERE draft_year=(SELECT pick.season_year FROM public.draft_picks pick WHERE pick.id=target) AND round=3 AND tier='late';
  new_input:=public.get_pick_prediction_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules((SELECT (pick->'bands'->>'late')::numeric=old_late+100
    FROM jsonb_array_elements(new_input->'picks') pick WHERE pick->>'id'=target::text),
    'the fixture changes the third-round floor without changing source, slot or projection timestamp');
  PERFORM pg_temp.check_rules(pg_temp.refresh_call(false,'[]',jsonb_build_array(pg_temp.late_legacy_price(new_input,target)||'{"priced":true}'::jsonb),
      (new_input->>'readAt')::timestamptz,new_input->>'sourceVersion')->>'updated'='1','the optimized price-only publication takes the new third-round floor');
  saved:=public.save_pick_predictions(fixture.league_id,jsonb_build_array(pg_temp.late_legacy_price(old_input,target)),old_input->>'sourceVersion');
  PERFORM pg_temp.check_rules(saved=0 AND (SELECT predicted_trade_value=old_late+100 FROM public.draft_picks WHERE id=target),
    'a late legacy price save is skipped instead of restoring its older third-round floor');
  PERFORM pg_temp.check_rules((SELECT writes=1 FROM refresh_pick_writes WHERE pick_id=target),
    'the skipped legacy price save performs no hidden row write');
  new_input:=public.get_pick_prediction_inputs(fixture.league_id);
  saved:=public.save_pick_predictions(fixture.league_id,jsonb_build_array(pg_temp.late_legacy_price(new_input,target)),new_input->>'sourceVersion');
  PERFORM pg_temp.check_rules(saved=1 AND (SELECT predicted_trade_value=old_late+100 AND (predicted_value_bands->>'late')::numeric=old_late+100
    FROM public.draft_picks WHERE id=target),'a successful legacy price reread publishes the newer bands with the unchanged RPC signature');
  PERFORM pg_temp.check_rules((SELECT writes=2 FROM refresh_pick_writes WHERE pick_id=target),
    'the legacy reread writes once after the skipped stale payload');

  -- The optimized reader captured old_input before that successful legacy write, with the same projection timestamp.
  result:=pg_temp.refresh_call(false,'[]',jsonb_build_array(pg_temp.late_legacy_price(old_input,target)||'{"priced":true}'::jsonb),
    (old_input->>'readAt')::timestamptz,old_input->>'sourceVersion');
  PERFORM pg_temp.check_rules(result->>'stale'='bands' AND (SELECT predicted_trade_value=old_late+100 FROM public.draft_picks WHERE id=target)
    AND (SELECT writes=2 FROM refresh_pick_writes WHERE pick_id=target),
    'an earlier optimized read cannot undo a newer legacy price after a roster-driven band change');

  -- 36,000/(12*17) retains more SQL numeric precision than the old JavaScript worker sends back. The larger roster
  -- keeps the synthetic third-round replacement floor below that value, isolating wire precision from floor behavior.
  UPDATE public.leagues SET roster_size=200 WHERE id=fixture.league_id;
  UPDATE public.dynasty_pick_values SET trade_value=36000.0/(12*17)
    WHERE draft_year=(SELECT pick.season_year FROM public.draft_picks pick WHERE pick.id=target) AND round=3;
  new_input:=public.get_pick_prediction_inputs(fixture.league_id);
  PERFORM pg_temp.check_rules((SELECT (pick->'bands'->>'late')::numeric=36000.0/(12*17)
    FROM jsonb_array_elements(new_input->'picks') pick WHERE pick->>'id'=target::text),
    'the precision fixture reads the exact fractional third-round floor');
  fractional:=pg_temp.late_legacy_price(new_input,target) || jsonb_build_object('value',176.47058823529412,
    'bands','{"early":176.47058823529412,"mid":176.47058823529412,"late":176.47058823529412}'::jsonb);
  saved:=public.save_pick_predictions(fixture.league_id,jsonb_build_array(fractional),new_input->>'sourceVersion');
  PERFORM pg_temp.check_rules(saved=1 AND (SELECT predicted_trade_value=176.47058823529412::numeric
    AND predicted_value_bands='{"early":176.47058823529412,"mid":176.47058823529412,"late":176.47058823529412}'::jsonb
    FROM public.draft_picks WHERE id=target),'the old worker saves its fractional wire value without rounding stored bands');
  saved:=public.save_pick_predictions(fixture.league_id,jsonb_build_array(pg_temp.late_legacy_price(old_input,target)),old_input->>'sourceVersion');
  PERFORM pg_temp.check_rules(saved=0 AND (SELECT predicted_trade_value=176.47058823529412::numeric AND writes=3
    FROM public.draft_picks JOIN refresh_pick_writes ON id=pick_id WHERE id=target),
    'a genuinely changed band still rejects the old payload after the fractional save');
END;
$$;

SELECT pg_temp.check_rules(NOT has_function_privilege(role,'public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint,bigint)','EXECUTE')
  AND NOT has_function_privilege(role,'private.pick_pricing_inputs(uuid,uuid,integer,text)','EXECUTE')
  AND NOT has_function_privilege(role,'private.pick_refresh_membership(uuid)','EXECUTE'),role||' cannot publish pick refreshes')
FROM unnest(ARRAY['anon','authenticated']) role;
SELECT pg_temp.check_rules(has_function_privilege('service_role','public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint,bigint)','EXECUTE'),
  'the service role can run the atomic pick refresh');
SELECT pg_temp.check_rules((SELECT retention_rule='One cascading watermark per league; no retention worker' AND worker IS NULL
    AND EXISTS(SELECT 1 FROM private.retention_status status WHERE status.relation_name=rule.relation_name)
  FROM private.retention_rules rule WHERE relation_name='private.pick_slot_refresh_marks'),
  'the bounded watermark has its retention rule and status registration without a retention worker');
SELECT count(*) AS checks_passed FROM rules_checks;
ROLLBACK;
