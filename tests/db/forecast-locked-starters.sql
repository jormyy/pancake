\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
\ir scheduler-chunk-support.sql
SET LOCAL app.supabase_url='http://127.0.0.1:1';
SET LOCAL app.edge_internal_token='local-forecast-locks';
SET CONSTRAINTS ALL IMMEDIATE;
CREATE TEMP TABLE cases(id serial, label text, direct jsonb, prepared jsonb, packed jsonb);
CREATE FUNCTION pg_temp.capture(label text, matchup uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE direct jsonb;
BEGIN
  direct:=private.compute_matchup_forecast_context(matchup);
  PERFORM public.prepare_matchup_forecast_inputs(matchup);
  INSERT INTO cases(label,direct,prepared,packed) VALUES(label,direct,
    public.get_prepared_matchup_forecast_context(matchup),public.get_compact_matchup_forecast_context(matchup));
END;
$$;
DO $$
DECLARE f record; day date; season integer; starter uuid; opponent uuid; game uuid; matchup uuid;
  basis jsonb; frozen jsonb; lease record; fingerprint jsonb; prefix text;
BEGIN
  FOR age IN 0..1 LOOP
    day:=(now() AT TIME ZONE 'America/New_York')::date-age;
    prefix:=CASE WHEN age=0 THEN 'today ' ELSE 'overnight ' END;
    season:=9581+age;
    SELECT * INTO f FROM pg_temp.rules_fixture(4,season);
    game:=gen_random_uuid(); matchup:=gen_random_uuid(); starter:=gen_random_uuid(); opponent:=gen_random_uuid();
    UPDATE public.leagues SET scoring_settings='{"points":1}' WHERE id=f.league_id;
    UPDATE public.lineup_optimizer_settings SET enabled=false WHERE league_id=f.league_id;
    INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end) VALUES(season,5,day-6,day);
    INSERT INTO public.players(id,first_name,last_name,nba_team,eligible_positions)
      VALUES(starter,'First','Guard','LAL',ARRAY['PG']),(opponent,'Other','Guard','MIA',ARRAY['PG']);
    INSERT INTO public.roster_players(league_id,league_season_id,member_id,player_id,acquired_via)
      VALUES(f.league_id,f.season_id,f.member_ids[1],starter,'draft'),(f.league_id,f.season_id,f.member_ids[2],opponent,'draft');
    INSERT INTO public.weekly_lineups(league_id,league_season_id,member_id,player_id,week_number,game_date,slot_type)
      VALUES(f.league_id,f.season_id,f.member_ids[1],starter,5,day,'PG'),(f.league_id,f.season_id,f.member_ids[2],opponent,5,day,'PG');
    INSERT INTO public.nba_games(id,nba_game_id,season_year,week_number,game_date,game_time,home_team,away_team,status,live_stats_elapsed_seconds)
      VALUES(game,'002-'||game,season,5,day,now()-interval '1 hour','LAL','GSW','InProgress',1440),
        (opponent,'002-'||opponent,season,5,day,now()-interval '5 hours','MIA','NYK','Final',2880);
    INSERT INTO public.player_game_stats(player_id,game_id,game_date,season_year,points)
      VALUES(starter,game,day,season,15),(opponent,opponent,day,season,25);
    INSERT INTO public.matchups(id,league_id,league_season_id,week_number,home_member_id,away_member_id,home_points,away_points)
      VALUES(matchup,f.league_id,f.season_id,5,f.member_ids[1],f.member_ids[2],15,25);
    frozen:=jsonb_build_object('gameId',game,'playerId',starter,'memberId',f.member_ids[1],'date',day,
      'projection',50,'source','Sleeper (RotoWire)','sourceAt',now()-interval '2 hours');
    INSERT INTO public.matchup_forecasts(matchup_id,league_id,input_revision,forecast,valid_until)
      VALUES(matchup,f.league_id,1,jsonb_build_object('games',jsonb_build_array(frozen)),now());
    PERFORM pg_temp.drain_forecast_chunks();
    SELECT * INTO STRICT lease FROM public.claim_matchup_forecasts(25) WHERE matchup_id=matchup;
    DELETE FROM public.league_change_hints WHERE league_id=f.league_id AND topic='roster';
    UPDATE public.roster_players SET member_id=f.member_ids[2] WHERE player_id=starter;
    PERFORM private.clear_future_unlocked_lineups(f.league_id,f.season_id,starter,f.member_ids[1]);
    basis:=private.live_score_basis(f.league_id,f.season_id,5,day,matchup)->0;
    PERFORM pg_temp.check_rules((basis->>'ready')::boolean AND basis->'players' @>
      jsonb_build_array(jsonb_build_object('playerId',starter,'memberId',f.member_ids[1],'starter',true,'savedPoints',15)),
      prefix||'official points remain home');
    PERFORM pg_temp.check_rules(NOT public.complete_matchup_forecast(matchup,lease.revision,lease.claim_token,
      jsonb_build_object('modelVersion','before','teams','[{},{}]'::jsonb),now()+interval '1 hour'),prefix||'transfer fences prior claim');
    PERFORM pg_temp.capture(prefix||'transfer',matchup);
    UPDATE public.lineup_optimizer_settings SET enabled=true WHERE league_id=f.league_id;
    PERFORM pg_temp.capture(prefix||'automatic transfer',matchup);
    UPDATE public.lineup_optimizer_settings SET enabled=false WHERE league_id=f.league_id;
    UPDATE public.roster_players SET member_id=f.member_ids[3] WHERE player_id=starter;
    PERFORM pg_temp.capture(prefix||'outside',matchup);
    DELETE FROM public.roster_players WHERE player_id=starter;
    PERFORM pg_temp.capture(prefix||'drop',matchup);
    UPDATE public.lineup_optimizer_settings SET enabled=true WHERE league_id=f.league_id;
    PERFORM pg_temp.capture(prefix||'automatic',matchup);
    PERFORM pg_temp.drain_forecast_chunks();
    fingerprint:=private.matchup_forecast_input_fingerprint(matchup);
    UPDATE public.nba_games SET live_stats_elapsed_seconds=2160 WHERE id=game;
    PERFORM pg_temp.check_rules(private.matchup_forecast_refresh_pending(matchup)
      AND fingerprint->'clock'<>private.matchup_forecast_input_fingerprint(matchup)->'clock',prefix||'unrostered clock wakes original matchup');
    UPDATE public.nba_games SET status='Final' WHERE id=game;
    PERFORM pg_temp.capture(prefix||'final',matchup);
  END LOOP;
END;
$$;
SELECT jsonb_agg(to_jsonb(c) ORDER BY id) AS inputs FROM cases c \gset
\setenv FORECAST_CASES :inputs
\set results `node supabase/tests/db/forecast-worker.mjs`
SELECT pg_temp.check_rules(CASE WHEN label LIKE '%final' THEN result->'games'='[]' AND result#>'{teams,0,projectedFinal}'='15'
    ELSE result->'games'=jsonb_build_array((direct#>'{previous,games,0}')||'{"remainingFraction":0.5}'::jsonb)
      AND result#>'{teams,0,projectedFinal}'='40' END AND result#>'{teams,1,projectedFinal}'='25',label)
FROM cases CROSS JOIN LATERAL (SELECT :'results'::jsonb->(id-1) AS result) r;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
