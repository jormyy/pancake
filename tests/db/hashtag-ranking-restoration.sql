BEGIN;
\ir rules-support.sql

CREATE TEMP TABLE hashtag_fixture AS SELECT * FROM pg_temp.rules_fixture(2, public.current_season_year_et(), 'active');
CREATE TEMP TABLE hashtag_players AS
  SELECT gen_random_uuid() AS ranked_id, gen_random_uuid() AS trade_only_id;
ALTER TABLE public.players DISABLE TRIGGER players_dynasty_rank_owner;
INSERT INTO public.players(id, sportsdata_id, first_name, last_name, nba_team, position,
  dynasty_rank, dynasty_rank_source, dynasty_rank_fetched_at)
SELECT ranked_id, 'hashtag-restoration-ranked', 'Hashtag', 'Ranked', 'DAL', 'PG'::public.nba_position, 1, 'onenumberhoops.com', now()
  FROM hashtag_players
UNION ALL
SELECT trade_only_id, 'hashtag-restoration-trade-only', 'Trade', 'Only', 'DAL', 'PG'::public.nba_position, 2, 'onenumberhoops.com', now()
  FROM hashtag_players;
ALTER TABLE public.players ENABLE TRIGGER players_dynasty_rank_owner;
DELETE FROM public.dynasty_rankings WHERE source_rank BETWEEN 9001 AND 9005
  AND source IN ('hashtagbasketball.com','hashtagbasketball.com/points-3','hashtagbasketball.com/rookie','onenumberhoops.com');
INSERT INTO public.dynasty_rankings(source, source_rank, source_player_name, player_id, points, age, fetched_at)
SELECT 'hashtagbasketball.com', 9001, 'Hashtag Ranked', ranked_id, 31.7, 22, '2026-10-27 23:00 UTC'::timestamptz FROM hashtag_players
UNION ALL
SELECT 'hashtagbasketball.com/points-3', 9002, 'Hashtag Ranked', ranked_id, 29.1, 22, '2026-10-27 23:00 UTC'::timestamptz FROM hashtag_players
UNION ALL
SELECT 'hashtagbasketball.com/rookie', 9003, 'Hashtag Ranked', ranked_id, NULL, 22, '2026-10-27 23:00 UTC'::timestamptz FROM hashtag_players
UNION ALL
SELECT 'onenumberhoops.com', 9004, 'Hashtag Ranked', ranked_id, NULL, 40, now() FROM hashtag_players
UNION ALL
SELECT 'onenumberhoops.com', 9005, 'Trade Only', trade_only_id, NULL, 40, now() FROM hashtag_players;
UPDATE public.dynasty_rankings SET trade_value = 999.9 WHERE source='onenumberhoops.com' AND source_rank IN (9004,9005);
CREATE TEMP TABLE hashtag_trade_before AS SELECT * FROM public.dynasty_rankings WHERE source='onenumberhoops.com';
CREATE TEMP TABLE hashtag_picks_before AS TABLE public.dynasty_pick_values;
DELETE FROM private.work_items WHERE kind='sync-rankings';
DELETE FROM private.work_kinds WHERE kind='sync-rankings';
\ir ../../supabase/migrations/20261129000100_restore_hashtag_rankings.sql
\ir ../../supabase/migrations/20261130000100_player_page_speed.sql
\ir ../../supabase/migrations/20270115000000_restrict_trade_value_review_auth.sql

DO $$
DECLARE fixture record; players record; forecast record; profile jsonb; inputs jsonb; trade_id uuid;
  retarget_id uuid := gen_random_uuid(); visible_count int; hints_before bigint; hints_after bigint;
  err_state text; err_msg text; throwaway jsonb;
