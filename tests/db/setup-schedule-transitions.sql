BEGIN;
\ir rules-support.sql

-- Move the calendar, not the database clock. All fixtures, including any
-- preloaded weeks for the current year, are restored by the rollback.
CREATE FUNCTION pg_temp.setup_calendar(p_offset int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.season_weeks(season_year,week_number,week_start,week_end)
  SELECT public.current_season_year_et(), w, first_day, first_day+6
    FROM generate_series(1,24) w
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'America/New_York')::date + p_offset + 7*(w-1) AS first_day) dates
  ON CONFLICT (season_year,week_number) DO UPDATE SET week_start=excluded.week_start,week_end=excluded.week_end;
  UPDATE public.season_weeks SET week_start=week_start-365,week_end=week_end-365
   WHERE season_year=public.current_season_year_et() AND week_number>24 AND p_offset <= -168;
$$;

CREATE FUNCTION pg_temp.setup_manager() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE u uuid:=gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(u,u||'@example.test','{}');
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  RETURN u;
END $$;

CREATE FUNCTION pg_temp.setup_league(p_teams int DEFAULT 4, p_playoff_plan jsonb DEFAULT NULL,
  OUT league uuid, OUT season uuid, OUT owner_id uuid, OUT invite text)
LANGUAGE plpgsql AS $$
DECLARE created jsonb;
BEGIN
  owner_id:=pg_temp.setup_manager();
  SET LOCAL ROLE authenticated;
  created:=public.create_league('Setup schedule','Owls',250);
  RESET ROLE;
  league:=(created->>'id')::uuid;
  invite:=created->>'invite_code';
  SELECT id INTO season FROM public.league_seasons WHERE league_id=league AND is_current;
  FOR i IN 2..p_teams LOOP
    PERFORM pg_temp.setup_manager();
    SET LOCAL ROLE authenticated;
    PERFORM public.join_league_by_invite_code(invite,'Team '||i);
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  IF p_playoff_plan IS NOT NULL THEN
    SET LOCAL ROLE authenticated;
    PERFORM public.update_league_configuration_atomic(league,p_playoff_plan);
    PERFORM set_config('request.jwt.claim.sub','',true);
    SET LOCAL ROLE service_role;
    PERFORM public.generate_playoff_bracket_atomic(league);
    RESET ROLE;
    RETURN;
  END IF;
  PERFORM public.update_league_settings_atomic(league,'{"trade_deadline":"02-11","skipped_weeks":[3]}');
  PERFORM set_config('request.jwt.claim.sub','',true);
  SET LOCAL ROLE service_role;
  PERFORM public.replace_regular_season_matchups_atomic(league,season,false,'[]');
  RESET ROLE;
END $$;

DO $$
DECLARE f record; fifth uuid; joined uuid; d public.drafts; original uuid[];
BEGIN
  PERFORM pg_temp.setup_calendar(7);
  SELECT * INTO f FROM pg_temp.setup_league();
  fifth:=pg_temp.setup_manager();
  SET LOCAL ROLE authenticated;
  PERFORM public.join_league_by_invite_code(f.invite,'Comets');
  RESET ROLE;
  SELECT id INTO joined FROM league_members WHERE league_id=f.league AND user_id=fifth;
  PERFORM pg_temp.check_rules((SELECT count(*)=12 FROM jsonb_array_elements(public.view_league_schedule(f.league,joined)->'schedule') row
    WHERE row->>'matchupId' IS NOT NULL),'future schedule gives the fifth team twelve games and three byes');
  SELECT array_agg(id ORDER BY id) INTO original FROM matchups WHERE league_season_id=f.season;
  PERFORM pg_temp.check_rules(cardinality(original)=30 AND NOT EXISTS(SELECT FROM matchups WHERE league_season_id=f.season AND week_number=3),
    'future join keeps the saved skipped week');
  PERFORM pg_temp.setup_calendar(0);
  d:=public.start_auction_draft_atomic(f.league);
  PERFORM pg_temp.check_rules((SELECT count(*)=5 FROM draft_orders WHERE draft_id=d.id)
    AND (SELECT array_agg(id ORDER BY id)=original FROM matchups WHERE league_season_id=f.season),
    'a complete five-team schedule survives the first day and draft launch unchanged');
END $$;

