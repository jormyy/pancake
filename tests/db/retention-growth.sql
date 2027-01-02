\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
DELETE FROM private.retention_status;
DELETE FROM private.work_items;
DELETE FROM public.dynasty_news;

CREATE TEMP TABLE growth(league_id uuid,season_id uuid,member_ids uuid[],player uuid,game uuid,
  old_match uuid,recent_match uuid,live_match uuid);
DO $$
DECLARE f record; g growth%ROWTYPE;
  today date:=(now() AT TIME ZONE 'America/New_York')::date;
  monday date:=date_trunc('week',timezone('America/Los_Angeles',now()))::date;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2,9955);
  g:=ROW(f.league_id,f.season_id,f.member_ids,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
  INSERT INTO growth SELECT g.*;
  INSERT INTO public.players(id,first_name,last_name,position,eligible_positions) VALUES(g.player,'Growth','Fixture','PG',ARRAY['PG']);
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES
    (9955,1,monday-28,monday-22),(9955,2,today-7,today-1),(9955,3,monday,monday+6),
    (9954,1,today-400,today-394);
  INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,home_team,away_team,status)
    VALUES(g.game,'002growth',9955,3,today,'BOS','NYK','Scheduled');
  INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,is_finalized) VALUES
    (g.old_match,g.league_id,g.season_id,1,g.member_ids[1],g.member_ids[2],true),
    (g.recent_match,g.league_id,g.season_id,2,g.member_ids[1],g.member_ids[2],true),
    (g.live_match,g.league_id,g.season_id,3,g.member_ids[1],g.member_ids[2],false);
END;
$$;

-- A finished matchup's new forecast is stamped from its week, not a century out.
DO $$
DECLARE g growth%ROWTYPE; token uuid:=gen_random_uuid(); week_end date;
BEGIN
  SELECT * INTO g FROM growth;
  DELETE FROM private.forecast_refresh_requests;
  DELETE FROM private.matchup_forecast_queue;
  INSERT INTO private.matchup_forecast_queue(matchup_id,revision,changed_at,dirty,input_fingerprint,claim_token,claimed_at,claimed_revision,claimed_fingerprint)
    VALUES(g.recent_match,1,now(),true,'{}',token,now(),1,'{}');
  PERFORM pg_temp.check_rules(public.complete_matchup_forecast(g.recent_match,1,token,
    '{"modelVersion":"test","teams":[{},{}]}',now()+interval '1 hour'),'final forecast publishes');
  SELECT w.week_end INTO week_end FROM public.season_weeks w WHERE season_year=9955 AND week_number=2;
  PERFORM pg_temp.check_rules((SELECT valid_until>now() AND valid_until<=GREATEST((week_end+8)::timestamp AT TIME ZONE 'America/New_York',now()+interval '1 day')
    FROM public.matchup_forecasts WHERE matchup_id=g.recent_match),'final forecast expires with its week');
END;
$$;

DO $$
DECLARE g growth%ROWTYPE;
  today date:=(now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT * INTO g FROM growth;
  INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,valid_until) VALUES
    (g.old_match,g.league_id,1,'{}',now()+interval '100 years'),
    (g.live_match,g.league_id,1,'{}',now()+interval '1 hour')
  ON CONFLICT(matchup_id) DO UPDATE SET valid_until=EXCLUDED.valid_until;
  PERFORM private.retain_matchup_forecasts();
  PERFORM pg_temp.check_rules((SELECT array_agg(matchup_id ORDER BY matchup_id) FROM public.matchup_forecasts WHERE league_id=g.league_id)
    =(SELECT array_agg(id ORDER BY id) FROM unnest(ARRAY[g.recent_match,g.live_match]) id),
    'a pinned finished forecast expires; recent and live forecasts stay');
  PERFORM private.retain_matchup_forecasts(now()+interval '8 days');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.matchup_forecasts WHERE matchup_id=g.recent_match),
    'a finished forecast expires a week after its matchup');

  INSERT INTO private.live_feed_audit(game_id,source,elapsed_seconds,stat_rows_changed,scoreboard_changed,written_at)
    VALUES(g.game,'nba',1,1,true,now()-interval '31 days'),(g.game,'nba',2,1,true,now()-interval '29 days');
  INSERT INTO public.player_projections(player_id,season_year,week_number) VALUES
    (g.player,9955,1),(g.player,9955,2),(g.player,9955,3);
  INSERT INTO private.forecast_projection_inputs(matchup_id,game_date,observed_date,revision,scoring_hash,roster_hash,valid_until,rows)
    SELECT g.recent_match,today-age,today,1,'s','r',now(),'[]' FROM unnest(ARRAY[8,6,0]) age;
  INSERT INTO private.forecast_season_points(league_id,season_year,player_id,scoring_hash,source_revision) VALUES
    (g.league_id,9955,g.player,'s','1'),(g.league_id,9954,g.player,'s','1');
  INSERT INTO public.dynasty_news(title,summary,source,published_at) VALUES
    ('old','growth-fixture','test',now()-interval '92 days'),('floor','growth-fixture','test',now()-interval '91 days'),
    ('new','growth-fixture','test',now()-interval '89 days');
  INSERT INTO public.dynasty_news(title,summary,source,published_at)
    SELECT 'filler '||n,'growth-filler','test',now()-interval '10 days' FROM generate_series(1,198) n;
