BEGIN;
\ir rules-support.sql

INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
  SELECT 2141, w, date '2141-01-01' + (w-1)*7, date '2141-01-07' + (w-1)*7 FROM generate_series(1,22) w;

DO $$
DECLARE
  f record;
  other record;
  final public.matchups%ROWTYPE;
  eliminated uuid[];
  client_key text := repeat('a',64);
  resource text;
  week int;
  team uuid;
  page jsonb;
  first_week jsonb;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(4, 2141);
  SELECT * INTO other FROM pg_temp.rules_fixture(2, 2141);
  UPDATE public.leagues SET playoff_start_week=19, playoff_entrants=4, playoff_round_lengths=ARRAY[1,2]
    WHERE id=f.league_id;
  UPDATE public.league_seasons SET playoff_start_week=19 WHERE id=f.season_id;
  INSERT INTO public.matchups(league_id, league_season_id, week_number, home_member_id, away_member_id,
    matchup_type, winner_member_id, is_finalized, finalized_at)
    VALUES(f.league_id, f.season_id, 18, f.member_ids[1], f.member_ids[2], 'regular_season', f.member_ids[1], true, now());
  PERFORM public.generate_playoff_bracket_atomic(f.league_id);
  UPDATE public.matchups SET winner_member_id=home_member_id, is_finalized=true, finalized_at=now()
    WHERE league_season_id=f.season_id AND matchup_type='playoff_semifinal';
  PERFORM public.advance_playoff_bracket_atomic(f.league_id);
  SELECT * INTO STRICT final FROM public.matchups WHERE league_season_id=f.season_id AND matchup_type='playoff_final';
  PERFORM pg_temp.check_rules(final.week_number=20 AND final.end_week_number=21, 'generated a weeks 20–21 final');

  -- Old one-week games have no stored end. Keep one of each representation in the same bracket.
  UPDATE public.matchups SET end_week_number=NULL WHERE league_season_id=f.season_id AND playoff_round=1 AND playoff_position=1;
  SELECT array_agg(away_member_id ORDER BY playoff_position) INTO eliminated FROM public.matchups
    WHERE league_season_id=f.season_id AND playoff_round=1;
  INSERT INTO public.matchups(league_id, league_season_id, week_number, end_week_number, home_member_id,
    away_member_id, matchup_type, is_voided) VALUES
    (f.league_id, f.season_id, 20, 21, eliminated[1], eliminated[2], 'playoff_final', true),
    (other.league_id, other.season_id, 20, 21, other.member_ids[1], other.member_ids[2], 'playoff_final', false);

  FOREACH week IN ARRAY ARRAY[20,21] LOOP
    FOREACH resource IN ARRAY ARRAY['scores','schedule','matchups','playoff-bracket'] LOOP
      page := public.public_read_v2(f.league_id, resource, jsonb_build_object('week',week), client_key);
      PERFORM pg_temp.check_rules(page @> '{"status":200,"hasMore":false}' AND jsonb_array_length(page->'items')=1
        AND page#>>'{items,0,id}'=final.id::text AND page#>>'{items,0,weekNumber}'='20'
        AND page#>>'{items,0,endWeekNumber}'='21', resource || ' week ' || week || ' returns the generated final');
      IF resource='playoff-bracket' AND week=20 THEN first_week := page; END IF;
    END LOOP;
  END LOOP;
  FOREACH team IN ARRAY ARRAY[final.home_member_id,final.away_member_id] LOOP
    page := public.public_read_v2(f.league_id, 'playoff-bracket', jsonb_build_object('week',21,'team',team), client_key);
    PERFORM pg_temp.check_rules(page=first_week, 'unchanged week 21 page for finalist ' || team);
  END LOOP;
  page := public.public_read_v2(f.league_id, 'playoff-bracket', '{"week":19}', client_key);
  PERFORM pg_temp.check_rules(jsonb_array_length(page->'items')=2
    AND page->'items' @> '[{"matchupType":"playoff_semifinal","endWeekNumber":null},{"matchupType":"playoff_semifinal","endWeekNumber":19}]',
    'week 19 includes both one-week semifinals and no final');
  FOREACH week IN ARRAY ARRAY[18,22] LOOP
    page := public.public_read_v2(f.league_id, 'playoff-bracket', jsonb_build_object('week',week), client_key);
    PERFORM pg_temp.check_rules(page='{"status":200,"items":[],"hasMore":false}', 'no playoff in week ' || week);
  END LOOP;
  page := public.public_read_v2(f.league_id, 'playoff-bracket', jsonb_build_object('week',21,'team',eliminated[1]), client_key);
  PERFORM pg_temp.check_rules(page='{"status":200,"items":[],"hasMore":false}', 'an eliminated team cannot see a voided final');
  page := public.public_read_v2(f.league_id, 'playoff-bracket', jsonb_build_object('week',21,'team',other.member_ids[1]), client_key);
  PERFORM pg_temp.check_rules(page='{"status":404}', 'a team from a different league stays out of scope');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
