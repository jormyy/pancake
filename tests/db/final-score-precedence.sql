\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.final_state(p_game_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'status',sync.status,'text',game.game_status_text,'score',jsonb_build_array(game.home_score,game.away_score),
    'points',(SELECT jsonb_agg(points ORDER BY is_home DESC) FROM public.player_game_stats WHERE game_id=game.id),
    'revision',revision.revision_at,'synced',sync.stats_synced_at IS NOT NULL,
    'pending',sync.status IN ('Scheduled','InProgress') OR (sync.status='Final' AND sync.stats_synced_at IS NULL))
  FROM public.nba_games game
  JOIN private.game_stat_revisions revision ON revision.game_id=game.id
  JOIN LATERAL public.get_score_sync_games(game.game_date,game.game_date,game.season_year) sync ON sync.id=game.id
  WHERE game.id=p_game_id;
$$;

DO $test$
DECLARE
  fixture_id uuid:=gen_random_uuid(); provider text:='002-final-'||fixture_id;
  home_player uuid:=gen_random_uuid(); away_player uuid:=gen_random_uuid();
  tip timestamptz:='9451-01-15 23:00:00+00'; stale_tip timestamptz;
  revision timestamptz:='2025-01-16 03:00:00+00'; correction timestamptz:=revision+interval '1 hour';
  tick jsonb; stats jsonb; expected jsonb; certified jsonb; late jsonb; replayed jsonb;
  writes bigint; late_writes bigint; changed int;
BEGIN
  IF EXISTS(SELECT FROM public.nba_games WHERE season_year=9451) OR EXISTS(SELECT FROM public.season_weeks WHERE season_year=9451) THEN
    RAISE EXCEPTION 'Synthetic final season is occupied';
  END IF;
  INSERT INTO public.players(id,first_name,last_name) VALUES(home_player,'Final',home_player::text),(away_player,'Final',away_player::text);
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,home_team,away_team,status,game_time,started_at)
    VALUES(fixture_id,provider,9451,1,'9451-01-15','XAA','XBB','Scheduled',tip,tip);
  tick:=jsonb_build_object('nba_game_id',provider,'season_year',9451,'game_date','9451-01-15','week_number',1,
    'home_team','XAA','away_team','XBB','status','InProgress','game_status_text','Q4 0:36','home_score',20,'away_score',19);
  stats:=jsonb_build_array(
    jsonb_build_object('player_id',home_player,'game_id',fixture_id,'is_home',true,'points',24,'did_not_play',false),
    jsonb_build_object('player_id',away_player,'game_id',fixture_id,'is_home',false,'points',22,'did_not_play',false));

  PERFORM public.save_live_scoreboard_atomic(fixture_id,provider,'InProgress',10,9,'Q1 6:00',360);
  PERFORM public.save_live_game_stats_atomic(fixture_id,provider,jsonb_set(jsonb_set(stats,'{0,points}','10'),'{1,points}','9'),360);
  writes:=pg_stat_get_xact_tuples_updated('public.nba_games'::regclass);
  FOREACH stale_tip IN ARRAY ARRAY[NULL,tip+interval '25 minutes'] LOOP
    PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array((tick-'home_score'-'away_score')||jsonb_build_object(
      'status','Scheduled','game_status_text','7:00 PM ET','game_time',stale_tip,'started_at',stale_tip)),'[]');
    IF NOT EXISTS(SELECT FROM public.nba_games WHERE id=fixture_id AND status='InProgress' AND game_status_text='Q1 6:00'
        AND game_time=tip AND started_at=tip AND home_score=10 AND away_score=9)
      OR NOT private.player_game_started(home_player,'9451-01-15',tip+interval '15 minutes')
      OR pg_stat_get_xact_tuples_updated('public.nba_games'::regclass)<>writes THEN
      RAISE EXCEPTION 'Scheduled tip % disturbed a live game or unlocked its starter',stale_tip;
    END IF;
  END LOOP;

  -- A legacy completion stamp alone is not a verified provider revision.
  PERFORM public.save_game_stats_atomic(fixture_id,provider,stats,true);
  PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array(tick),'[]');
  IF NOT EXISTS(SELECT FROM public.nba_games WHERE id=fixture_id AND status='InProgress' AND game_status_text='Q4 0:36') THEN
    RAISE EXCEPTION 'Unversioned game stopped accepting schedule updates';
  END IF;

  PERFORM public.save_final_game_snapshot_atomic(fixture_id,provider,stats,revision,24,22,'Final/OT');
  expected:=jsonb_build_object('status','Final','text','Final/OT','score',jsonb_build_array(24,22),
    'points',jsonb_build_array(24,22),'revision',revision,'synced',true,'pending',false);
  certified:=pg_temp.final_state(fixture_id);
  writes:=pg_stat_get_xact_tuples_updated('public.nba_games'::regclass);
  PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array(tick),'[]');
  late_writes:=pg_stat_get_xact_tuples_updated('public.nba_games'::regclass)-writes;
  late:=pg_temp.final_state(fixture_id);
  changed:=public.save_final_game_snapshot_atomic(fixture_id,provider,stats,revision,24,22,'Final/OT');
  replayed:=pg_temp.final_state(fixture_id);
  RAISE NOTICE 'Verified: %',certified;
  RAISE NOTICE 'Late schedule (% game updates): %',late_writes,late;
  RAISE NOTICE 'Identical replay (% stat changes): %',changed,replayed;
  IF certified IS DISTINCT FROM expected OR late IS DISTINCT FROM expected OR replayed IS DISTINCT FROM expected
    OR late_writes<>0 OR changed IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'A late schedule or replay disturbed a verified final';
  END IF;

  changed:=public.save_final_game_snapshot_atomic(fixture_id,provider,jsonb_set(stats,'{0,points}','99'),revision,99,88,'Final');
  IF changed IS DISTINCT FROM 0 OR pg_temp.final_state(fixture_id) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'An equal revision replaced stored scores with an untrusted payload';
  END IF;
  PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array(tick||jsonb_build_object('status','Final','game_status_text',NULL)),'[]');
  IF pg_temp.final_state(fixture_id) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'A schedule-only Final erased the verified overtime label';
  END IF;
  BEGIN
    PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array(tick-'status'),'[]');
    RAISE EXCEPTION 'A verified final hid a missing schedule status';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;

  changed:=public.save_final_game_snapshot_atomic(fixture_id,provider,jsonb_set(stats,'{0,points}','26'),correction,26,22,'Final/OT');
  expected:=expected||jsonb_build_object('score',jsonb_build_array(26,22),'points',jsonb_build_array(26,22),'revision',correction);
  IF changed IS DISTINCT FROM 1 OR pg_temp.final_state(fixture_id) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'A newer authoritative score correction did not apply';
  END IF;
  PERFORM public.publish_nba_schedule_atomic(9451,jsonb_build_array(tick||jsonb_build_object(
    'status','Scheduled','game_status_text','7:00 PM ET','game_date','9451-01-22','week_number',2)),'[]');
  IF pg_temp.final_state(fixture_id) IS DISTINCT FROM expected
    OR (SELECT count(*) FROM public.player_game_stats WHERE game_id=fixture_id AND game_date='9451-01-22' AND week_number=2)<>2 THEN
    RAISE EXCEPTION 'A calendar correction must move the certified lines without reopening the game';
  END IF;
END;
$test$;
ROLLBACK;