DO $$
DECLARE f record; original uuid[]; d public.drafts;
BEGIN
  PERFORM pg_temp.setup_calendar(-1);
  SELECT * INTO f FROM pg_temp.setup_league();
  SELECT array_agg(id ORDER BY id) INTO original FROM matchups WHERE league_season_id=f.season;
  PERFORM pg_temp.setup_manager();
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.reject_rules(format('SELECT public.join_league_by_invite_code(%L,%L)',f.invite,'Comets'),
    '%schedule is locked%', 'week one closes invites to an existing schedule');
  RESET ROLE;
  PERFORM pg_temp.check_rules((SELECT count(*)=4 FROM league_members WHERE league_id=f.league)
    AND (SELECT count(*)=4 FROM waiver_priorities WHERE league_id=f.league)
    AND (SELECT count(*)=36 FROM draft_picks WHERE league_id=f.league), 'no membership, waiver spot or picks leak from a refused join');
  PERFORM pg_temp.check_rules((public.replace_regular_season_matchups_atomic(f.league,f.season)->>'skipped')::boolean,
    'generate still skips the locked games');
  PERFORM pg_temp.reject_rules(format('SELECT public.replace_regular_season_matchups_atomic(%L,%L,true)',f.league,f.season),
    'The season has started%', 'reset stays locked');
  SET LOCAL ROLE service_role;
  d:=public.start_auction_draft_atomic(f.league);
  PERFORM public.stop_draft_atomic(d.id,f.owner_id);
  RESET ROLE;
  PERFORM pg_temp.check_rules((SELECT status='active' FROM leagues WHERE id=f.league)
    AND (SELECT count(*)=4 FROM draft_orders WHERE draft_id=d.id)
    AND (SELECT array_agg(id ORDER BY id)=original FROM matchups WHERE league_season_id=f.season),
    'the original four can activate without losing a game');
END $$;

DO $$
DECLARE f record; u uuid; d public.drafts;
BEGIN
  PERFORM pg_temp.setup_calendar(-1);
  SELECT * INTO f FROM pg_temp.setup_league();
  -- An invite accepted by the previous version has already committed.
  u:=pg_temp.setup_manager();
  INSERT INTO league_members(league_id,user_id,team_name) VALUES(f.league,u,'Comets');
  PERFORM pg_temp.reject_rules(format('SELECT public.start_auction_draft_atomic(%L)',f.league),
    '%missing from the locked schedule%', 'a legacy missing team cannot draft without games');
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT FROM drafts WHERE league_id=f.league), 'no half-started auction');
  PERFORM pg_temp.setup_calendar(-190);
  d:=public.start_auction_draft_atomic(f.league);
  PERFORM pg_temp.check_rules((SELECT is_current AND season_year=private.setup_season_year_et() FROM league_seasons WHERE id=d.league_season_id)
    AND (SELECT count(*)=5 FROM draft_orders WHERE draft_id=d.id), 'legacy league can finish setup when the next year opens');
END $$;

DO $$
DECLARE f record; original uuid[]; assets jsonb; current_id uuid; m uuid; other_member record;
  room public.drafts; d public.drafts; y int:=public.current_season_year_et();
