-- Run from the repository root. Replay the migration bodies in this rollback-only
-- transaction, including both sides of the commissioner save guard.
\set ON_ERROR_STOP on
BEGIN;
\ir rules-support.sql
\set prior `sed '/^BEGIN;$/d; /^COMMIT;$/d' supabase/rollbacks/20270115100700_playoff_skipped_weeks.sql`
\set guard `sed '/^BEGIN;$/d; /^COMMIT;$/d' supabase/migrations/20270115100700_playoff_skipped_weeks.sql`
\set repair `sed '/^BEGIN;$/d; /^COMMIT;$/d' supabase/migrations/20270115100800_repair_locked_playoff_starts.sql`
SELECT :'prior' \gexec

CREATE FUNCTION pg_temp.save_plan(l uuid, commissioner uuid, patch jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', commissioner::text, true);
  PERFORM set_config('request.headers', jsonb_build_object('x-request-id', gen_random_uuid())::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.update_league_configuration_atomic(l, patch);
  RESET ROLE;
  PERFORM set_config('request.headers', '{}', true);
END $$;

CREATE FUNCTION pg_temp.score(l uuid, s uuid, w int, blocked boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
DECLARE games jsonb; n int; token jsonb; changed int;
BEGIN
  token := capture_score_inputs(s,w);
  SELECT count(*), jsonb_agg(jsonb_build_object('id', id, 'winner_member_id', home_member_id,
      'home_points', 99, 'away_points', 82, 'home_max_possible_points', 102, 'away_max_possible_points', 90, 'input_token', token))
    INTO n, games FROM matchups WHERE league_season_id=s AND week_number=w AND NOT is_voided;
  changed := update_score_points_atomic(l,s,w,games);
  token := capture_score_inputs(s,w);
  SELECT jsonb_agg(value || jsonb_build_object('input_token',token)) INTO games FROM jsonb_array_elements(games);
  PERFORM finalize_score_week_atomic(l,s,w,games,'[]');
  PERFORM pg_temp.check_rules(n > 0 AND changed = CASE WHEN blocked THEN 0 ELSE n END
    AND (SELECT bool_and(CASE WHEN blocked THEN NOT is_finalized AND home_points IS NULL AND winner_member_id IS NULL
      ELSE is_finalized AND winner_member_id=home_member_id AND home_points=99 AND away_points=82 END)
      FROM matchups WHERE league_season_id=s AND week_number=w)
    AND (SELECT count(*)=CASE WHEN blocked THEN 0 ELSE 1 END AND COALESCE(bool_and(input_token=private.score_input_token(s,w)),true)
      FROM private.score_week_certificates WHERE league_season_id=s AND week_number=w), s||' provisional, result and certificate '||w);
END $$;

CREATE FUNCTION pg_temp.advance(l uuid, s uuid, action text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w int; games jsonb; result jsonb; token jsonb;
BEGIN
  -- Bracket writes stale regular certificates. Replay unchanged inputs, never issue certificates by hand.
  FOR w IN SELECT week_number FROM get_stale_score_weeks(s,24) ORDER BY 1 LOOP
    token := capture_score_inputs(s,w);
    SELECT jsonb_agg(to_jsonb(m)||jsonb_build_object('input_token',token)) INTO games FROM matchups m
      WHERE league_season_id=s AND week_number=w AND matchup_type='regular_season' AND is_finalized;
    PERFORM finalize_score_week_atomic(l,s,w,games,'[]');
  END LOOP;
  IF EXISTS (SELECT FROM get_stale_score_weeks(s,24)) THEN RAISE EXCEPTION 'Stale inputs before %',action; END IF;
  result := apply_season_boundary_after_grace(l,s,action,now()+interval '1 year');
  IF (result->>'applied')::boolean IS NOT TRUE THEN RAISE EXCEPTION '% failed for %: %',action,s,result; END IF;
END $$;

CREATE TEMP TABLE plans(y int PRIMARY KEY, l uuid, s uuid, commissioner uuid, starts int[], lengths int[], generated int);
CREATE FUNCTION pg_temp.plan(y int, teams int, first_week int, durations int[], breaks int[], existing int,
    expected int[], legacy boolean DEFAULT false, elapsed_days int DEFAULT 108) RETURNS void LANGUAGE plpgsql AS $$
DECLARE f record; l uuid; s uuid; u uuid; w int; draft drafts; final matchups;
  opening date := (now() AT TIME ZONE 'America/New_York')::date - elapsed_days;
BEGIN
  SELECT * INTO f FROM pg_temp.rules_fixture(teams,y,'setup');
  l:=f.league_id; s:=f.season_id; u:=f.user_ids[1];
  INSERT INTO season_weeks(season_year,week_number,week_start,week_end)
    SELECT y,i,opening+7*(i-1),opening+7*i-1 FROM generate_series(1,24) i;
  PERFORM pg_temp.save_plan(l,u,jsonb_build_object('skipped_weeks',breaks));
  PERFORM pg_temp.save_plan(l,u,jsonb_build_object('playoff_start_week',first_week) || CASE WHEN legacy THEN
    jsonb_build_object('playoff_total_weeks',(SELECT sum(d) FROM unnest(durations) d),'playoff_round_weeks',durations)
    ELSE jsonb_build_object('playoff_entrants',teams,'playoff_round_lengths',durations) END);
  PERFORM replace_regular_season_matchups_atomic(l,s);
  draft:=start_auction_draft_atomic(l);
  UPDATE drafts SET status='completed',completed_at=now() WHERE id=draft.id;
  UPDATE leagues SET status='active' WHERE id=l;
  INSERT INTO plans VALUES(y,l,s,u,expected,durations,existing);
  IF existing<0 THEN RETURN; END IF;
  PERFORM pg_temp.reject_rules(format('SELECT pg_temp.save_plan(%L,%L,%L)',l,u,'{"playoff_start_week":19}'),
    '%schedule has started%',y||' real schedule locked before scoring');
  IF existing=0 THEN RETURN; END IF;
  FOR w IN 1..first_week-1 LOOP
    IF NOT w=ANY(breaks) THEN PERFORM pg_temp.score(l,s,w); END IF;
  END LOOP;
  PERFORM pg_temp.advance(l,s,'generate');
  IF existing=2 THEN
    PERFORM pg_temp.score(l,s,first_week);
    PERFORM pg_temp.advance(l,s,'advance');
  END IF;
  SELECT * INTO final FROM matchups WHERE league_season_id=s AND matchup_type='playoff_final';
  IF final.week_number=ANY(breaks) THEN
    PERFORM pg_temp.score(l,s,final.week_number,true);
    PERFORM pg_temp.reject_rules(format('SELECT advance_season_atomic(%L)',l),'%championship needs a winner%',y||' manual refusal');
    PERFORM pg_temp.check_rules(NOT (apply_season_boundary_after_grace(l,s,'rollover',now()+interval '1 year')->>'applied')::boolean
      AND view_league_history(l,f.member_ids[1])->'seasons'='[]', y||' blocked championship cannot roll over');
  END IF;
END $$;

SELECT pg_temp.plan(9760,4,15,'{1,1}','{16}',2,'{15,17}');
SELECT pg_temp.plan(9762,2,16,'{1}','{16}',1,'{17}');
SELECT pg_temp.plan(9764,4,16,'{2,1}','{16,18}',0,'{19,21}');
SELECT pg_temp.plan(9766,4,15,'{1,2}','{16}',1,'{15,17}',true);
SELECT pg_temp.plan(9768,4,16,'{1,1}','{16}',0,'{17,18}',true);
SELECT pg_temp.plan(9770,4,15,'{1,1}','{19}',2,NULL);
SELECT pg_temp.plan(9772,2,15,'{2}','{16}',1,NULL);
SELECT pg_temp.plan(9774,4,15,'{1,1}','{14}',2,NULL);
SELECT pg_temp.plan(9776,4,15,'{1,1}','{16}',-1,NULL,elapsed_days => -14);
SELECT pg_temp.plan(9778,4,16,'{1,1}','{16}',1,'{18,19}',elapsed_days => 115);
SELECT pg_temp.plan(9780,10,15,'{1,1,1}','{16}',1,'{15,17,18}',true);
-- A stored, already-corrected game takes priority over the original plan.
SELECT pg_temp.plan(9782,4,15,'{1,1}','{16}',2,NULL,true);
UPDATE matchups SET week_number=18,end_week_number=18
  WHERE league_season_id=(SELECT s FROM plans WHERE y=9782) AND matchup_type='playoff_final';
SELECT :'guard' \gexec

CREATE TEMP TABLE old_games AS SELECT m.* FROM matchups m JOIN plans p ON p.s=m.league_season_id;
CREATE FUNCTION pg_temp.frozen(s uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(to_jsonb(ls),to_jsonb(g),
    (SELECT jsonb_agg(c ORDER BY week_number) FROM private.score_week_certificates c WHERE league_season_id=s),
    (SELECT jsonb_agg(b ORDER BY id) FROM standings b WHERE league_season_id=s),
    (SELECT jsonb_agg(w ORDER BY week_number) FROM season_weeks w WHERE season_year=ls.season_year))
  FROM league_seasons ls JOIN leagues g ON g.id=ls.league_id WHERE ls.id=s;
$$;
CREATE TEMP TABLE frozen AS SELECT y,pg_temp.frozen(s) AS snapshot FROM plans;

SAVEPOINT safe;
DELETE FROM season_weeks WHERE season_year=9762 AND week_number>16;
SELECT pg_temp.reject_rules(:'repair','No eligible future playoff window%','exhaustion needs a decision');
ROLLBACK TO safe;
UPDATE matchups SET home_points=0 WHERE league_season_id=(SELECT s FROM plans WHERE y=9762) AND week_number=16;
SELECT pg_temp.reject_rules(:'repair','Unsafe playoff repair%','even a provisional zero prevents a move');
ROLLBACK TO safe;
UPDATE matchups SET end_week_number=17 WHERE league_season_id=(SELECT s FROM plans WHERE y=9762) AND week_number=16;
SELECT pg_temp.reject_rules(:'repair','Unsafe playoff repair%','mismatched durations require a separate decision');
ROLLBACK TO safe;
UPDATE season_weeks SET week_start=week_start-1 WHERE season_year=9760 AND week_number=17;
SELECT pg_temp.reject_rules(:'repair','Unsafe playoff calendar%','overlapping dates need a decision');
ROLLBACK TO safe;
SELECT :'repair' \gexec

DO $$
DECLARE p plans; r int; w int; m matchups; schedule jsonb; history jsonb; member uuid;
BEGIN
  PERFORM pg_temp.check_rules((SELECT week_number=17 FROM matchups JOIN plans ON league_season_id=s
    WHERE y=9760 AND matchup_type='playoff_final'), 'the same championship can play after the break');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM plans JOIN frozen USING(y) WHERE pg_temp.frozen(s) IS DISTINCT FROM snapshot)
    AND NOT EXISTS (SELECT FROM old_games o JOIN plans f ON f.s=o.league_season_id LEFT JOIN matchups g ON g.id=o.id
      WHERE g.id IS NULL OR to_jsonb(o) IS DISTINCT FROM to_jsonb(g) AND NOT (f.starts IS NOT NULL AND NOT o.is_finalized
        AND o.matchup_type<>'regular_season' AND o.week_number=16 AND g.week_number=f.starts[f.generated]
        AND to_jsonb(o)-'{week_number,end_week_number}'::text[] = to_jsonb(g)-'{week_number,end_week_number}'::text[])),
    'only untouched conflict dates move; seeds, results, standings, cutoffs, breaks and certificates survive');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM private.playoff_round_moves x JOIN plans f ON f.s=x.league_season_id
    WHERE f.starts IS NULL), 'trailing, interior, legal and editable plans are untouched');
  SELECT * INTO p FROM plans WHERE y=9782;
  SELECT lm.id INTO member FROM league_members lm JOIN matchups g ON g.league_id=lm.league_id
    WHERE g.league_season_id=p.s AND g.matchup_type='playoff_final' AND lm.id NOT IN (g.home_member_id,g.away_member_id) LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',(SELECT user_id::text FROM league_members WHERE id=member),true);
  schedule:=view_league_schedule(p.l,member)->'schedule';
  PERFORM pg_temp.check_rules(jsonb_array_length(schedule)=18 AND schedule->17->>'status'='playoffs'
    AND schedule->17->>'matchupId' IS NULL AND schedule->17->>'opponentTeamName' IS NULL,
    'an eliminated team sees the actual final week but not another team’s matchup');
  SELECT * INTO p FROM plans WHERE y=9776;
  PERFORM pg_temp.save_plan(p.l,p.commissioner,'{"playoff_start_week":17}');
  PERFORM pg_temp.check_rules((SELECT count(*)=30 AND max(week_number)=15 FROM matchups WHERE league_season_id=p.s),
    'a legal explicit replacement still rebuilds the editable schedule');
  FOR p IN SELECT * FROM plans WHERE starts IS NOT NULL ORDER BY y LOOP
    PERFORM pg_temp.reject_rules(format('SELECT pg_temp.save_plan(%L,%L,%L)',p.l,p.commissioner,'{"playoff_start_week":19}'),
      '%schedule has started%',p.y||' settings stay locked');
    PERFORM pg_temp.reject_rules(format('SELECT pg_temp.save_plan(%L,%L,%L)',p.l,p.commissioner,'{"skipped_weeks":[]}'),
      '%cannot be restored%',p.y||' break stays locked');
    PERFORM pg_temp.reject_rules(format('SELECT replace_regular_season_matchups_atomic(%L,%L,true)',p.l,p.s),
      '%season has started%',p.y||' rebuild stays locked');
    PERFORM set_config('request.jwt.claim.sub',p.commissioner::text,true);
    SELECT id INTO member FROM league_members WHERE league_id=p.l AND user_id=p.commissioner;
    schedule:=view_league_schedule(p.l,member)->'schedule';
    PERFORM pg_temp.check_rules(jsonb_array_length(schedule)=p.starts[cardinality(p.starts)]+p.lengths[cardinality(p.lengths)]-1
      AND schedule->15->>'status'='skipped' AND schedule->15->>'matchupId' IS NULL, p.y||' full horizon even before generation');
    IF p.generated=0 THEN
      FOR w IN SELECT DISTINCT week_number FROM matchups WHERE league_season_id=p.s ORDER BY 1 LOOP
        PERFORM pg_temp.score(p.l,p.s,w);
      END LOOP;
    END IF;
    FOR r IN greatest(p.generated,1)..cardinality(p.starts) LOOP
      IF r>p.generated THEN PERFORM pg_temp.advance(p.l,p.s,CASE WHEN r=1 THEN 'generate' ELSE 'advance' END); END IF;
      w:=p.starts[r];
      PERFORM pg_temp.check_rules((SELECT bool_and(end_week_number=w+p.lengths[r]-1 AND NOT is_voided)
        FROM matchups WHERE league_season_id=p.s AND week_number=w),p.y||' calendar for round '||r);
      IF r=cardinality(p.starts) THEN
        SELECT * INTO STRICT m FROM matchups WHERE league_season_id=p.s AND matchup_type='playoff_final';
        PERFORM set_config('request.jwt.claim.sub',(SELECT user_id::text FROM league_members WHERE id=m.home_member_id),true);
        schedule:=view_league_schedule(p.l,m.home_member_id)->'schedule';
        PERFORM pg_temp.check_rules(schedule->(w-1)->>'matchupId'=m.id::text AND schedule->(m.end_week_number-1)->>'matchupId'=m.id::text
          AND view_home(p.l,m.home_member_id,jsonb_build_object('weekNumber',w,'section','forecast'))#>>'{matchup,id}'=m.id::text,
          p.y||' participant Schedule and Home reach the same final');
        PERFORM pg_temp.reject_rules(format('SELECT advance_season_atomic(%L)',p.l),'%championship needs a winner%',p.y||' no winner shortcut');
      END IF;
      PERFORM pg_temp.score(p.l,p.s,w);
    END LOOP;
    history:=view_league_history(p.l,m.home_member_id)->'seasons';
    PERFORM pg_temp.check_rules(history#>>'{0,champion,memberId}'=m.home_member_id::text
      AND (apply_season_boundary_after_grace(p.l,p.s,'rollover',now()+interval '1 year')->>'reason')='stale_score_inputs',
      p.y||' a real winner does not bypass stale certificates');
    PERFORM pg_temp.advance(p.l,p.s,'rollover');
    PERFORM pg_temp.check_rules(view_league_history(p.l,m.home_member_id)->'seasons'=history
      AND (SELECT NOT is_current FROM league_seasons WHERE id=p.s)
      AND NOT EXISTS (SELECT FROM old_games o LEFT JOIN matchups g ON g.id=o.id WHERE o.league_season_id=p.s
        AND o.is_finalized AND to_jsonb(o) IS DISTINCT FROM to_jsonb(g)),p.y||' same History and prior scores after automatic advance');
  END LOOP;
END $$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
