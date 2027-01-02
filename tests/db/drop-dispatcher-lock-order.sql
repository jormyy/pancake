-- Postgres ended a roster drop with "deadlock detected" because the minute dispatcher held its league's screen refresh row
-- and wanted the league row, which the drop already held. Both must lock the league first, whichever of them starts first.
\set ON_ERROR_STOP on
\ir dispatcher-support.sql
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE order_fixture(scenario text PRIMARY KEY,league_id uuid,season_id uuid,user_ids uuid[],player_id uuid,
  roster_player_id uuid,publication_id uuid);
DO $$
DECLARE f record; scenario text; player uuid; rostered uuid; publication uuid;
BEGIN
  FOREACH scenario IN ARRAY ARRAY['drop first','dispatcher first','separate requests'] LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2,9574);
    INSERT INTO public.players(first_name,last_name,years_exp) VALUES('Lock','Order',3) RETURNING id INTO player;
    INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
      VALUES(f.league_id,f.season_id,f.member_ids[1],player,'draft') RETURNING id INTO rostered;
    INSERT INTO public.league_seasons(league_id,season_year,is_current) VALUES(f.league_id,9573,false);
    -- A league in use already has these hint rows, so a new hint updates one and checks no foreign key.
    INSERT INTO public.league_change_hints(league_id,topic,revision,updated_at)
      VALUES(f.league_id,'inventory',1,now()-interval '1 hour'),(f.league_id,'score',1,now()-interval '1 hour') ON CONFLICT DO NOTHING;
    INSERT INTO private.league_hint_pending(league_id) VALUES(f.league_id);
    INSERT INTO private.player_stats_hint_pending(league_id) VALUES(f.league_id);
    INSERT INTO private.league_version_pending(transaction_id,league_id,topics,sources) VALUES('3',f.league_id,ARRAY['score'],ARRAY['matchups']);
    INSERT INTO private.trade_publications(transaction_id,league_id,topics,sources) VALUES('3',f.league_id,ARRAY['trade'],ARRAY['trades'])
      RETURNING id INTO publication;
    INSERT INTO order_fixture VALUES(scenario,f.league_id,f.season_id,f.user_ids,player,rostered,publication);
  END LOOP;
END;
$$;
COMMIT;
-- Every dispatcher step that locks a screen refresh row has work for each league: hints, a saved version, a trade
-- publication, a season with no row yet, and a first refresh, whose new standings rows lock the league by foreign key.
DELETE FROM private.screen_refresh_queue queued USING order_fixture f
  WHERE queued.league_id=f.league_id AND queued.league_season_id<>f.season_id;
UPDATE private.screen_refresh_queue queued SET available_at='infinity' FROM order_fixture f WHERE queued.league_season_id=f.season_id;
-- A turn refreshes one league, the one that has waited longest.
PREPARE make_next(text) AS UPDATE private.screen_refresh_queue SET available_at=now(),
    changed_at=(SELECT min(changed_at)-interval '1 day' FROM private.screen_refresh_queue)
  WHERE league_season_id=(SELECT season_id FROM order_fixture WHERE scenario=$1);