BEGIN
  PERFORM pg_temp.setup_calendar(-9);
  SELECT * INTO f FROM pg_temp.setup_league();
  SELECT id INTO m FROM league_members WHERE league_id=f.league AND user_id=f.owner_id;
  room:=public.create_mock_draft_room_atomic(f.league,m,f.owner_id,'Practice');
  SELECT id,user_id INTO other_member FROM league_members WHERE league_id=f.league AND id<>m LIMIT 1;
  PERFORM public.join_mock_draft_room_atomic(room.id,other_member.id,other_member.user_id);
  PERFORM public.start_mock_draft_room_atomic(room.id,m,f.owner_id);
  SELECT array_agg(id ORDER BY id) INTO original FROM matchups WHERE league_season_id=f.season;
  SELECT jsonb_object_agg(id,jsonb_build_array(season_year+1,round,original_owner_id,current_owner_id)) INTO assets FROM draft_picks WHERE league_id=f.league;
  -- The score worker can certify a 0-0 tie even with no draft or lineups.
  PERFORM public.finalize_score_week_atomic(f.league,f.season,1,
    (SELECT jsonb_agg(jsonb_build_object('id',id,'home_points',0,'away_points',0,'home_max_possible_points',0,
      'away_max_possible_points',0,'score_read_started_at',now(),'input_token',public.capture_score_inputs(f.season,1)))
     FROM matchups WHERE league_season_id=f.season AND week_number=1),
    (SELECT jsonb_agg(jsonb_build_object('member_id',id,'wins',0,'losses',0,'ties',1,'points_for',0,'points_against',0,'max_possible_points',0))
     FROM league_members WHERE league_id=f.league));
  PERFORM pg_temp.setup_calendar(-190);
  PERFORM private.roll_setup_league_seasons();
  PERFORM private.roll_setup_league_seasons();
  SELECT id INTO current_id FROM league_seasons WHERE league_id=f.league AND is_current AND season_year=y+1;
  PERFORM pg_temp.check_rules(current_id IS NOT NULL, 'scheduled setup rolls after the last week even with empty score-worker ties');
  PERFORM pg_temp.check_rules((SELECT array_agg(id ORDER BY id)=original AND count(*) FILTER (WHERE is_finalized)=2 FROM matchups WHERE league_season_id=f.season)
    AND (SELECT count(*)=4 FROM standings WHERE league_season_id=f.season)
    AND NOT EXISTS(SELECT FROM matchups WHERE league_season_id=current_id), 'locked rows and standings stay in the old year, not the new one');
  PERFORM pg_temp.check_rules((SELECT jsonb_object_agg(id,jsonb_build_array(season_year,round,original_owner_id,current_owner_id))=assets FROM draft_picks WHERE league_id=f.league)
    AND (SELECT trade_deadline=make_date(y+1,2,11) AND auction_budget=250 FROM leagues WHERE id=f.league)
    AND (SELECT skipped_weeks=ARRAY[3] FROM league_seasons WHERE id=current_id), 'roll shifts owned picks and deadline once and keeps settings');
  PERFORM pg_temp.check_rules((SELECT count(*)=4 FROM waiver_priorities old JOIN waiver_priorities fresh USING(member_id,priority)
      WHERE old.league_season_id=f.season AND fresh.league_season_id=current_id)
    AND (SELECT count(*)=4 FROM faab_balances old JOIN faab_balances fresh USING(member_id,balance)
      WHERE old.league_season_id=f.season AND fresh.league_season_id=current_id)
    AND (SELECT count(*)=2 FROM draft_orders WHERE draft_id=room.id)
    AND (SELECT is_mock AND status='in_progress' AND league_season_id=current_id FROM drafts WHERE id=room.id), 'waivers, balances and practice room carry forward');
  PERFORM pg_temp.setup_manager();
  PERFORM public.join_league_by_invite_code(f.invite,'New year');
  PERFORM pg_temp.check_rules((SELECT min(season_year)=y+1 AND count(*)=45 FROM draft_picks WHERE league_id=f.league),
    'a new invite does not mint a rookie draft for an unplayed year');
  INSERT INTO season_weeks(season_year,week_number,week_start,week_end)
    SELECT y+1,week_number,week_start+365,week_end+365 FROM season_weeks WHERE season_year=y
    ON CONFLICT (season_year,week_number) DO UPDATE SET week_start=excluded.week_start,week_end=excluded.week_end;
  d:=public.start_auction_draft_atomic(f.league);
  PERFORM public.stop_draft_atomic(d.id,f.owner_id);
  PERFORM public.replace_regular_season_matchups_atomic(f.league,current_id);
  PERFORM pg_temp.check_rules((SELECT count(*)=30 AND bool_and(week_number<>3 AND NOT is_finalized) FROM matchups WHERE league_season_id=current_id)
    AND (SELECT count(*)=5 FROM draft_orders WHERE draft_id=d.id), 'the new season activates with clean games and the saved break');
END $$;

DO $$
DECLARE f record; g record; d public.drafts;
BEGIN
  PERFORM pg_temp.setup_calendar(-1);
  SELECT * INTO f FROM pg_temp.setup_league();
  SELECT * INTO g FROM pg_temp.setup_league();
  PERFORM pg_temp.setup_calendar(-190);
  SET LOCAL ROLE service_role;
  d:=public.start_auction_draft_atomic(f.league);
  RESET ROLE;
  PERFORM pg_temp.check_rules((SELECT is_current AND season_year=private.setup_season_year_et() FROM league_seasons WHERE id=d.league_season_id)
    AND d.status='in_progress' AND NOT d.is_mock, 'auction before the next scheduled sweep starts in the next year');
  PERFORM pg_temp.check_rules((SELECT season_year=public.current_season_year_et() FROM league_seasons WHERE id=g.season AND is_current),
    'starting an auction does not roll other leagues');
  PERFORM pg_temp.setup_manager();
  SET LOCAL ROLE authenticated;
  PERFORM public.join_league_by_invite_code(g.invite,'Between seasons');
  RESET ROLE;
  PERFORM pg_temp.check_rules((SELECT season_year=private.setup_season_year_et() FROM league_seasons WHERE league_id=g.league AND is_current)
    AND (SELECT count(*)=5 FROM league_members WHERE league_id=g.league), 'an invite between seasons can join before the next sweep');
