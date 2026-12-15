-- A drop or a rookie pick failed at its lock limit while the minute dispatcher walked forecasts, because the walk ran
-- for up to a second and the turn kept its locks until it ended. The forecast step also took a league's request row
-- before the league, the opposite of a roster write, so a drop holding the league made the step fail.
\set ON_ERROR_STOP on
\ir dispatcher-support.sql
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE way_fixture(key text PRIMARY KEY,id uuid);
CREATE FUNCTION pg_temp.f(p_key text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM way_fixture WHERE key=p_key $$;
DO $$
DECLARE w record; m record; day date:=(now() AT TIME ZONE 'America/New_York')::date; player uuid; rostered uuid;
  draft_league uuid:=gen_random_uuid(); ua uuid:=gen_random_uuid(); ub uuid:=gen_random_uuid();
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); prior uuid:=gen_random_uuid(); current uuid:=gen_random_uuid();
  rookie uuid:=gen_random_uuid(); second_rookie uuid:=gen_random_uuid(); week integer;
BEGIN
  -- Two in-season leagues with a matchup in each of the next three weeks, which the forecast step walks one at a time.
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
    VALUES(9591,1,day-1,day+5),(9591,2,day+6,day+12),(9591,3,day+13,day+19)
    ON CONFLICT(season_year,week_number) DO UPDATE SET week_start=EXCLUDED.week_start,week_end=EXCLUDED.week_end;
  SELECT * INTO w FROM pg_temp.rules_fixture(2,9591);
  SELECT * INTO m FROM pg_temp.rules_fixture(2,9591);
  FOREACH week IN ARRAY ARRAY[1,2,3] LOOP
    INSERT INTO public.matchups(league_id,league_season_id,week_number,home_member_id,away_member_id)
      VALUES(w.league_id,w.season_id,week,w.member_ids[1],w.member_ids[2]),(m.league_id,m.season_id,week,m.member_ids[1],m.member_ids[2]);
  END LOOP;
  INSERT INTO public.players(first_name,last_name,years_exp) VALUES('Gives','Way',3) RETURNING id INTO player;
  INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
    VALUES(w.league_id,w.season_id,w.member_ids[1],player,'draft') RETURNING id INTO rostered;
  -- A league in use already has its hint row, so a new hint updates it and checks no foreign key.
  INSERT INTO public.league_change_hints(league_id,topic,revision,updated_at)
    VALUES(w.league_id,'inventory',1,now()-interval '1 hour') ON CONFLICT DO NOTHING;
  PERFORM private.queue_matchup_forecasts(w.league_id);
  PERFORM private.queue_matchup_forecasts(m.league_id);
  -- The drop's league has waited longest, so the forecast step reaches it first.
  UPDATE private.forecast_refresh_requests SET available_at=now()-interval '2 minutes' WHERE scope='league:'||w.league_id;
  UPDATE private.forecast_refresh_requests SET available_at=now()-interval '1 minute' WHERE scope='league:'||m.league_id;

  -- A league in its rookie draft, with its first pick on the clock.
  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
    VALUES(ua,'authenticated','authenticated',ua||'@example.test','x',now(),'{}','{}',now(),now()),
          (ub,'authenticated','authenticated',ub||'@example.test','x',now(),'{}','{}',now(),now());
  INSERT INTO public.leagues(id,name,slug,commissioner_id,status,roster_size,taxi_slots,rookie_draft_order)
    VALUES(draft_league,'Gives way draft',draft_league::text,ua,'offseason',3,1,'linear');
  INSERT INTO public.league_members(id,league_id,user_id,role,team_name)
    VALUES(a,draft_league,ua,'commissioner','Alpha'),(b,draft_league,ub,'manager','Beta');
  INSERT INTO public.league_seasons(id,league_id,season_year,is_current) VALUES(prior,draft_league,2086,false),(current,draft_league,2087,true);
  INSERT INTO public.standings(league_id,league_season_id,member_id,week_number,wins,losses,ties,points_for)
    VALUES(draft_league,prior,a,20,2,18,0,1000),(draft_league,prior,b,20,18,2,0,2000);
  INSERT INTO public.players(id,first_name,last_name,position,eligible_positions,years_exp,nba_id,draft_status,draft_year,draft_round,draft_overall_pick)
    VALUES(rookie,'Gives','Rookie',('SF')::public.nba_position,ARRAY['SF'],0,'gives-way-'||rookie,'drafted',2086,1,1),
          (second_rookie,'Gives','Second',('SF')::public.nba_position,ARRAY['SF'],0,'gives-way-'||second_rookie,'drafted',2086,1,2);
  INSERT INTO public.draft_picks(league_id,season_year,round,original_owner_id,current_owner_id) VALUES(draft_league,2086,1,a,a),(draft_league,2086,1,b,b);
  PERFORM set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','service_role',true);
  PERFORM public.start_rookie_draft_atomic(draft_league,1,false,3600,'pause_draft');
  INSERT INTO public.league_change_hints(league_id,topic,revision,updated_at)
    VALUES(draft_league,'inventory',1,now()-interval '1 hour') ON CONFLICT DO NOTHING;

  INSERT INTO way_fixture VALUES('drop league',w.league_id),('drop season',w.season_id),('drop user',w.user_ids[1]),('rostered',rostered),
    ('walk league',m.league_id),('player',player),('draft league',draft_league),('draft',(SELECT id FROM public.drafts WHERE league_id=draft_league AND NOT is_mock)),
    ('pick member',a),('pick user',ua),('rookie',rookie),('second rookie',second_rookie);
  INSERT INTO way_fixture SELECT 'walk user '||n,m.user_ids[n] FROM generate_series(1,2) n;
  INSERT INTO way_fixture SELECT 'drop user '||n,w.user_ids[n] FROM generate_series(1,2) n;
  INSERT INTO way_fixture VALUES('draft user b',ub);