CREATE FUNCTION pg_temp.start_drop(f order_fixture,p_lock_timeout text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM extensions.dblink_exec('drop',format($sql$
    BEGIN;
    SET LOCAL statement_timeout='8s';
    SET LOCAL lock_timeout=%L;
    SET LOCAL request.jwt.claim.sub=%L;
  $sql$,p_lock_timeout,f.user_ids[1]));
END;
$$;
-- drop_player_atomic takes these two locks before it deletes the roster row and reaches the screen refresh row.
CREATE FUNCTION pg_temp.take_first_drop_locks(f order_fixture) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM * FROM extensions.dblink('drop',format('SELECT id FROM public.leagues WHERE id=%L FOR UPDATE',f.league_id)) AS t(id uuid);
  PERFORM * FROM extensions.dblink('drop',format('SELECT id FROM public.league_seasons WHERE id=%L FOR UPDATE',f.season_id)) AS t(id uuid);
END;
$$;
CREATE FUNCTION pg_temp.refresh_outcome() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('dispatcher',$sql$SELECT string_agg(concat_ws(': ',status,last_error),'; ') FROM private.work_items WHERE kind='refresh-views'$sql$);
$$;

-- The cron job's 250 ms limit hides a wrong order in a step that gives up its locks at the limit and leaves the work for
-- later. Without that limit, a step that holds a row the drop needs makes the drop fail.
DO $$
DECLARE f order_fixture; step text; drop_pid integer; dispatcher_pid integer;
BEGIN
  SELECT * INTO f FROM order_fixture WHERE scenario='drop first';
  drop_pid:=pg_temp.connect('drop');
  dispatcher_pid:=pg_temp.connect('dispatcher');
  FOREACH step IN ARRAY ARRAY['flush_player_stats_hints()','flush_league_inventory_hints(1000)','flush_deferred_league_versions(1000)',
    format('publish_trade_changes(%L)',f.publication_id),'enqueue_screen_views(now())'] LOOP
    PERFORM pg_temp.start_drop(f,'500ms');
    PERFORM pg_temp.take_first_drop_locks(f);
    PERFORM pg_temp.start_dispatcher(f.publication_id,'0');
    PERFORM extensions.dblink_send_query('dispatcher','SELECT private.'||step);
    PERFORM pg_temp.wait_until_blocked(dispatcher_pid,drop_pid,'dispatcher');
    BEGIN
      PERFORM pg_temp.ask('drop',format('SELECT public.drop_player_atomic(%L)',f.roster_player_id));
      PERFORM extensions.dblink_exec('drop','SET CONSTRAINTS ALL IMMEDIATE');
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'FAIL: % holds a row that a drop in progress needs (%)',step,SQLERRM;
    END;
    PERFORM extensions.dblink_exec('drop','ROLLBACK');
    PERFORM * FROM extensions.dblink_get_result('dispatcher') AS t(done text);
    PERFORM * FROM extensions.dblink_get_result('dispatcher') AS t(done text);
    PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  END LOOP;
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('dispatcher');
END;
$$;

EXECUTE make_next('drop first');
DO $$
DECLARE f order_fixture; outcome text;
BEGIN
  SELECT * INTO f FROM order_fixture WHERE scenario='drop first';
  PERFORM pg_temp.connect('drop'),pg_temp.connect('dispatcher');
  PERFORM pg_temp.start_drop(f,'500ms');
  PERFORM pg_temp.take_first_drop_locks(f);
  PERFORM pg_temp.start_dispatcher(f.publication_id);
  PERFORM pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
  outcome:=pg_temp.refresh_outcome();
  PERFORM pg_temp.check_rules(outcome='succeeded','a drop in progress does not fail the dispatcher''s refresh turn ('||COALESCE(outcome,'no turn')||')');
  PERFORM pg_temp.ask('drop',format('SELECT public.drop_player_atomic(%L)',f.roster_player_id));
  PERFORM extensions.dblink_exec('drop','COMMIT');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.roster_players WHERE id=f.roster_player_id),
    'the drop finishes while the dispatcher is still running');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');

  PERFORM pg_temp.start_dispatcher(f.publication_id);
  PERFORM pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
  PERFORM pg_temp.check_rules(pg_temp.ask('dispatcher',format($sql$
    SELECT (SELECT count(*)=2 FROM public.standings_current WHERE league_season_id=%1$L)
      AND NOT (SELECT dirty FROM private.screen_refresh_queue WHERE league_season_id=%1$L)
      AND NOT EXISTS(SELECT 1 FROM private.league_hint_pending WHERE league_id=%2$L)
      AND NOT EXISTS(SELECT 1 FROM private.player_stats_hint_pending WHERE league_id=%2$L)
      AND NOT EXISTS(SELECT 1 FROM private.league_version_pending WHERE league_id=%2$L AND transaction_id='3')
      AND NOT EXISTS(SELECT 1 FROM private.trade_publications WHERE league_id=%2$L)
      AND (SELECT count(*)=2 FROM private.screen_refresh_queue WHERE league_id=%2$L)
  $sql$,f.season_id,f.league_id))='t','the next turn catches up on everything the drop held back');
  PERFORM extensions.dblink_exec('dispatcher','SET CONSTRAINTS ALL IMMEDIATE');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('dispatcher');