END $$;

DO $$
DECLARE f record; d public.drafts;
BEGIN
  PERFORM pg_temp.setup_calendar(-1);
  SELECT * INTO f FROM pg_temp.setup_league();
  UPDATE matchups SET home_points=20 WHERE league_season_id=f.season AND week_number=1;
  PERFORM pg_temp.setup_calendar(-190);
  PERFORM private.roll_setup_league_seasons();
  d:=public.start_auction_draft_atomic(f.league,p_is_mock=>true);
  PERFORM pg_temp.check_rules(d.is_mock AND d.league_season_id=f.season, 'practice does not advance the season');
  PERFORM pg_temp.reject_rules(format('SELECT public.start_auction_draft_atomic(%L)',f.league),
    '%season has ended%', 'no real auction for a finished year with evidence of play');
  PERFORM pg_temp.check_rules((SELECT is_current AND season_year=public.current_season_year_et() FROM league_seasons WHERE id=f.season)
    AND (SELECT count(*)=2 FROM matchups WHERE league_season_id=f.season AND home_points=20)
    AND NOT EXISTS(SELECT FROM drafts WHERE league_id=f.league AND NOT is_mock), 'played season and draft state unchanged');
END $$;

DO $$
DECLARE f record; u uuid; d public.drafts;
BEGIN
  PERFORM pg_temp.setup_calendar(7);
  SELECT * INTO f FROM pg_temp.setup_league();
  u:=pg_temp.setup_manager();
  INSERT INTO league_members(league_id,user_id,team_name) VALUES(f.league,u,'Comets');
  d:=public.start_auction_draft_atomic(f.league);
  PERFORM pg_temp.check_rules((SELECT count(*)=12 FROM matchups game JOIN league_members member
    ON member.id IN (game.home_member_id,game.away_member_id)
    WHERE game.league_season_id=f.season AND member.user_id=u), 'launch repairs a legacy schedule while it is still editable');
END $$;

DO $$
DECLARE f record; result jsonb;
BEGIN
  PERFORM pg_temp.setup_calendar(7);
  SELECT * INTO f FROM pg_temp.setup_league();
  FOR i IN 5..9 LOOP
    PERFORM pg_temp.setup_manager();
    PERFORM public.join_league_by_invite_code(f.invite,'Team '||i);
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',f.owner_id::text,true);
  PERFORM public.update_league_settings_atomic(f.league,'{"playoff_total_weeks":5,"playoff_round_weeks":[2,3]}');
  PERFORM pg_temp.setup_manager();
  PERFORM public.join_league_by_invite_code(f.invite,'Team 10');
  PERFORM pg_temp.check_rules((SELECT count(*)=10 FROM league_members WHERE league_id=f.league)
    AND NOT EXISTS(SELECT FROM matchups WHERE league_season_id=f.season), 'an obsolete playoff plan does not block the tenth invite or leave a stale preview');
  PERFORM pg_temp.reject_rules(format('SELECT public.start_auction_draft_atomic(%L)',f.league),'Playoffs need 3 rounds%',
    'the commissioner still needs to fit the third round');
  PERFORM set_config('request.jwt.claim.sub',f.owner_id::text,true);
  PERFORM public.update_league_settings_atomic(f.league,'{"playoff_round_weeks":[1,2,2]}');
  PERFORM public.start_auction_draft_atomic(f.league);
  result:=public.replace_regular_season_matchups_atomic(f.league,f.season);
  PERFORM pg_temp.check_rules((result->>'inserted')::int=75,'after the repair the ten teams can draft and generate a full schedule');
END $$;

