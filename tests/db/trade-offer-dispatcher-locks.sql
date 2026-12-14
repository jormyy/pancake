-- A trade offer failed with "canceling statement due to lock timeout" while the minute dispatcher held its league's screen
-- refresh or version row. The offer has to save, and the dispatcher's next turn publishes the lock change the offer left.
\set ON_ERROR_STOP on
\ir dispatcher-support.sql
BEGIN;
\ir rules-support.sql
CREATE TEMP TABLE offer_fixture(league_id uuid,season_id uuid,user_ids uuid[],member_ids uuid[],publication_id uuid);
DO $$
DECLARE f record; publication uuid;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9575);
  INSERT INTO private.league_hint_pending(league_id) VALUES(f.league_id);
  INSERT INTO private.trade_publications(transaction_id,league_id,topics,sources) VALUES('3',f.league_id,ARRAY['trade'],ARRAY['trades'])
    RETURNING id INTO publication;
  INSERT INTO offer_fixture VALUES(f.league_id,f.season_id,f.user_ids,f.member_ids,publication);
END;
$$;
COMMIT;
UPDATE private.screen_refresh_queue queued SET available_at='infinity' FROM offer_fixture f WHERE queued.league_id=f.league_id;

CREATE FUNCTION pg_temp.offer(f offer_fixture,p_faab integer) RETURNS uuid LANGUAGE sql AS $$
  SELECT pg_temp.ask('manager',format('SELECT public.submit_trade_offer_atomic(%L,gen_random_uuid(),%L,%L,%L)',f.user_ids[1],f.member_ids[1],
    'propose',jsonb_build_object('leagueId',f.league_id,'leagueSeasonId',f.season_id,'recipientMemberId',f.member_ids[2],
      'offerFaabAmount',p_faab,'requestFaabAmount',p_faab+1)))::uuid;
$$;

-- An offer waits only 100 ms, which hides a wrong order. With a longer wait, an offer that holds a row the dispatcher needs
-- makes the dispatcher's turn fail.
DO $$
DECLARE f offer_fixture; trade uuid; manager_pid integer; dispatcher_pid integer;
BEGIN
  SELECT * INTO f FROM offer_fixture;
  manager_pid:=pg_temp.connect('manager');
  dispatcher_pid:=pg_temp.connect('dispatcher');
  PERFORM extensions.dblink_exec('manager','BEGIN');
  trade:=pg_temp.offer(f,1);
  PERFORM extensions.dblink_exec('manager','SET LOCAL lock_timeout=''5s''');
  PERFORM pg_temp.start_dispatcher(f.publication_id);
  -- dispatch_work publishes hints first, so stopping after that step leaves it holding only the screen refresh row.
  PERFORM pg_temp.ask('dispatcher','SELECT private.flush_league_inventory_hints(1000)');
  PERFORM extensions.dblink_send_query('manager','COMMIT');
  PERFORM pg_temp.wait_until_blocked(manager_pid,dispatcher_pid);
  BEGIN
    PERFORM pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
    PERFORM extensions.dblink_exec('dispatcher','SET CONSTRAINTS ALL IMMEDIATE');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'FAIL: a waiting offer holds a row that the dispatcher needs (%)',SQLERRM;
  END;
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM * FROM extensions.dblink_get_result('manager') AS t(done text);
  PERFORM * FROM extensions.dblink_get_result('manager') AS t(done text);
  PERFORM pg_temp.check_rules((SELECT status='pending' FROM public.trades WHERE id=trade)
    AND (SELECT count(*)=1 FROM public.league_changes WHERE league_id=f.league_id AND scope->'tables' ? 'locked_assets'),
    'an offer that outlasts the dispatcher publishes its own lock change');
  PERFORM extensions.dblink_disconnect('manager'),extensions.dblink_disconnect('dispatcher');
END;
$$;

DO $$
DECLARE f offer_fixture; held record; trade uuid;
BEGIN
  SELECT * INTO f FROM offer_fixture;
  PERFORM pg_temp.connect('manager'),pg_temp.connect('dispatcher');
  FOR held IN SELECT * FROM (VALUES
    (1,'the screen refresh row','private.flush_league_inventory_hints(1000)'),
    (2,'the version row',format('private.publish_league_version(%L,ARRAY[''score''],ARRAY[''matchup_totals''])',f.league_id)),
    (3,'both rows','public.dispatch_work()')) AS steps(offers,rows_held,step) ORDER BY offers LOOP
    PERFORM pg_temp.start_dispatcher(f.publication_id);
    PERFORM pg_temp.ask('dispatcher','SELECT '||held.step);
    BEGIN
      trade:=pg_temp.offer(f,1+held.offers);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'FAIL: an offer does not save while the dispatcher holds % (%)',held.rows_held,SQLERRM;
    END;
    PERFORM pg_temp.check_rules((SELECT status='pending' FROM public.trades WHERE id=trade)
      AND (SELECT count(*)=held.offers FROM private.league_version_pending WHERE league_id=f.league_id AND sources=ARRAY['locked_assets']),
      'an offer saves while the dispatcher holds '||held.rows_held||' and leaves its lock change for later');
    PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  END LOOP;

  PERFORM pg_temp.start_dispatcher(f.publication_id);
  PERFORM pg_temp.ask('dispatcher','SELECT public.dispatch_work()');
  -- The first offer published its own change, so the dispatcher adds three to it.
  PERFORM pg_temp.check_rules(pg_temp.ask('dispatcher',format($sql$
    SELECT (SELECT count(*)=4 FROM public.league_changes WHERE league_id=%1$L AND scope->'tables' ? 'locked_assets')
      AND NOT EXISTS(SELECT 1 FROM private.league_version_pending WHERE league_id=%1$L AND 'locked_assets'=ANY(sources))
  $sql$,f.league_id))='t','the next turn publishes every lock change the offers left');
  PERFORM extensions.dblink_exec('dispatcher','ROLLBACK');
  PERFORM extensions.dblink_disconnect('manager'),extensions.dblink_disconnect('dispatcher');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
BEGIN;
DELETE FROM private.work_items WHERE payload->>'tradeId' IN (SELECT trade.id::text FROM public.trades trade JOIN offer_fixture f USING(league_id))
  OR payload->>'publicationId' IN (SELECT publication.id::text FROM private.trade_publications publication JOIN offer_fixture f USING(league_id));
DELETE FROM private.league_hint_pending WHERE league_id IN (SELECT league_id FROM offer_fixture);
DELETE FROM private.league_version_pending WHERE league_id IN (SELECT league_id FROM offer_fixture);
DELETE FROM private.trade_publications WHERE league_id IN (SELECT league_id FROM offer_fixture);
DELETE FROM public.leagues WHERE id IN (SELECT league_id FROM offer_fixture);
DELETE FROM auth.users WHERE id IN (SELECT unnest(user_ids) FROM offer_fixture);
COMMIT;