END;
$$;

EXECUTE make_next('dispatcher first');
DO $$
DECLARE f order_fixture; outcome text; ran text; drop_pid integer; dispatcher_pid integer;
BEGIN
  SELECT * INTO f FROM order_fixture WHERE scenario='dispatcher first';
  drop_pid:=pg_temp.connect('drop');
  dispatcher_pid:=pg_temp.connect('dispatcher');
  PERFORM pg_temp.start_dispatcher(f.publication_id);
  -- dispatch_work publishes hints first, so stopping after that step leaves it holding the league's screen refresh row.
  PERFORM pg_temp.ask('dispatcher','SELECT private.flush_league_inventory_hints(1000)');
  PERFORM pg_temp.start_drop(f,'5s');
  PERFORM extensions.dblink_send_query('drop',format('SELECT public.drop_player_atomic(%L)',f.roster_player_id));
  PERFORM pg_temp.wait_until_blocked(drop_pid,dispatcher_pid);
  -- The drop already waits, so the turn stops after its first item, which is not the refresh.
  ran:=pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
  outcome:=pg_temp.refresh_outcome();
  PERFORM pg_temp.check_rules(outcome='pending' AND ran='1',
    'a turn that a drop waits on runs one item and leaves the refresh of its league due ('||COALESCE(outcome,'no turn')||', '||COALESCE(ran,'no')||' items)');
  PERFORM extensions.dblink_exec('dispatcher','SET CONSTRAINTS ALL IMMEDIATE');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM * FROM extensions.dblink_get_result('drop') AS t(done text);
  PERFORM * FROM extensions.dblink_get_result('drop') AS t(done text);
  PERFORM extensions.dblink_exec('drop','COMMIT');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.roster_players WHERE id=f.roster_player_id),
    'the drop finishes once the dispatcher ends');
  PERFORM pg_temp.start_dispatcher(f.publication_id);
  PERFORM pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
  outcome:=pg_temp.refresh_outcome();
  PERFORM pg_temp.check_rules(outcome='succeeded' AND pg_temp.ask('dispatcher',
    format('SELECT count(*) FROM public.standings_current WHERE league_season_id=%L',f.season_id))='2',
    'the next turn completes the refresh that the drop waited past ('||COALESCE(outcome,'no turn')||')');
  PERFORM extensions.dblink_exec('dispatcher','SET CONSTRAINTS ALL IMMEDIATE');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('dispatcher');
END;
$$;

