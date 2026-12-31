BEGIN;
\ir rules-support.sql

DO $$
DECLARE
  f record;
  zone text;
  day date;
  player uuid;
  claim uuid;
  requested jsonb;
  prepared jsonb := '{}';
  eligible record;
  owner_priorities integer[];
  scheduled text := 'America/Los_Angeles';
  neighbor text := 'America/Tijuana';
  through_day date := (now() AT TIME ZONE 'UTC')::date + 1;
  targets uuid[] := '{}';
BEGIN
  FOREACH zone IN ARRAY ARRAY[scheduled, neighbor, 'Asia/Tokyo'] LOOP
    SELECT * INTO f FROM pg_temp.rules_fixture(2, 9541);
    day := (now() AT TIME ZONE zone)::date;
    UPDATE public.leagues SET timezone = zone, roster_size = 5, ir_slots = 1, waiver_mode = 'rolling'
      WHERE id = f.league_id;
    INSERT INTO public.lineup_optimizer_settings(league_id, league_season_id, member_id, enabled)
      VALUES (f.league_id, f.season_id, f.member_ids[1], true)
      ON CONFLICT ON CONSTRAINT lineup_optimizer_settings_pkey DO UPDATE SET enabled = true;
    FOR i IN 1..6 LOOP
      INSERT INTO public.players(first_name, last_name, position, eligible_positions, injury_status, injury_expected_return)
        VALUES ('Midnight', i::text, 'PG', ARRAY['PG'], CASE WHEN i=1 THEN 'Out' ELSE 'Healthy' END, (day+30)::text)
        RETURNING id INTO player;
      IF i <= 5 THEN
        INSERT INTO public.roster_players(league_id, league_season_id, member_id, player_id, acquired_via)
          VALUES (f.league_id, f.season_id, f.member_ids[1], player, 'draft');
      END IF;
    END LOOP;
    targets := array_append(targets, player);
    FOR i IN 1..2 LOOP
      claim := public.create_waiver_claim_atomic(f.league_id, f.member_ids[i], player, NULL, f.user_ids[i], 0);
      IF zone <> 'Asia/Tokyo' THEN
        UPDATE public.waiver_claims SET process_date = day, submitted_at = (day::timestamp AT TIME ZONE zone) - interval '1 hour'
          WHERE id = claim;
        prepared := prepared || jsonb_build_object(zone, day);
      END IF;
    END LOOP;
  END LOOP;

  SELECT jsonb_object_agg(prepare_timezone, prepare_day) FILTER (WHERE prepare_timezone IS NOT NULL) INTO requested
    FROM public.process_waiver_batch(through_day, 100, '{}');
  PERFORM pg_temp.check_rules(requested = prepared, 'unscoped drain asks only for the two due zones');
  FOREACH zone IN ARRAY ARRAY[scheduled, neighbor] LOOP
    SELECT jsonb_object_agg(prepare_timezone, prepare_day) FILTER (WHERE prepare_timezone IS NOT NULL) INTO requested
      FROM public.process_waiver_batch(through_day, 100, prepared - zone, scheduled);
    PERFORM pg_temp.check_rules(requested = jsonb_build_object(zone, prepared->zone), 'missing preparation blocks drain: ' || zone);
  END LOOP;
  PERFORM pg_temp.check_rules(public.count_due_waiver_claims(through_day) = 4, 'neither league awarded early');
  PERFORM pg_temp.check_rules(EXISTS (SELECT 1 FROM public.process_waiver_batch(through_day, 100,
    prepared || jsonb_build_object(neighbor, (now() AT TIME ZONE neighbor)::date - 1)) WHERE prepare_timezone = neighbor),
    'preparation from a previous local day is stale');

  FOR eligible IN SELECT m.* FROM jsonb_object_keys(prepared) z
    CROSS JOIN LATERAL public.get_nightly_auto_ir_members(z) m LOOP
    PERFORM public.auto_manage_ir_service(eligible.league_id, eligible.league_season_id, eligible.member_id);
  END LOOP;
  PERFORM pg_temp.check_rules((SELECT count(*) = 4 FROM public.process_waiver_batch(through_day, 100, prepared) WHERE processed),
    'both winners and both lower-priority claims settle');
  SELECT array_agg(c.priority_at_submission) INTO owner_priorities
    FROM public.waiver_claims c JOIN public.roster_players r
      ON r.league_id = c.league_id AND r.member_id = c.member_id AND r.player_id = c.player_id
    WHERE c.player_id = ANY(targets) AND c.status = 'succeeded';
  PERFORM pg_temp.check_rules(owner_priorities = ARRAY[1,1], 'both first priorities own their player');
  PERFORM pg_temp.check_rules(NOT EXISTS (SELECT FROM public.process_waiver_batch(through_day, 100, '{}')),
    'a repeated unscoped drain has no work');
  PERFORM pg_temp.check_rules((SELECT count(*) = 2 FROM public.waiver_claims WHERE player_id = targets[3] AND status = 'pending'),
    'UTC tomorrow does not release future local claims');
  PERFORM pg_temp.check_rules((SELECT prepare_timezone = scheduled FROM public.process_waiver_batch(through_day, 100, '{}', scheduled)),
    'scheduled nightly work still covers teams without claims');
END;
$$;
SELECT count(*) AS passed_checks FROM rules_checks;
ROLLBACK;