END;
$$;

CREATE TEMP TABLE revisions AS SELECT kind,revision FROM private.forecast_input_revisions;
-- Removing expired projections alone publishes no league version or reload hint.
SET CONSTRAINTS ALL IMMEDIATE;
DELETE FROM private.league_version_pending;
CREATE TEMP TABLE hints AS SELECT * FROM public.league_change_hints;
SELECT private.retain_player_projections();
SELECT pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM private.league_version_pending)
  AND NOT EXISTS(SELECT * FROM public.league_change_hints EXCEPT SELECT * FROM hints),
  'removing expired projections tells no league to reload them');
SET CONSTRAINTS ALL DEFERRED;
SELECT private.run_retention();

DO $$
DECLARE g growth%ROWTYPE;
BEGIN
  SELECT * INTO g FROM growth;
  PERFORM pg_temp.check_rules((SELECT count(*)=5 AND bool_and(s.last_checked_at IS NOT NULL AND s.last_error IS NULL)
    FROM private.retention_rules r LEFT JOIN private.retention_status s USING(relation_name)
    WHERE r.worker IS NOT NULL AND r.relation_name IN ('private.live_feed_audit','public.player_projections',
      'private.forecast_projection_inputs','private.forecast_season_points','public.dynasty_news')),
    'all five tables have a worker that runs');
  PERFORM pg_temp.check_rules((SELECT array_agg(elapsed_seconds)=ARRAY[2::numeric] FROM private.live_feed_audit WHERE game_id=g.game),
    'only the last 30 days of live audit stay');
  PERFORM pg_temp.check_rules((SELECT array_agg(week_number ORDER BY week_number)=ARRAY[2,3] FROM public.player_projections WHERE player_id=g.player),
    'last week and this week keep their projections');
  PERFORM pg_temp.check_rules((SELECT count(*)=2 FROM private.forecast_projection_inputs WHERE matchup_id=g.recent_match),
    'projection inputs older than a week expire');
  PERFORM pg_temp.check_rules((SELECT array_agg(season_year)=ARRAY[9955] FROM private.forecast_season_points WHERE league_id=g.league_id),
    'a finished season drops its points');
  PERFORM pg_temp.check_rules((SELECT array_agg(title ORDER BY title)=ARRAY['floor','new'] FROM public.dynasty_news WHERE summary='growth-fixture'),
    'news older than 90 days expires beyond the newest 200');
  PERFORM pg_temp.check_rules(NOT EXISTS((SELECT kind,revision FROM private.forecast_input_revisions) EXCEPT (SELECT * FROM revisions)),
    'removing expired projections recomputes no forecast');
END;
$$;