END;
$$;
COMMIT;

-- The cron job's limits. Each turn is rolled back, so every scenario starts from the fixture.
CREATE FUNCTION pg_temp.begin_turn() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  -- Forecast work another test left due, such as an all-leagues request, would take the walk's first matchup.
  PERFORM extensions.dblink_exec('dispatcher',format($sql$
    BEGIN;
    SET LOCAL statement_timeout='5s';
    SET LOCAL lock_timeout='250ms';
    SET LOCAL app.supabase_url='http://127.0.0.1:1';
    SET LOCAL app.edge_internal_token='gives-way-fixture';
    DELETE FROM private.work_items;
    DELETE FROM private.forecast_refresh_requests WHERE league_id IS DISTINCT FROM %L AND league_id IS DISTINCT FROM %L;
    DELETE FROM private.matchup_forecast_expiries;
  $sql$,pg_temp.f('drop league'),pg_temp.f('walk league')));
END;
$$;
-- The turn's first step publishes a league's hints, which leaves it holding that league and its screen refresh row.
CREATE FUNCTION pg_temp.publish_hint(p_league uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM extensions.dblink_exec('dispatcher',format('INSERT INTO private.league_hint_pending(league_id) VALUES(%L)',p_league));
  PERFORM pg_temp.ask('dispatcher','SELECT private.flush_league_inventory_hints(1000)');
END;
$$;
-- The forecast step as the dispatcher runs it: one forecast-inputs item, which walks until it is done or a second passes.
CREATE FUNCTION pg_temp.run_forecast_step() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM extensions.dblink_exec('dispatcher',$sql$
    DO $do$ BEGIN PERFORM private.work_enqueue('forecast-inputs','gives-way',now(),'{"schedulerChunk":"forecasts"}'); END $do$ $sql$);
  RETURN pg_temp.ask('dispatcher',$sql$
    SELECT count(*) FROM (SELECT private.work_execute(item.id,item.lease_token) FROM private.work_claim(1) item) ran$sql$);
END;
$$;
CREATE FUNCTION pg_temp.walk_state(p_league uuid) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dispatcher',format($sql$
    SELECT COALESCE((SELECT concat_ws(' ',CASE WHEN available_at<=now() THEN 'due' ELSE 'later' END,
        (SELECT count(*) FROM public.matchups WHERE league_id=%1$L AND id<=request.after_matchup_id)::text)
      FROM private.forecast_refresh_requests request WHERE scope='league:'||%1$L),'walked')$sql$,p_league));
