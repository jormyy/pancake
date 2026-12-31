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
   WHERE season_year=public.current_season_year_et() AND week_number>24 AND p_offset < -168;
$$;

CREATE FUNCTION pg_temp.setup_manager() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE u uuid:=gen_random_uuid();
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(u,u||'@example.test','{}');
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  RETURN u;
END $$;

CREATE FUNCTION pg_temp.setup_league(OUT league uuid, OUT season uuid, OUT owner_id uuid, OUT invite text)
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
  FOR i IN 2..4 LOOP
    PERFORM pg_temp.setup_manager();
    SET LOCAL ROLE authenticated;
    PERFORM public.join_league_by_invite_code(invite,'Team '||i);
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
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

SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