CREATE FUNCTION pg_temp.check_playoff_setup(route text, teams int, plan jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  f record; frozen public.league_seasons; games jsonb; members uuid[]; d public.drafts;
  target int; expected int := teams;
BEGIN
  PERFORM pg_temp.setup_calendar(CASE WHEN route='auction' THEN -167 ELSE 7 END);
  SELECT * INTO f FROM pg_temp.setup_league(teams,plan);
  SELECT * INTO STRICT frozen FROM league_seasons WHERE id=f.season;
  SELECT jsonb_agg(m ORDER BY id) INTO games FROM matchups m WHERE league_season_id=f.season;
  SELECT array_agg(id) INTO members FROM league_members WHERE league_id=f.league;
  PERFORM private.roll_setup_league_seasons();
  PERFORM pg_temp.check_rules((SELECT is_current FROM league_seasons WHERE id=f.season)
    AND CASE WHEN plan ? 'playoff_entrants' THEN cardinality(frozen.playoff_bracket_seed_ids)=teams
      ELSE frozen.playoff_bracket_seed_ids IS NULL AND cardinality(frozen.playoff_seed_member_ids)=teams END
    AND jsonb_array_length(games)=teams/2, route||': seeding alone does not retire an open setup');

  PERFORM pg_temp.setup_calendar(-168);
  target:=private.setup_season_year_et();
  IF route IN ('sweep','skipped') THEN
    PERFORM private.roll_setup_league_seasons();
    PERFORM private.roll_setup_league_seasons();
  ELSIF route='invite' THEN
    PERFORM pg_temp.setup_manager();
    SET LOCAL ROLE authenticated;
    PERFORM public.join_league_by_invite_code(f.invite,'New season');
    RESET ROLE;
    expected:=teams+1;
  END IF;
  IF route<>'auction' THEN
    PERFORM pg_temp.check_rules((SELECT season_year=target AND id<>f.season FROM league_seasons
      WHERE league_id=f.league AND is_current), route||': setup rolls before auction launch');
  END IF;

  SET LOCAL ROLE service_role;
  d:=public.start_auction_draft_atomic(f.league);
  RESET ROLE;
  PERFORM pg_temp.check_rules(d.league_id=f.league AND NOT d.is_mock AND d.status='in_progress'
    AND (SELECT count(*)=expected AND array_agg(member_id) @> members FROM draft_orders WHERE draft_id=d.id)
    AND (SELECT count(*)=expected AND bool_and(remaining=250) FROM draft_budgets WHERE draft_id=d.id)
    AND (SELECT min(season_year)=target AND count(*)=expected*9 FROM draft_picks WHERE league_id=f.league),
    route||': original managers enter a real auction with budgets and no phantom rookie class');
  PERFORM pg_temp.check_rules((SELECT to_jsonb(s)=to_jsonb(frozen)||'{"is_current":false,"setup_preview":true}'::jsonb
      FROM league_seasons s WHERE id=f.season)
    AND (SELECT jsonb_agg(m ORDER BY id)=games FROM matchups m WHERE league_season_id=f.season),
    route||': original snapshot and matchups stay in the expired year');
  PERFORM pg_temp.check_rules((SELECT is_current AND NOT setup_preview AND season_year=target
      AND playoff_start_week=frozen.playoff_start_week AND skipped_weeks=frozen.skipped_weeks
      AND playoff_round_weeks IS NULL AND playoff_seed_member_ids IS NULL AND playoff_bracket_seed_ids IS NULL
      FROM league_seasons WHERE id=d.league_season_id)
    AND NOT EXISTS(SELECT FROM matchups WHERE league_season_id=d.league_season_id)
    AND (SELECT to_jsonb(l) @> (plan-'skipped_weeks') FROM leagues l WHERE id=f.league),
    route||': new season keeps the commissioner plan without frozen rounds or seeds');

  PERFORM public.stop_draft_atomic(d.id,f.owner_id);
  PERFORM public.generate_playoff_bracket_atomic(f.league);
  PERFORM pg_temp.check_rules((SELECT playoff_round_weeks=frozen.playoff_round_weeks FROM league_seasons WHERE id=d.league_season_id)
    AND (SELECT count(*)=teams/2 AND bool_and(week_number=frozen.playoff_start_week
      AND end_week_number=week_number+frozen.playoff_round_weeks[1]-1)
      FROM matchups WHERE league_season_id=d.league_season_id), route||': saved round lengths still generate playable games');
END $$;

SELECT pg_temp.check_playoff_setup('auction',2,'{"playoff_start_week":1,"playoff_entrants":2,"playoff_round_lengths":[2]}');
SELECT pg_temp.check_playoff_setup('invite',2,'{"playoff_start_week":1,"playoff_entrants":2,"playoff_round_lengths":[4]}');
SELECT pg_temp.check_playoff_setup('sweep',4,'{"playoff_start_week":1,"playoff_total_weeks":5,"playoff_round_weeks":[2,3]}');
SELECT pg_temp.check_playoff_setup('skipped',2,'{"playoff_start_week":3,"skipped_weeks":[1,2],"playoff_entrants":2,"playoff_round_lengths":[2]}');

DO $$
DECLARE f record; game public.matchups; payload jsonb; d public.drafts; phase text;
BEGIN
  PERFORM pg_temp.setup_calendar(-15);
  SELECT * INTO f FROM pg_temp.setup_league(2,'{"playoff_start_week":1,"playoff_entrants":2,"playoff_round_lengths":[2]}');
  SELECT * INTO STRICT game FROM matchups WHERE league_season_id=f.season;
  FOREACH phase IN ARRAY ARRAY['setup','archived'] LOOP
    IF phase='archived' THEN
      PERFORM pg_temp.setup_calendar(-168);
      d:=public.start_auction_draft_atomic(f.league);
      PERFORM pg_temp.check_rules(d.league_season_id<>f.season AND d.status='in_progress',
        'an undrafted final leaves next year open for an auction');
    END IF;
    -- An older scoring worker publishes live totals and then the seeded-home tiebreak.
    payload:=jsonb_build_array(jsonb_build_object('id',game.id,'input_token',public.capture_score_inputs(f.season,1),
      'home_points',0,'away_points',0,'home_max_possible_points',0,'away_max_possible_points',0,
      'winner_member_id',game.home_member_id));
    PERFORM public.update_score_points_atomic(f.league,f.season,1,payload);
    payload:=jsonb_set(payload,'{0,input_token}',public.capture_score_inputs(f.season,1));
    PERFORM public.finalize_score_week_atomic(f.league,f.season,1,payload,'[]');
    PERFORM set_config('request.jwt.claim.sub',f.owner_id::text,true);
    PERFORM pg_temp.check_rules((SELECT m IS NOT DISTINCT FROM game FROM matchups m WHERE id=game.id)
      AND NOT EXISTS(SELECT FROM private.score_week_certificates WHERE league_season_id=f.season)
      AND NOT EXISTS(SELECT FROM notification_outbox WHERE data->>'matchupId'=game.id::text
        AND event_type IN ('matchup_final','champion','playoff_eliminated'))
      AND (SELECT public.view_league_history(f.league,id)->'seasons'='[]'::jsonb FROM league_members
        WHERE league_id=f.league AND user_id=f.owner_id),phase||': no scores, final alerts or History champion for a preview');
  END LOOP;
END $$;

DO $$
DECLARE
  plan jsonb:='{"playoff_start_week":1,"playoff_entrants":2,"playoff_round_lengths":[2]}';
  f record; fixture text; game public.matchups; d public.drafts;
BEGIN
  FOREACH fixture IN ARRAY ARRAY['live','tiebreak','champion','lineup','uncertified','empty final'] LOOP
    PERFORM pg_temp.setup_calendar(-167);
    SELECT * INTO f FROM pg_temp.setup_league(2,plan);
    -- Reproduce the persisted live write and final separately, including their revision history.
    UPDATE matchups SET home_points=0,away_points=0 WHERE league_season_id=f.season;
    IF fixture<>'live' THEN
      UPDATE matchups SET is_finalized=true,finalized_at=now(),score_read_started_at=now(),winner_member_id=home_member_id,
        home_points=CASE WHEN fixture='champion' THEN 101 ELSE 0 END,
        away_points=CASE WHEN fixture='champion' THEN 83 ELSE 0 END,
        home_max_possible_points=CASE WHEN fixture<>'tiebreak' THEN 0 END,
        away_max_possible_points=CASE WHEN fixture<>'tiebreak' THEN 0 END WHERE league_season_id=f.season;
      IF fixture='lineup' THEN
        PERFORM private.bump_score_input_revisions(ARRAY['lineup:'||f.season||':2']);
      END IF;
      IF fixture<>'uncertified' THEN
        INSERT INTO private.score_week_certificates VALUES(f.season,1,public.capture_score_inputs(f.season,1));
      END IF;
    END IF;
    SELECT * INTO STRICT game FROM matchups WHERE league_season_id=f.season;
    PERFORM pg_temp.setup_calendar(-168);
    PERFORM private.roll_setup_league_seasons();
    IF fixture='empty final' THEN
      PERFORM set_config('request.jwt.claim.sub',f.owner_id::text,true);
      PERFORM pg_temp.check_rules((SELECT setup_preview AND NOT is_current FROM league_seasons WHERE id=f.season)
        AND (SELECT to_jsonb(m)=to_jsonb(game)||'{"is_voided":true}'::jsonb FROM matchups m WHERE id=game.id)
        AND (SELECT public.view_league_history(f.league,id)->'seasons'='[]'::jsonb FROM league_members
          WHERE league_id=f.league AND user_id=f.owner_id), 'only the certified empty final is retired without losing its original result');
      d:=public.start_auction_draft_atomic(f.league);
      PERFORM pg_temp.check_rules(d.status='in_progress' AND d.league_season_id<>f.season,
        'the commissioner can draft after a legacy empty final');
      CONTINUE;
    END IF;
    PERFORM pg_temp.reject_rules(format('SELECT public.start_auction_draft_atomic(%L)',f.league),
      '%season has ended%',fixture||': a scored playoff cannot be rolled by the auction');
    PERFORM pg_temp.setup_manager();
    PERFORM pg_temp.reject_rules(format('SELECT public.join_league_by_invite_code(%L,%L)',f.invite,'Late'),
      '%schedule is locked%',fixture||': a scored playoff cannot be rolled by an invite');
    PERFORM pg_temp.check_rules((SELECT is_current AND NOT setup_preview FROM league_seasons WHERE id=f.season)
      AND game.home_points IS NOT NULL AND game.is_finalized=(fixture<>'live')
      AND (SELECT m IS NOT DISTINCT FROM game FROM matchups m WHERE id=game.id)
      AND NOT EXISTS (SELECT FROM drafts WHERE league_id=f.league),fixture||': sweep and failed actions leave scores intact');
  END LOOP;
END $$;

CREATE FUNCTION pg_temp.check_legacy_setup(fixture text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  f record; old public.league_seasons; games jsonb; records jsonb; picks jsonb; d public.drafts;
  player uuid; game uuid; played_on date; y int:=public.current_season_year_et();
BEGIN
  PERFORM pg_temp.setup_calendar(-9);
  SELECT * INTO f FROM pg_temp.setup_league();
  PERFORM pg_temp.setup_calendar(-190);
  -- The last pre-certificate finalizer wrote explicit zeros, read and final
  -- times and cumulative ties even with no draft, roster or lineup.
  UPDATE league_seasons SET matchup_order_version=0 WHERE id=f.season AND fixture<>'modern';
  UPDATE matchups SET is_finalized=true,finalized_at=now(),score_read_started_at=now(),
    home_points=0,away_points=0,home_max_possible_points=0,away_max_possible_points=0
    WHERE league_season_id=f.season AND week_number=1;
  INSERT INTO standings(league_id,league_season_id,member_id,week_number,ties,waiver_priority)
    SELECT f.league,f.season,member_id,1,1,priority FROM waiver_priorities WHERE league_season_id=f.season;

  IF fixture='played' THEN
    SELECT week_start INTO STRICT played_on FROM season_weeks WHERE season_year=y AND week_number=1;
    INSERT INTO players(first_name,last_name,nba_team,position) VALUES('Zero','Starter','XIA','PG') RETURNING id INTO player;
    INSERT INTO nba_games(nba_game_id,season_year,week_number,game_date,home_team,away_team,status,game_time)
      VALUES('002-setup-'||player,y,1,played_on,'XIA','XIB','Final',played_on) RETURNING id INTO game;
    INSERT INTO player_game_stats(player_id,game_id,season_year,week_number,minutes_played,points,did_not_play)
      VALUES(player,game,y,1,12,0,false);
    INSERT INTO weekly_lineups(league_id,league_season_id,member_id,player_id,game_date,week_number,slot_type)
      SELECT f.league,f.season,id,player,played_on,1,'PG' FROM league_members WHERE league_id=f.league AND user_id=f.owner_id;
  ELSIF fixture='used pick' THEN
    UPDATE draft_picks SET is_used=true,used_at=now() WHERE id=(SELECT id FROM draft_picks WHERE league_id=f.league LIMIT 1);
  ELSIF fixture='retired' THEN
    INSERT INTO private.retired_score_inputs(league_season_id) VALUES(f.season);
  ELSIF fixture='extra tie' THEN
    UPDATE standings SET ties=2 WHERE league_season_id=f.season;
  ELSIF fixture='partial' THEN
    UPDATE matchups SET home_max_possible_points=NULL WHERE league_season_id=f.season AND week_number=1;
  ELSIF fixture='winner' THEN
    UPDATE matchups SET winner_member_id=home_member_id WHERE league_season_id=f.season AND week_number=1;
  END IF;
  -- Only remove the synthetic revisions today's insert triggers produced for
  -- this fixture. Migration 20261011000029 did not backfill these keys.
  IF fixture<>'tracked' THEN
    DELETE FROM private.score_input_revisions WHERE scope='season:'||f.season
      OR scope LIKE 'result:'||f.season||':%' OR scope LIKE 'lineup:'||f.season||':%';
  END IF;
  IF fixture='captured' THEN
    PERFORM public.capture_score_inputs(f.season,1);
  ELSIF fixture='revised' THEN
    UPDATE matchups SET home_points=10 WHERE league_season_id=f.season AND week_number=1;
    UPDATE matchups SET home_points=0 WHERE league_season_id=f.season AND week_number=1;
  END IF;
  SELECT * INTO STRICT old FROM league_seasons WHERE id=f.season;
  SELECT jsonb_agg(m ORDER BY id) INTO games FROM matchups m WHERE league_season_id=f.season;
  SELECT jsonb_agg(s ORDER BY id) INTO records FROM standings s WHERE league_season_id=f.season;
  SELECT jsonb_agg(p ORDER BY id) INTO picks FROM draft_picks p WHERE league_id=f.league;
  PERFORM pg_temp.check_rules(NOT EXISTS(SELECT FROM private.score_week_certificates WHERE league_season_id=f.season)
    AND (SELECT count(*)=2 FROM matchups WHERE league_season_id=f.season AND is_finalized AND home_points=0 AND away_points=0),
    fixture||': both regular games are final 0-0 without a certificate');

  IF fixture<>'auction' THEN
    PERFORM private.roll_setup_league_seasons();
    PERFORM private.roll_setup_league_seasons();
  END IF;
  IF fixture IN ('auction','sweep') THEN
    IF fixture='sweep' THEN
      PERFORM pg_temp.check_rules((SELECT season_year=y+1 AND id<>f.season FROM league_seasons WHERE league_id=f.league AND is_current),
        'legacy empty ties roll by the sweep before the auction');
    END IF;
    SET LOCAL ROLE service_role;
    d:=public.start_auction_draft_atomic(f.league);
    RESET ROLE;
    PERFORM pg_temp.check_rules(d.status='in_progress' AND NOT d.is_mock
      AND (SELECT count(*)=4 AND bool_and(remaining=250) FROM draft_budgets WHERE draft_id=d.id)
      AND (SELECT is_current AND season_year=y+1 AND skipped_weeks=old.skipped_weeks AND NOT setup_preview
        FROM league_seasons WHERE id=d.league_season_id)
      AND (SELECT trade_deadline=make_date(y+1,2,11) AND auction_budget=250 FROM leagues WHERE id=f.league)
      AND (SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('season_year',season_year-1) ORDER BY id)=picks
        FROM draft_picks p WHERE league_id=f.league)
      AND NOT EXISTS(SELECT FROM matchups WHERE league_season_id=d.league_season_id)
      AND NOT EXISTS(SELECT FROM standings WHERE league_season_id=d.league_season_id),
      fixture||': a clean next-year auction keeps the commissioner settings');
    old.is_current:=false;
    old.setup_preview:=true;
  ELSE
    PERFORM pg_temp.reject_rules(format('SELECT public.start_auction_draft_atomic(%L)',f.league),
      '%season has ended%',fixture||': no auction for a played or ambiguous uncertified tie');
    PERFORM pg_temp.check_rules(NOT EXISTS(SELECT FROM drafts WHERE league_id=f.league)
      AND (SELECT jsonb_agg(p ORDER BY id)=picks FROM draft_picks p WHERE league_id=f.league),
      fixture||': rejected rollover leaves the draft and assets alone');
    IF fixture='played' THEN
      PERFORM pg_temp.check_rules(EXISTS(SELECT FROM weekly_lineups w JOIN player_game_stats g USING(player_id,game_date)
        WHERE w.league_season_id=f.season AND w.week_number=1 AND w.slot_type='PG' AND NOT g.did_not_play
          AND g.minutes_played=12 AND g.points=0), 'the zero-point starter and recorded minutes stay attached');
    END IF;
  END IF;
  PERFORM pg_temp.check_rules((SELECT s IS NOT DISTINCT FROM old FROM league_seasons s WHERE id=f.season)
    AND (SELECT jsonb_agg(m ORDER BY id)=games FROM matchups m WHERE league_season_id=f.season)
    AND (SELECT jsonb_agg(s ORDER BY id)=records FROM standings s WHERE league_season_id=f.season)
    AND NOT EXISTS(SELECT FROM private.score_week_certificates WHERE league_season_id=f.season),
    fixture||': original season, games and tie records survive without a fabricated certificate');
END $$;

SELECT pg_temp.check_legacy_setup(fixture) FROM unnest(ARRAY[
  'played','used pick','retired','extra tie','partial','winner','modern','tracked','captured','revised']) fixture;
SELECT pg_temp.check_legacy_setup('sweep');
SELECT pg_temp.check_legacy_setup('auction');

SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
