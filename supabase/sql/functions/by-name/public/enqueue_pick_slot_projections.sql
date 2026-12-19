-- Admit one stable indexed page of the day this scan started. A running coordinator resumes its queued day across
-- midnight rather than restarting the scan at today's date; a direct legacy call still uses today's Eastern date.
CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date; target uuid; new_units integer := 0;
  active integer; path_active integer; available integer; last_id uuid; scanned integer := 0; parent bigint; work bigint; has_more boolean;
BEGIN
  SELECT COALESCE(item.payload->>'day',CASE WHEN item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN item.key END)::date INTO run_day
    FROM private.work_items item
    WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL
      AND (item.payload->>'day' IS NOT NULL OR item.key~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      AND item.status='running' AND item.lease_until>clock_timestamp()
    ORDER BY item.id DESC LIMIT 1;
  run_day:=COALESCE(run_day,(now() AT TIME ZONE 'America/New_York')::date);
  PERFORM private.ensure_pick_refresh_run('daily',run_day::text);
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='daily' AND revision=run_day::text FOR UPDATE;
  IF EXISTS(SELECT 1 FROM private.pick_refresh_runs WHERE path='daily' AND revision=run_day::text AND scan_complete) THEN
    RETURN 0;
  END IF;
  SELECT count(*) INTO active FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.league_id IS NOT NULL
      AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO path_active FROM private.work_items item
    WHERE item.kind='pick-slot-projections' AND item.league_id IS NOT NULL AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32,64-active,32-path_active));
  IF available>0 THEN
    FOR target IN
      WITH page AS (
        SELECT league.id AS id,1 AS depth FROM public.leagues league
        JOIN private.pick_refresh_runs run ON run.path='daily' AND run.revision=run_day::text
        WHERE league.deleted_at IS NULL AND (run.cursor IS NULL OR league.id>run.cursor)
          AND EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=league.id AND NOT pick.is_used)
        ORDER BY league.id LIMIT available+1
      ) SELECT id FROM page
    LOOP
      scanned:=scanned+1;
      EXIT WHEN scanned>available;
      last_id:=target;
      work:=private.work_enqueue('pick-slot-projections',target::text||':'||run_day::text,now(),
        jsonb_build_object('leagueId',target,'day',run_day),target);
      IF work IS NOT NULL THEN
        new_units:=new_units+1;
        UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
          WHERE path='daily' AND revision=run_day::text;
      END IF;
    END LOOP;
    has_more:=scanned>available;
  ELSE
    has_more:=true;
  END IF;
  UPDATE private.pick_refresh_runs SET cursor=COALESCE(last_id,cursor),scan_complete=NOT has_more,
    continuation_seq=continuation_seq+1,updated_at=now(),last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END,
    completed_at=CASE WHEN completed_at IS NULL AND NOT has_more AND NOT EXISTS(SELECT 1 FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.league_id IS NOT NULL AND item.status<>'succeeded'
        AND item.payload->>'day'=run_day::text) THEN now() ELSE completed_at END
    WHERE path='daily' AND revision=run_day::text;
  IF has_more THEN
    SELECT id INTO parent FROM private.work_items item
      WHERE item.kind='pick-slot-projections' AND item.league_id IS NULL AND item.status='running'
      ORDER BY item.id DESC LIMIT 1;
    PERFORM private.work_enqueue('pick-slot-projections',
      run_day::text||':coordinator:'||COALESCE(parent,0)::text||':'||COALESCE(last_id,'00000000-0000-0000-0000-000000000000')::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('day',run_day,'coordinator',true,'fromWorkId',COALESCE(parent,0),'after',last_id));
  END IF;
  RETURN new_units;
END;
$$;
