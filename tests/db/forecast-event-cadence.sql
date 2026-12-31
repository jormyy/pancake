-- Event cadence: a saved matchup must react before the next scheduled tip or timeout, without
-- spending another computation on a replay, a clock tick or another team's game.
BEGIN;
\ir rules-support.sql
\ir scheduler-chunk-support.sql
CREATE TEMP TABLE cadence AS SELECT f.*,gen_random_uuid() AS matchup,gen_random_uuid() AS game,
  gen_random_uuid() AS guard,gen_random_uuid() AS center,(now() AT TIME ZONE 'America/New_York')::date AS today
  FROM pg_temp.rules_fixture(4,9597) f;
INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) SELECT 9597,1,today-1,today+5 FROM cadence;
INSERT INTO public.players(id,first_name,last_name,nba_team,eligible_positions)
  SELECT guard,'Shai','Gilgeous-Alexander','OKC',ARRAY['PG'] FROM cadence UNION ALL
  SELECT center,'Daniel','Gafford','DAL',ARRAY['C'] FROM cadence;
INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
  SELECT game,'002-'||game,9597,1,today,now()+interval '2 hours','DAL','OKC','Scheduled' FROM cadence;
INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
  SELECT league_id,season_id,member_ids[1],guard,'draft' FROM cadence;
INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
  SELECT matchup,league_id,season_id,1,member_ids[1],member_ids[2],100,90 FROM cadence;

CREATE FUNCTION pg_temp.forecast_step(event text, expected integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE target uuid; claimed record; claims integer:=0; teams jsonb;
BEGIN
  SELECT matchup INTO target FROM cadence;
  PERFORM pg_temp.drain_forecast_chunks();
  FOR claimed IN SELECT * FROM public.claim_matchup_forecasts(25) WHERE matchup_id=target LOOP
    claims:=claims+1;
    -- The queue, not the probability formula, owns the read revision and the next claim.
    SELECT jsonb_build_array(jsonb_build_object('memberId',home_member_id,'currentPoints',home_points),
      jsonb_build_object('memberId',away_member_id,'currentPoints',away_points)) INTO teams FROM public.matchups WHERE id=target;
    IF NOT public.complete_matchup_forecast(target,claimed.revision,claimed.claim_token,
      jsonb_build_object('modelVersion','cadence','teams',teams),now()+interval '6 hours') THEN
      RAISE EXCEPTION 'Rejected current forecast after %',event;
    END IF;
  END LOOP;
  PERFORM pg_temp.check_rules(claims=expected,event||': expected '||expected||' claims, got '||claims);
END;
$$;
INSERT INTO public.matchups(league_id,league_season_id,week_number,home_member_id,away_member_id)
  SELECT league_id,season_id,1,member_ids[3],member_ids[4] FROM cadence;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.forecast_step('new week',1);
INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type)
  SELECT league_id,season_id,member_ids[1],guard,1,today,'PG' FROM cadence;
SELECT pg_temp.check_rules(NOT private.matchup_forecast_refresh_pending(m.id),
  'a lineup and its version hint leave the other matchup parked')
  FROM public.matchups m JOIN cadence c ON c.league_id=m.league_id AND m.id<>c.matchup;
SELECT pg_temp.forecast_step('lineup',1);
INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
  SELECT league_id,season_id,member_ids[2],center,'draft' FROM cadence;
