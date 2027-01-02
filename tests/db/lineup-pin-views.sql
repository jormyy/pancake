\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
DO $$
DECLARE
  f record; starter uuid := gen_random_uuid(); reserve uuid := gen_random_uuid(); matchup uuid := gen_random_uuid();
  day date := (now() AT TIME ZONE 'America/New_York')::date;
  target jsonb; roster jsonb; lineup jsonb; home jsonb; compact jsonb; spectator jsonb; failed text;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(3, 9627);
  UPDATE public.leagues SET timezone = 'America/New_York' WHERE id = f.league_id;
  INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end) VALUES (9627, 1, day, day+6);
  INSERT INTO public.matchups(id, league_id, league_season_id, week_number, home_member_id, away_member_id)
    VALUES (matchup, f.league_id, f.season_id, 1, f.member_ids[1], f.member_ids[2]);
  INSERT INTO public.players(id, first_name, last_name, position, nba_team)
    VALUES (starter, 'Harper', 'Lane', 'PG', 'BOS'), (reserve, 'Sam', 'Lake', 'PG', 'NYK');
  INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
    VALUES (f.league_id, f.season_id, f.member_ids[1], starter, 'draft'),
           (f.league_id, f.season_id, f.member_ids[2], reserve, 'draft');
  INSERT INTO public.weekly_lineups(league_id, league_season_id, member_id, player_id, game_date, slot_type)
    VALUES (f.league_id, f.season_id, f.member_ids[1], starter, day, 'PG');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  PERFORM public.set_lineup_player_pin(f.league_id, starter, day, 'start');
  PERFORM pg_temp.check_rules(public.view_roster(f.league_id, f.member_ids[1])
    #>> '{roster,0,players,lineupPin}' = 'start', 'owner roster');
  PERFORM pg_temp.check_rules(public.view_lineup(f.league_id, f.member_ids[1])
    #>> '{starters,0,player,lineupPin}' = 'start', 'owner lineup');

  PERFORM set_config('request.jwt.claim.sub', f.user_ids[2]::text, true);
  PERFORM public.set_lineup_player_pin(f.league_id, reserve, day, 'bench');
  target := jsonb_build_object('targetMemberId', f.member_ids[1]);
  roster := public.view_roster(f.league_id, f.member_ids[2], target);
  lineup := public.view_lineup(f.league_id, f.member_ids[2], target);
  home := public.view_home(f.league_id, f.member_ids[2]);
  compact := public.view_home(f.league_id, f.member_ids[2], '{"compact":true}');
  PERFORM pg_temp.check_rules(home #>> '{myLineup,bench,0,lineupPin}' = 'bench'
    AND compact #>> '{myLineup,bench,0,12}' = 'bench', 'owner Home in both formats');

  -- When watching another matchup, even myLineup belongs to someone else.
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[3]::text, true);
  spectator := public.view_home(f.league_id, f.member_ids[3], jsonb_build_object('matchupId', matchup));
  RESET ROLE;
  SELECT string_agg(label, ', ') INTO failed FROM (VALUES
    ('view_roster', roster #> '{roster,0,players}' @> jsonb_build_object('id', starter, 'lineupPin', NULL)),
    ('view_lineup', lineup #> '{starters,0,player}' @> jsonb_build_object('playerId', starter, 'lineupPin', NULL)),
    ('view_home', home #> '{oppLineup,starters,0,player}' @> jsonb_build_object('playerId', starter, 'lineupPin', NULL)),
    ('compact Home', compact #>> '{oppLineup,starters,0,1,1}' = starter::text
      AND compact #> '{oppLineup,starters,0,1,12}' = 'null'),
    ('spectator Home', spectator #>> '{matchup,id}' = matchup::text
      AND spectator #> '{myLineup,starters,0,player,lineupPin}' = 'null'
      AND spectator #> '{oppLineup,bench,0,lineupPin}' = 'null')
  ) checks(label, ok) WHERE ok IS NOT TRUE;
  IF failed IS NOT NULL THEN RAISE EXCEPTION 'Expected public lineups with null private pins: %', failed; END IF;
END;
$$;
ROLLBACK;