-- Routine successes are not logged; failures still are.
DO $$
DECLARE done bigint; dead bigint; token uuid;
BEGIN
  DELETE FROM private.work_items;
  done:=private.work_enqueue('player-stats-hints','growth-done');
  SELECT lease_token INTO token FROM private.work_claim();
  PERFORM private.work_finish(done,token);
  dead:=private.work_enqueue('player-stats-hints','growth-dead');
  FOR attempt IN 1..3 LOOP
    UPDATE private.work_items SET due_at=now() WHERE id=dead;
    SELECT lease_token INTO token FROM private.work_claim();
    PERFORM private.work_finish(dead,token,'failure');
  END LOOP;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.league_events WHERE detail->>'work_id'=done::text),
    'a routine success logs no event');
  PERFORM pg_temp.check_rules((SELECT array_agg(kind)=ARRAY['work.dead'] FROM public.league_events WHERE detail->>'work_id'=dead::text),
    'an exhausted job logs one failure');
END;
$$;

-- An expired month drops even when it holds a function's newest outcomes, and those rows survive.
TRUNCATE public.edge_invocations;
SELECT private.ensure_log_partition('public.edge_invocations','2001-01-01'),
  private.ensure_log_partition('public.edge_invocations','2001-02-01');
INSERT INTO public.edge_invocations(function_name,queued_at,reconciled_at,status_code,worker_status) VALUES
  ('growth-yearly','2001-01-02','2001-01-02',200,'succeeded'),
  ('growth-yearly','2001-01-03','2001-01-03',500,'failed'),
  ('growth-busy','2001-01-04','2001-01-04',200,'succeeded'),
  ('growth-busy',now(),now(),200,'succeeded'),
  ('growth-open','2001-02-02',NULL,NULL,NULL);
CREATE TEMP TABLE carried AS SELECT id,queued_at,status_code FROM public.edge_invocations WHERE function_name='growth-yearly';
DO $$
DECLARE removed bigint;
BEGIN
  removed:=private.drop_expired_invocation_partitions();
  PERFORM pg_temp.check_rules(to_regclass('public.edge_invocations_y2001m01') IS NULL,'the expired month drops');
  PERFORM pg_temp.check_rules(removed=1,'only superseded rows count as removed');
  PERFORM pg_temp.check_rules((SELECT count(*)=2 FROM public.edge_invocations JOIN carried USING(id,queued_at,status_code)),
    'the newest success and failure survive unchanged');
  PERFORM pg_temp.check_rules(to_regclass('public.edge_invocations_y2001m02') IS NOT NULL,'a month with unfinished work stays');
END;
$$;

-- A pass cut at two seconds queues one follow-up, and follow-ups stop once every worker is checked.
DELETE FROM private.work_items;
DELETE FROM private.retention_status;
UPDATE private.retention_rules SET worker=NULL
WHERE relation_name NOT IN ('public.edge_invocations','private.live_feed_audit','public.sync_runs');
UPDATE private.retention_rules SET run_order=array_position(ARRAY['public.edge_invocations','private.live_feed_audit','public.sync_runs'],relation_name)
WHERE worker IS NOT NULL;
CREATE OR REPLACE FUNCTION private.retain_edge_invocations(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_sleep(2.05); RETURN jsonb_build_object('public.edge_invocations',0); END;
$$;
CREATE OR REPLACE FUNCTION private.retain_live_feed_audit(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_sleep(2.05); RETURN jsonb_build_object('private.live_feed_audit',0); END;
$$;
CREATE OR REPLACE FUNCTION private.retain_sync_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN RETURN jsonb_build_object('public.sync_runs',0); END;
$$;
DO $$
BEGIN
  PERFORM private.run_retention();
  PERFORM pg_temp.check_rules((SELECT count(*)=1 AND bool_and(kind='retention-prune' AND due_at>now()) FROM private.work_items),
    'a cut pass queues one later follow-up');
  PERFORM private.run_retention();
  PERFORM pg_temp.check_rules((SELECT count(*)=2 FROM private.retention_status WHERE last_checked_at IS NOT NULL),
    'the next pass reaches a skipped worker and is cut again');
  PERFORM pg_temp.check_rules((SELECT count(*)=1 FROM private.work_items),'a waiting follow-up is not queued twice');
  DELETE FROM private.work_items;
  PERFORM private.run_retention();
  PERFORM pg_temp.check_rules((SELECT count(*)=3 FROM private.retention_status WHERE last_checked_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM private.work_items),'a cut pass with every worker checked queues nothing');
END;
$$;
SELECT label FROM rules_checks ORDER BY label;
ROLLBACK;