SELECT pg_temp.forecast_step('roster',1);
UPDATE public.players SET injury_status='Questionable' WHERE id=(SELECT center FROM cadence);
SELECT set_config('request.jwt.claim.sub',user_ids[1]::text,true) FROM cadence;
SELECT pg_temp.check_rules(private.matchup_forecast_refresh_pending(matchup)
  AND (public.view_home(league_id,member_ids[1],jsonb_build_object('matchupId',matchup,'date',today))#>>'{forecast,stale}')::boolean,
  'an injury alone marks the cached forecast stale before dispatch') FROM cadence;
SELECT pg_temp.forecast_step('injury',1);
SELECT pg_temp.check_rules((SELECT count(*)=1 AND min(available_at)>now() FROM private.forecast_refresh_requests
  WHERE matchup_id=c.matchup),'the injury leaves only one future matchup deadline') FROM cadence c;
UPDATE public.nba_games SET status='InProgress',started_at=now(),live_stats_elapsed_seconds=25 WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('start',1);
INSERT INTO public.player_game_stats(player_id,game_id,season_year,game_date,points,field_goals_made,field_goals_attempted)
  SELECT guard,game,9597,today,2,1,1 FROM cadence;
SELECT pg_temp.forecast_step('stat before score',1);
UPDATE public.player_game_stats SET assists=1 WHERE game_id=(SELECT game FROM cadence);
UPDATE public.matchups SET home_points=103.5 WHERE id=(SELECT matchup FROM cadence);
SELECT pg_temp.forecast_step('stat and score coalesce',1);
UPDATE public.nba_games SET live_stats_elapsed_seconds=50 WHERE id=(SELECT game FROM cadence);
UPDATE public.player_game_stats SET minutes_played=0.83,updated_at=clock_timestamp() WHERE game_id=(SELECT game FROM cadence);
UPDATE public.matchups SET home_points=home_points WHERE id=(SELECT matchup FROM cadence);
SELECT pg_temp.forecast_step('unchanged score, playing time and clock',0);
UPDATE public.matchup_forecasts SET calculated_at=now()-interval '31 minutes',valid_until=now()
  WHERE matchup_id=(SELECT matchup FROM cadence);
SELECT pg_temp.forecast_step('expiration with no new scoring input',0);
SELECT pg_temp.check_rules((SELECT valid_until>now() FROM public.matchup_forecasts WHERE matchup_id=(SELECT matchup FROM cadence)),
  'an unchanged forecast renews without a worker');
INSERT INTO public.nba_games(nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status)
  SELECT '002-'||gen_random_uuid(),9597,1,today,now(),'BOS','LAL','InProgress' FROM cadence;
SELECT pg_temp.forecast_step('another game and a newer clock',0);
UPDATE public.nba_games SET live_scoreboard_elapsed_seconds=720 WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('second quarter without a new score',1);
UPDATE public.nba_games SET live_stats_elapsed_seconds=720 WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('second clock catches up',0);
UPDATE public.nba_games SET live_stats_elapsed_seconds=2760 WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('last two minutes',1);
UPDATE public.nba_games SET live_stats_elapsed_seconds=2880 WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('overtime',1);
UPDATE public.nba_games SET status='Final' WHERE id=(SELECT game FROM cadence);
SELECT pg_temp.forecast_step('final',1);
UPDATE public.nba_games SET status='Final' WHERE season_year=9597 AND home_team='BOS';
SELECT pg_temp.forecast_step('unrelated final',0);
UPDATE public.matchups SET away_points=91 WHERE id=(SELECT matchup FROM cadence);
SELECT pg_temp.forecast_step('correction between games',1);
SELECT pg_temp.forecast_step('idle',0);

-- A refill can finish between the forecast's claim and save. Its timestamp is not a new lineup.
UPDATE public.lineup_optimizer_settings SET last_optimized_at=now()
  WHERE member_id=(SELECT member_ids[1] FROM cadence);
SELECT pg_temp.check_rules(NOT private.matchup_forecast_refresh_pending(matchup),
  'optimizer bookkeeping does not invalidate current odds') FROM cadence;
UPDATE public.lineup_optimizer_settings SET enabled=NOT enabled
  WHERE member_id=(SELECT member_ids[1] FROM cadence);
SELECT pg_temp.check_rules(NOT private.matchup_forecast_refresh_pending(m.id),
  'an optimizer toggle leaves the other matchup parked')
  FROM public.matchups m JOIN cadence c ON c.league_id=m.league_id AND m.id<>c.matchup;
SELECT pg_temp.forecast_step('automatic lineup selection changed',1);

-- Live-poll, trades and refills can occupy the Edge slots on successive turns. A missed SQL
-- turn must not strand changed odds behind them, nor dispatch a worker before it has inputs.
DELETE FROM private.work_items WHERE kind IN ('forecast-inputs','matchup-forecasts');
UPDATE public.matchups SET home_points=104 WHERE id=(SELECT matchup FROM cadence);
SELECT private.enqueue_matchup_forecasts();
SELECT pg_temp.check_rules(private.matchup_forecast_refresh_pending(matchup),
  'new input waits for its scheduled batch') FROM cadence;
UPDATE private.work_items SET due_at=now()-interval '1 minute' WHERE kind='forecast-inputs';
SELECT private.enqueue_matchup_forecasts();
SELECT pg_temp.check_rules(EXISTS(SELECT 1 FROM private.work_items WHERE kind='matchup-forecasts')
  AND EXISTS(SELECT 1 FROM public.claim_matchup_forecasts(10) WHERE matchup_id=c.matchup),
  'a missed input turn recovers the latest score at the next dispatch') FROM cadence c;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