-- The refresh-views function claims and completes a refresh in two requests, so nothing holds the league between them.
EXECUTE make_next('separate requests');
DO $$
DECLARE f order_fixture; claim jsonb; completed text; drop_pid integer; worker_pid integer;
BEGIN
  SELECT * INTO f FROM order_fixture WHERE scenario='separate requests';
  drop_pid:=pg_temp.connect('drop');
  worker_pid:=pg_temp.connect('worker');
  claim:=pg_temp.ask('worker',$sql$SELECT public.view_refresh_work(p_params:='{"operation":"claim"}')->0$sql$)::jsonb;
  PERFORM pg_temp.check_rules((claim->>'seasonId')::uuid=f.season_id,'the worker claims the league');
  PERFORM pg_temp.start_drop(f,'500ms');
  PERFORM pg_temp.take_first_drop_locks(f);
  PERFORM extensions.dblink_send_query('worker',format('SELECT public.view_refresh_work(p_league_id:=%L,p_params:=%L)',
    f.league_id,claim||'{"operation":"complete"}'));
  PERFORM pg_temp.wait_until_blocked(worker_pid,drop_pid);
  PERFORM pg_temp.ask('drop',format('SELECT public.drop_player_atomic(%L)',f.roster_player_id));
  PERFORM extensions.dblink_exec('drop','COMMIT');
  SELECT value INTO completed FROM extensions.dblink_get_result('worker') AS t(value text);
  PERFORM pg_temp.check_rules(completed='false' AND (SELECT dirty FROM private.screen_refresh_queue WHERE league_season_id=f.season_id),
    'a refresh that a drop overtakes stays due');
  PERFORM extensions.dblink_disconnect('drop'),extensions.dblink_disconnect('worker');
END;
$$;

-- Finishing a worker's item timed out while a refresh held its league's queue row. A job that runs out of attempts
-- publishes a league version, which must not wait for that row.
EXECUTE make_next('separate requests');
BEGIN;
SET LOCAL statement_timeout='8s';
DELETE FROM private.work_items;
DO $$
DECLARE f order_fixture; claim jsonb; item bigint; token uuid; prior bigint;
BEGIN
  SELECT * INTO f FROM order_fixture WHERE scenario='separate requests';
  PERFORM pg_temp.connect('refresh');
  PERFORM extensions.dblink_exec('refresh','SET ROLE service_role; SET statement_timeout=''5s''');
  claim:=pg_temp.ask('refresh','SELECT public.view_refresh_work()->0')::jsonb;
  PERFORM pg_temp.check_rules((claim->>'seasonId')::uuid=f.season_id,'the worker reclaims the overtaken refresh');
  PERFORM extensions.dblink_exec('refresh','BEGIN');
  PERFORM pg_temp.check_rules(pg_temp.ask('refresh',format('SELECT public.view_refresh_work(%L,NULL,%L)',
    f.league_id,claim||'{"operation":"complete"}'))='true',
    'the retry completes and holds the refresh row');
  SELECT version INTO prior FROM public.league_versions WHERE league_id=f.league_id;
  item:=private.work_enqueue('player-stats-hints','completion',now(),'{}',f.league_id);
  UPDATE private.work_items SET attempts=2 WHERE id=item;
  SELECT lease_token INTO STRICT token FROM private.work_claim(1) WHERE id=item;
  SET LOCAL lock_timeout='500ms';
  PERFORM pg_temp.check_rules(private.work_finish(item,token,'failure'),'league work finishes during a refresh');
  PERFORM pg_temp.check_rules((SELECT status='dead' FROM private.work_items WHERE id=item),'the job has run out of attempts');
  SET CONSTRAINTS private.league_version_commit IMMEDIATE;
  PERFORM pg_temp.check_rules((SELECT version=prior+1 FROM public.league_versions WHERE league_id=f.league_id),
    'completion publishes before the refresh releases its row');
  PERFORM extensions.dblink_exec('refresh','ROLLBACK');
  PERFORM extensions.dblink_disconnect('refresh');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
BEGIN;
DELETE FROM private.league_hint_pending WHERE league_id IN (SELECT league_id FROM order_fixture);
DELETE FROM private.league_version_pending WHERE league_id IN (SELECT league_id FROM order_fixture);
DELETE FROM private.trade_publications WHERE league_id IN (SELECT league_id FROM order_fixture);
DELETE FROM public.leagues WHERE id IN (SELECT league_id FROM order_fixture);
DELETE FROM public.players WHERE id IN (SELECT player_id FROM order_fixture);
DELETE FROM auth.users WHERE id IN (SELECT unnest(user_ids) FROM order_fixture);
COMMIT;