$$;
CREATE FUNCTION pg_temp.wait_on_dispatcher(p_session text,p_waiter integer,p_dispatcher integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE outcome text;
BEGIN
  PERFORM pg_temp.wait_until_blocked(p_waiter,p_dispatcher,p_session);
  IF extensions.dblink_is_busy(p_session)=0 THEN
    SELECT done INTO outcome FROM extensions.dblink_get_result(p_session,false) AS t(done text);
    RAISE EXCEPTION 'FAIL: the % finished without waiting on the dispatcher (%)',p_session,COALESCE(outcome,extensions.dblink_error_message(p_session));
  END IF;
END;
$$;

-- A drop locks its league first. The forecast step now leaves that league instead of failing at its lock limit.
DO $$
DECLARE walked text; held text;
BEGIN
  PERFORM pg_temp.connect('drop'),pg_temp.connect('dispatcher');
  PERFORM extensions.dblink_exec('drop',$sql$BEGIN; SET LOCAL lock_timeout='500ms'$sql$);
  PERFORM pg_temp.ask('drop',format('SELECT id::text FROM public.leagues WHERE id=%L FOR UPDATE',pg_temp.f('drop league')));
  PERFORM pg_temp.begin_turn();
  BEGIN
    walked:=pg_temp.ask('dispatcher',$sql$
      SELECT count(*) FROM generate_series(1,20) step WHERE (private.complete_forecast_input_chunk()->>'remaining')::boolean$sql$);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'FAIL: the forecast step waits on a league that a drop holds (%)',SQLERRM;
  END;
  held:=pg_temp.walk_state(pg_temp.f('drop league'));
  walked:=pg_temp.walk_state(pg_temp.f('walk league'));
  PERFORM pg_temp.check_rules(held='due 0' AND walked='walked',
    format('the forecast step walks another league and leaves the one a drop holds due (%s, %s)',held,walked));
  PERFORM extensions.dblink_exec('drop','ROLLBACK');
  PERFORM pg_temp.ask('dispatcher',$sql$
    SELECT count(*) FROM generate_series(1,20) step WHERE (private.complete_forecast_input_chunk()->>'remaining')::boolean$sql$);
  PERFORM pg_temp.check_rules(pg_temp.walk_state(pg_temp.f('drop league'))='walked',
    'a later walk takes the league once the drop ends');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('dispatcher');
END;
$$;

-- A drop waits on the league that the turn's hint step holds. The forecast walk stops after its current matchup.
DO $$
DECLARE drop_pid integer; dispatcher_pid integer; walked text; pending text;
BEGIN
  drop_pid:=pg_temp.connect('drop');
  dispatcher_pid:=pg_temp.connect('dispatcher');
  PERFORM pg_temp.begin_turn();
  PERFORM extensions.dblink_exec('dispatcher',format('DELETE FROM private.forecast_refresh_requests WHERE scope=%L',
    'league:'||pg_temp.f('drop league')));
  PERFORM pg_temp.publish_hint(pg_temp.f('drop league'));
  PERFORM extensions.dblink_exec('drop',format($sql$BEGIN; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='5s';
    SET LOCAL request.jwt.claim.sub=%L;$sql$,pg_temp.f('drop user')));
  PERFORM extensions.dblink_send_query('drop',format('SELECT public.drop_player_atomic(%L)',pg_temp.f('rostered')));
  PERFORM pg_temp.wait_on_dispatcher('drop',drop_pid,dispatcher_pid);
  PERFORM pg_temp.check_rules(pg_temp.run_forecast_step()='1','the dispatcher runs the forecast step while a drop waits');
  walked:=pg_temp.walk_state(pg_temp.f('walk league'));
  pending:=pg_temp.ask('dispatcher',$sql$SELECT count(*) FROM private.work_items WHERE kind='forecast-inputs' AND status='pending'$sql$);
  PERFORM pg_temp.check_rules(walked='due 1' AND pending='1',
    format('a drop waiting on the turn stops the forecast walk after one matchup and leaves the rest due (%s, %s pending)',walked,pending));
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM * FROM extensions.dblink_get_result('drop') AS t(done text);
  PERFORM * FROM extensions.dblink_get_result('drop') AS t(done text);
  PERFORM extensions.dblink_exec('drop','COMMIT');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.roster_players WHERE id=pg_temp.f('rostered')),
    'the drop saves once the turn ends');
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('dispatcher');
END;
$$;

