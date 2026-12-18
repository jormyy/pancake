BEGIN;
DO $$
DECLARE league uuid; pick uuid; member_user uuid; target_year integer; team_count integer;
  source text; payload jsonb; changed integer; bounds jsonb; value numeric; slot integer; read_at timestamptz; simulated_odds real[];
BEGIN
  -- A current-season first-round mid slot cannot hit the third-round floor or fall outside the configured band window.
  SELECT member.league_id,p.id,member.user_id,season.season_year INTO league,pick,member_user,target_year
    FROM public.draft_picks p
    JOIN public.league_members member ON member.id=p.original_owner_id
    JOIN public.league_seasons season ON season.league_id=p.league_id AND season.is_current AND season.season_year=p.season_year
    WHERE p.round IN (1,2) AND NOT p.is_used AND NOT EXISTS(
      SELECT 1 FROM public.snake_draft_picks drafted JOIN public.drafts room ON room.id=drafted.draft_id
      WHERE drafted.draft_pick_id=p.id AND NOT room.is_mock)
    ORDER BY p.round,p.id LIMIT 1;
  IF pick IS NULL THEN RAISE EXCEPTION 'A current-season early-round unused pick is required'; END IF;
  SELECT count(*) INTO team_count FROM public.league_members WHERE league_id=league;
  simulated_odds:=array_fill(0::real,ARRAY[team_count]);
  simulated_odds[GREATEST(1,ceil(team_count/2.0)::integer)]:=1;
  UPDATE public.draft_picks SET projected_slot=GREATEST(1,ceil(team_count/2.0)::integer),
    projected_slot_odds=simulated_odds,slot_projection_version='slot-sim-v1',slot_projected_at=now() WHERE id=pick;
  SELECT p.slot_projected_at,drafted.pick_in_round INTO read_at,slot FROM public.draft_picks p
    LEFT JOIN LATERAL (
      SELECT real_slot.pick_in_round FROM public.snake_draft_picks real_slot WHERE real_slot.draft_pick_id=p.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=real_slot.draft_id AND room.is_mock)
      ORDER BY real_slot.picked_at DESC NULLS LAST,real_slot.id LIMIT 1
    ) drafted ON true WHERE p.id=pick;
  SELECT content_sha256 INTO source FROM private.trade_value_sync_state WHERE id;
  IF source IS NULL THEN RAISE EXCEPTION 'A retained source is required'; END IF;
  PERFORM set_config('request.jwt.claim.sub',member_user::text,true);
  FOR bounds IN SELECT jsonb_array_elements('[{"early":465.55,"mid":320.35,"late":323.72},{"early":700,"mid":900,"late":300}]') LOOP
    INSERT INTO public.dynasty_pick_values(draft_year,round,tier,trade_value,derived,fetched_at)
      SELECT p.season_year,p.round,tier,(bounds->>tier)::numeric,false,now()
        FROM public.draft_picks p CROSS JOIN unnest(ARRAY['early','mid','late']) tier WHERE p.id=pick
      ON CONFLICT(draft_year,round,tier) DO UPDATE SET trade_value=EXCLUDED.trade_value;
    payload:=jsonb_build_array(jsonb_build_object('id',pick,'odds',jsonb_build_object('early',0,'mid',1,'late',0),
      'bands',bounds,'value',bounds->'mid','slot',slot,'slotProjectedAt',read_at,'details',jsonb_build_object('model','slot-sim-v1')));
    changed:=public.save_pick_predictions(league,payload,source);
    IF changed<>1 OR NOT EXISTS(SELECT 1 FROM public.draft_picks WHERE id=pick
      AND predicted_trade_value=(bounds->>'mid')::numeric AND predicted_value_bands=bounds) THEN
      RAISE EXCEPTION 'A valid middle-tier blend was changed or rejected';
    END IF;
    FOR value IN SELECT unnest(ARRAY[least((bounds->>'early')::numeric,(bounds->>'mid')::numeric,(bounds->>'late')::numeric)-1,
      greatest((bounds->>'early')::numeric,(bounds->>'mid')::numeric,(bounds->>'late')::numeric)+1]) LOOP
      BEGIN
        PERFORM public.save_pick_predictions(league,jsonb_set(payload,'{0,value}',to_jsonb(value)),source);
        RAISE EXCEPTION 'An out-of-range prediction was accepted';
      EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
      END;
    END LOOP;
    BEGIN
      PERFORM public.save_pick_predictions(league,jsonb_set(payload,'{0,odds,mid}','0.9'),source);
      RAISE EXCEPTION 'Invalid odds were accepted';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    BEGIN
      PERFORM public.save_pick_predictions(league,jsonb_set(payload,'{0,value}','null'),source);
      RAISE EXCEPTION 'A nonnumeric prediction was accepted';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    IF public.save_pick_predictions(league,payload,source||'-stale')<>0 THEN RAISE EXCEPTION 'Stale source was accepted'; END IF;
  END LOOP;
END;
$$;
ROLLBACK;
