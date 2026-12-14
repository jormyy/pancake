\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql

-- Waivers Draft Age: the cutoff is the birthday itself, not a rounded age or a draft year.
DO $$
DECLARE
  f record; ids uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 10));
  params jsonb; payload jsonb; page jsonb; ordered uuid[]; season integer := public.current_season_year_et();
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(2, season);
  INSERT INTO public.players(id,first_name,last_name,position,eligible_positions,birthdate,draft_status,draft_year,draft_round,draft_overall_pick)
  VALUES
    (ids[1], 'Bradley','Beal','SG',ARRAY['SG'],'1993-06-28','drafted',2012,1,3),
    (ids[2], 'Devin','Booker','SG',ARRAY['SG'],'1996-10-30','drafted',2015,1,13),
    (ids[3], 'Cooper','Flagg','PF',ARRAY['PF'],'2006-12-21','drafted',2025,1,1),
    (ids[4], 'LeBron','James','SF',ARRAY['SF'],'1984-12-30','drafted',2003,1,1),
    (ids[5], 'Bronny','James','PG',ARRAY['PG'],'2004-10-06','drafted',2024,2,55),
    (ids[6], 'Anthony','Edwards','SG',ARRAY['SG'],'2001-08-05','drafted',2020,1,1),
    (ids[7], 'Naz','Reid','C',ARRAY['C'],'1999-08-26','undrafted',NULL,NULL,NULL),
    (ids[8], 'Devin','Carter','PG',ARRAY['PG'],NULL,'drafted',2024,1,13),
    (ids[9], 'T.J.','McConnell','PG',ARRAY['PG'],'1992-03-25',NULL,NULL,NULL,NULL),
    (ids[10], 'Zion','Williamson','PF',ARRAY['PF'],'2000-07-06','drafted',2019,1,1);
  INSERT INTO public.waiver_wire_log(league_id,league_season_id,player_id,clears_at)
    SELECT f.league_id, f.season_id, id, now() + interval '1 day' FROM unnest(ids[1:9]) id;
  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);
  params := jsonb_build_object('availability','waivers','draftAgeBefore',19,'seasonYear',season,'limit',2);
  payload := public.view_players(f.league_id, f.member_ids[1], params);
  page := public.view_players(f.league_id, f.member_ids[1], params || '{"offset":2}');
  SELECT array_agg((value->>'id')::uuid ORDER BY ord) INTO ordered
    FROM jsonb_array_elements((payload->'players') || (page->'players')) WITH ORDINALITY AS entries(value,ord);
  PERFORM pg_temp.check_rules(ordered = ARRAY[ids[4],ids[3],ids[2]] AND (payload->>'hasMore')::boolean AND NOT (page->>'hasMore')::boolean,
    'before 19 across pages: youngest first by day, excluding Beal on his birthday, missing dates, undrafted and non-waiver players');
  PERFORM pg_temp.check_rules(payload->'players'->0->'draft_age' = '{"years":18,"days":178}'::jsonb,
    'draft age is distinct from current age');

  params := params || '{"draftAgeBefore":20,"position":"G","statsDays":7,"limit":20}';
  payload := public.view_players(f.league_id, f.member_ids[1], params);
  SELECT array_agg((value->>'id')::uuid ORDER BY ord) INTO ordered
    FROM jsonb_array_elements(payload->'players') WITH ORDINALITY AS entries(value,ord);
  PERFORM pg_temp.check_rules(ordered = ARRAY[ids[2],ids[1],ids[6],ids[5]], 'guards before 20 stay in draft order with a stats window');
  PERFORM pg_temp.check_rules(payload->'players'->1->'draft_age' = '{"years":19,"days":0}'::jsonb
    AND payload->'players'->2->'draft_age' = '{"years":19,"days":105}'::jsonb
    AND payload->'players'->3->'draft_age' = '{"years":19,"days":265}'::jsonb,
    'birthday, November 2020 and second night in 2024 use the actual pick dates');
  payload := public.view_players(f.league_id, f.member_ids[1], params || '{"draftAgeBefore":18}');
  PERFORM pg_temp.check_rules(payload->'players' = '[]'::jsonb, 'an empty draft-age scope never widens to the entire player pool');
  payload := public.view_players(f.league_id, f.member_ids[1], '{"availability":"waivers"}');
  PERFORM pg_temp.check_rules(jsonb_array_length(payload->'players') = 9 AND NOT (payload->'players'->0 ? 'draft_age'),
    'clearing Draft Age restores all waiver players and ordinary row data');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
