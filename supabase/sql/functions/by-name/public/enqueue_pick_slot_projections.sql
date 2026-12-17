-- Canonical SQL source for public.enqueue_pick_slot_projections.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date := (now() AT TIME ZONE 'America/New_York')::date; target uuid; queued integer := 0;
BEGIN
  FOR target IN SELECT league.id FROM public.leagues league WHERE league.deleted_at IS NULL
    AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
    AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
    ORDER BY league.id LOOP
    IF private.work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
      jsonb_build_object('leagueId',target,'day',run_day),target) IS NOT NULL THEN
      queued := queued+1;
    END IF;
  END LOOP;
  RETURN queued;
END;
$$;