BEGIN
  SELECT * INTO fixture FROM hashtag_fixture;
  SELECT * INTO players FROM hashtag_players;
  PERFORM pg_temp.check_rules((SELECT dynasty_rank=9001 AND dynasty_rank_source='hashtagbasketball.com'
    AND dynasty_rank_fetched_at='2026-10-27 23:00 UTC'::timestamptz FROM public.players WHERE id=players.ranked_id),
    'migration restores the retained Hashtag rank immediately');
  PERFORM pg_temp.check_rules((SELECT dynasty_rank IS NULL AND dynasty_rank_source IS NULL
    AND dynasty_rank_fetched_at IS NULL FROM public.players WHERE id=players.trade_only_id),
    'migration clears a trade-only screen rank');
  PERFORM pg_temp.check_rules(NOT EXISTS((SELECT * FROM public.dynasty_rankings WHERE source='onenumberhoops.com'
    EXCEPT SELECT * FROM hashtag_trade_before) UNION ALL
    (SELECT * FROM hashtag_trade_before EXCEPT SELECT * FROM public.dynasty_rankings WHERE source='onenumberhoops.com')),
    'migration preserves every OneNumberHoops player row');
  PERFORM pg_temp.check_rules(NOT EXISTS((SELECT * FROM public.dynasty_pick_values EXCEPT SELECT * FROM hashtag_picks_before)
    UNION ALL (SELECT * FROM hashtag_picks_before EXCEPT SELECT * FROM public.dynasty_pick_values)),
    'migration preserves every trade pick value');
  PERFORM set_config('request.jwt.claim.sub',fixture.user_ids[1]::text,true);
  SELECT * INTO forecast FROM public.get_dynasty_forecast_inputs(fixture.league_id,fixture.member_ids[1],
    public.current_season_year_et(),ARRAY[players.ranked_id]);
  PERFORM pg_temp.check_rules(forecast.ranking_source='hashtagbasketball.com' AND forecast.five_year_rank=9001
    AND forecast.three_year_rank=9002 AND forecast.rookie_rank=9003 AND forecast.trade_value IS NULL,
    'all three forecast ranks use Hashtag when a newer trade row exists');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT 1 FROM public.get_dynasty_forecast_inputs(fixture.league_id,
    fixture.member_ids[1]) WHERE player_id=players.trade_only_id), 'trade-only players do not enter the ranking list');
  FOREACH profile IN ARRAY ARRAY[
    public.view_player(fixture.league_id,fixture.member_ids[1],jsonb_build_object('playerId',players.ranked_id,'section','overview')),
    public.view_player(fixture.league_id,fixture.member_ids[1],jsonb_build_object('playerId',players.ranked_id))
  ] LOOP
    PERFORM pg_temp.check_rules((profile->'player'->>'five_year_points')::numeric=31.7
      AND (profile->'player'->>'three_year_points')::numeric=29.1
      AND (profile->'player'->>'dynasty_rank')::int=9001 AND NOT (profile->'player' ? 'trade_value'),
      'player view renders Hashtag forecasts for '||COALESCE(profile->'pickup'->>'status','full'));
  END LOOP;
  inputs:=private.build_trade_estimate_inputs(fixture.user_ids[1],fixture.member_ids[1],jsonb_build_array(jsonb_build_object(
    'fromMemberId',fixture.member_ids[1],'toMemberId',fixture.member_ids[2],'playerId',players.ranked_id)),false);
  PERFORM pg_temp.check_rules((inputs->'players'->0->>'trade_value')::numeric=999.9
    AND inputs->'players'->0->>'ranking_source'='onenumberhoops.com'
    AND (inputs->'players'->0->>'five_year_rank')::int=9004,
    'live estimates keep OneNumberHoops player values and source metadata');
  INSERT INTO public.trades(league_id,league_season_id,proposer_member_id,recipient_member_id,status)
    VALUES(fixture.league_id,fixture.season_id,fixture.member_ids[1],fixture.member_ids[2],'pending') RETURNING id INTO trade_id;
  INSERT INTO public.trade_items(trade_id,side,player_id,from_member_id,to_member_id)
    VALUES(trade_id,'proposer',players.ranked_id,fixture.member_ids[1],fixture.member_ids[2]);
  inputs:=public.get_trade_estimate_reanalysis_inputs(trade_id,'hashtag-restoration');
  PERFORM pg_temp.check_rules((inputs->'players'->0->>'trade_value')::numeric=999.9
    AND inputs->'players'->0->>'ranking_source'='onenumberhoops.com',
    'historical re-analysis keeps OneNumberHoops player values');
  UPDATE public.dynasty_rankings SET player_id=NULL,source_player_id='hashtag-restoration-review'
    WHERE source='onenumberhoops.com' AND source_rank=9004;
  INSERT INTO public.players(id, sportsdata_id, first_name, last_name, nba_team, position)
    VALUES(retarget_id, 'hashtag-restoration-retarget', 'Retarget', 'Player', 'DAL', 'PG'::public.nba_position);
  INSERT INTO public.trade_value_reviews(source_id,source_name,source_team,source_positions,trade_value,reason,candidate_ids,fetched_at)
    VALUES('hashtag-restoration-review','Hashtag Ranked','DAL',ARRAY['PG'],999.9,'fixture',ARRAY[players.ranked_id],now()),
          ('hashtag-restoration-service','Service Review','DAL',ARRAY['PG'],500.0,'fixture',ARRAY[retarget_id],now());

  PERFORM pg_temp.check_rules(NOT has_table_privilege('anon','public.trade_value_reviews','SELECT')
    AND NOT has_function_privilege('anon','public.resolve_trade_value_review(text,uuid)','EXECUTE'),
    'anon cannot read or resolve global trade value reviews');

  PERFORM set_config('request.jwt.claim.sub',fixture.user_ids[1]::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',fixture.user_ids[1],'role','authenticated','app_metadata','{}'::jsonb)::text,true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO visible_count FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review';
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-review',players.ranked_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.check_rules(visible_count=0, 'league commissioner cannot read global trade value reviews');
  PERFORM pg_temp.check_rules(err_state='42501' AND err_msg LIKE '%Only platform admins%',
    'league commissioner cannot resolve global trade value reviews');

  PERFORM set_config('request.jwt.claim.sub',fixture.user_ids[2]::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',fixture.user_ids[2],'role','authenticated','app_metadata','{}'::jsonb)::text,true);
  SET LOCAL ROLE authenticated;
  throwaway := public.create_league('Hashtag Auth Throwaway','Throwaway Team',200);
  RESET ROLE;
  SELECT COALESCE(sum(revision),0) INTO hints_before FROM public.league_change_hints WHERE topic='resources';
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO visible_count FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review';
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-review',players.ranked_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  SELECT COALESCE(sum(revision),0) INTO hints_after FROM public.league_change_hints WHERE topic='resources';
  PERFORM pg_temp.check_rules(EXISTS(SELECT 1 FROM public.league_members
    WHERE league_id=(throwaway->>'id')::uuid AND user_id=fixture.user_ids[2] AND role='commissioner'),
    'self-minted user became commissioner of a throwaway league');
  PERFORM pg_temp.check_rules(visible_count=0, 'self-minted commissioner cannot read global trade value reviews');
  PERFORM pg_temp.check_rules(err_state='42501' AND err_msg LIKE '%Only platform admins%',
    'self-minted commissioner cannot resolve global trade value reviews');
  PERFORM pg_temp.check_rules(hints_after=hints_before
    AND (SELECT resolved_player_id IS NULL FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review'),
    'denied self-minted commissioner leaves reviews and resource hints unchanged');

  PERFORM set_config('request.jwt.claim.sub',fixture.user_ids[2]::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',fixture.user_ids[2],'role','authenticated','app_metadata',jsonb_build_object('role','admin'))::text,true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO visible_count FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review';
  PERFORM public.resolve_trade_value_review('hashtag-restoration-review',players.ranked_id);
  RESET ROLE;
  PERFORM pg_temp.check_rules(visible_count=1, 'platform admin can read global trade value reviews');
  PERFORM pg_temp.check_rules((SELECT resolved_player_id=players.ranked_id AND resolved_by=fixture.user_ids[2]
    FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review'),
    'platform admin records resolved player and actor');
  PERFORM pg_temp.check_rules((SELECT dynasty_rank=9001 AND dynasty_rank_source='hashtagbasketball.com'
    FROM public.players WHERE id=players.ranked_id), 'trade match review preserves the Hashtag screen rank');

  SELECT COALESCE(sum(revision),0) INTO hints_before FROM public.league_change_hints WHERE topic='resources';
  SET LOCAL ROLE authenticated;
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-review',retarget_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  SELECT COALESCE(sum(revision),0) INTO hints_after FROM public.league_change_hints WHERE topic='resources';
  PERFORM pg_temp.check_rules(err_state='22023' AND err_msg LIKE '%already resolved%',
    're-resolving an already-resolved review to another player fails');
  PERFORM pg_temp.check_rules(hints_after=hints_before
    AND (SELECT resolved_player_id=players.ranked_id FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-review')
    AND (SELECT player_id=players.ranked_id FROM public.dynasty_rankings WHERE source='onenumberhoops.com' AND source_player_id='hashtag-restoration-review'),
    'rejected re-resolution preserves existing mapping and resource hints');

  SET LOCAL ROLE authenticated;
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-review',players.ranked_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  SELECT COALESCE(sum(revision),0) INTO hints_after FROM public.league_change_hints WHERE topic='resources';
  PERFORM pg_temp.check_rules(err_state='22023' AND err_msg LIKE '%already resolved%' AND hints_after=hints_before,
    'repeated re-resolution with the same player fails without bumping resource hints');

  SET LOCAL ROLE authenticated;
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-missing',retarget_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.check_rules(err_state='22023' AND err_msg LIKE '%Review not found%',
    'unknown review id still reports not found');

  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','service_role')::text,true);
  SET LOCAL ROLE service_role;
  SELECT count(*) INTO visible_count FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-service';
  PERFORM public.resolve_trade_value_review('hashtag-restoration-service',retarget_id);
  err_state := NULL; err_msg := NULL;
  BEGIN
    PERFORM public.resolve_trade_value_review('hashtag-restoration-service',retarget_id);
  EXCEPTION WHEN OTHERS THEN
    err_state := SQLSTATE; err_msg := SQLERRM;
  END;
  RESET ROLE;
  PERFORM pg_temp.check_rules(visible_count=1
    AND (SELECT resolved_player_id=retarget_id AND resolved_by IS NULL FROM public.trade_value_reviews WHERE source_id='hashtag-restoration-service'),
    'service_role can read and resolve unresolved global trade value reviews');
  PERFORM pg_temp.check_rules(err_state='22023' AND err_msg LIKE '%already resolved%',
    'service_role cannot re-resolve an already-resolved trade value review');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