-- A rookie pick waits on the screen refresh row that the turn's hint step holds, and the walk stops the same way.
DO $$
DECLARE pick_pid integer; dispatcher_pid integer; walked text;
BEGIN
  pick_pid:=pg_temp.connect('pick');
  dispatcher_pid:=pg_temp.connect('dispatcher');
  PERFORM pg_temp.begin_turn();
  PERFORM extensions.dblink_exec('dispatcher',format('DELETE FROM private.forecast_refresh_requests WHERE scope=%L',
    'league:'||pg_temp.f('drop league')));
  PERFORM pg_temp.publish_hint(pg_temp.f('draft league'));
  PERFORM extensions.dblink_exec('pick',format($sql$BEGIN; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='5s';
    SET LOCAL request.jwt.claim.sub=%L; SET LOCAL request.jwt.claim.role='authenticated';$sql$,pg_temp.f('pick user')));
  PERFORM extensions.dblink_send_query('pick',format($sql$SELECT public.make_rookie_selection_atomic(%L,%L,%L,'active','{}',1)$sql$,
    pg_temp.f('draft'),pg_temp.f('pick member'),pg_temp.f('rookie')));
  PERFORM pg_temp.wait_on_dispatcher('pick',pick_pid,dispatcher_pid);
  PERFORM pg_temp.check_rules(pg_temp.run_forecast_step()='1','the dispatcher runs the forecast step while a pick waits');
  walked:=pg_temp.walk_state(pg_temp.f('walk league'));
  PERFORM pg_temp.check_rules(walked='due 1',
    format('a rookie pick waiting on the turn stops the forecast walk after one matchup (%s)',walked));
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM * FROM extensions.dblink_get_result('pick') AS t(done text);
  PERFORM * FROM extensions.dblink_get_result('pick') AS t(done text);
  PERFORM extensions.dblink_exec('pick','COMMIT');
  PERFORM pg_temp.check_rules((SELECT player_id=pg_temp.f('rookie') FROM public.snake_draft_picks
      WHERE draft_id=pg_temp.f('draft') AND overall_pick=1)
    AND EXISTS(SELECT 1 FROM public.roster_players WHERE league_id=pg_temp.f('draft league') AND player_id=pg_temp.f('rookie')),
    'the pick saves once the turn ends');
  PERFORM extensions.dblink_disconnect('pick'),extensions.dblink_disconnect('dispatcher');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
BEGIN;
DELETE FROM private.league_hint_pending WHERE league_id IN (SELECT id FROM way_fixture WHERE key LIKE '% league');
DELETE FROM private.league_version_pending WHERE league_id IN (SELECT id FROM way_fixture WHERE key LIKE '% league');
-- A draft order row holds its member, so the draft goes before its league, and the league pick the rookie took
-- names that draft until it is cleared.
UPDATE public.draft_picks SET rookie_draft_id=NULL WHERE league_id IN (SELECT id FROM way_fixture WHERE key LIKE '% league');
DELETE FROM public.drafts WHERE league_id IN (SELECT id FROM way_fixture WHERE key LIKE '% league');
DELETE FROM public.leagues WHERE id IN (SELECT id FROM way_fixture WHERE key LIKE '% league');
DELETE FROM public.players WHERE id IN (SELECT id FROM way_fixture WHERE key IN ('player','rookie','second rookie'));
DELETE FROM auth.users WHERE id IN (SELECT id FROM way_fixture WHERE key LIKE '% user%');
DELETE FROM public.season_weeks WHERE season_year=9591;
COMMIT;
