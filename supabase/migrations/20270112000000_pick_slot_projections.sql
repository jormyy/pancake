BEGIN;
SET LOCAL lock_timeout = '5s';

-- Projected draft slots: the daily pick-slot-projections work writes each unused pick's slot odds and its
-- projected slot, one team per slot within a draft year and round.
ALTER TABLE public.draft_picks
  ADD COLUMN projected_slot smallint,
  ADD COLUMN projected_slot_odds real[],
  ADD COLUMN slot_projection_version text,
  ADD COLUMN slot_projected_at timestamptz,
  ADD CONSTRAINT draft_picks_projected_slot_valid CHECK (
    (projected_slot IS NULL AND projected_slot_odds IS NULL AND slot_projection_version IS NULL AND slot_projected_at IS NULL)
    OR (projected_slot IS NOT NULL AND projected_slot_odds IS NOT NULL AND projected_slot >= 1 AND array_ndims(projected_slot_odds) = 1 AND projected_slot <= cardinality(projected_slot_odds)
      AND cardinality(projected_slot_odds) BETWEEN 2 AND 64 AND slot_projection_version IS NOT NULL AND slot_projected_at IS NOT NULL));

INSERT INTO private.work_kinds(kind,function_name,cadence,due_offset,cadence_zone)
VALUES('pick-slot-projections','api/picks/slot-projections-work',interval '1 day',interval '5 hours','America/New_York');

CREATE OR REPLACE FUNCTION public.get_pick_slot_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE; previous_id uuid; player_ids uuid[];
  free_agent_ids uuid[]; today date := (now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT * INTO league FROM public.leagues WHERE id=p_league_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO season FROM public.league_seasons WHERE league_id=p_league_id ORDER BY is_current DESC,season_year DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO previous_id FROM public.league_seasons
    WHERE league_id=p_league_id AND season_year<season.season_year ORDER BY season_year DESC LIMIT 1;
  SELECT COALESCE(array_agg(player_id),'{}') INTO player_ids FROM public.roster_players
    WHERE league_id=p_league_id AND league_season_id=season.id;
  -- Every healthy free agent with three games or more this season; the Edge job values them as it values rostered
  -- players, and the tenth best by that value sets the waiver floor.
  SELECT COALESCE(array_agg(candidate.player_id ORDER BY candidate.avg_fantasy_points DESC,candidate.player_id),'{}')
    INTO free_agent_ids
    FROM (SELECT average.player_id,average.avg_fantasy_points FROM public.player_season_averages average
        JOIN public.players player ON player.id=average.player_id
      WHERE average.league_id=p_league_id AND average.season_year=season.season_year
        AND average.avg_fantasy_points IS NOT NULL AND COALESCE((average.averages->>'games_played')::integer,0)>=3
        AND player.nba_team IS NOT NULL AND player.injury_status IS NULL AND NOT average.player_id=ANY(player_ids)) candidate;
  -- readAt orders projections: save_pick_slot_projections keeps one only while no projection read later is saved.
  RETURN jsonb_build_object('leagueId',p_league_id,'seasonYear',season.season_year,'today',today,'readAt',now(),
    'futurePickYears',league.future_pick_years,'snake',league.rookie_draft_order='snake',
    'rosterSize',league.roster_size,'taxiSlots',league.taxi_slots,'taxiMaxSeasons',league.taxi_max_seasons,
    'starters',COALESCE((SELECT sum(slot_count) FROM public.lineup_slot_templates
      WHERE league_id=p_league_id AND slot_type NOT IN ('BE','IR')),10),
    -- This season's records count finalized regular-season matchups, as the standings screen does, so they
    -- meet the unfinalized matchups below without a gap or an overlap.
    'teams',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',record.id,'wins',record.wins,'losses',record.losses,
      'ties',record.ties,'pointsFor',record.points_for) ORDER BY record.id),'[]'::jsonb)
      FROM (SELECT member.id,count(matchup.id) FILTER (WHERE matchup.winner_member_id=member.id) AS wins,
          count(matchup.id) FILTER (WHERE matchup.winner_member_id IS NOT NULL AND matchup.winner_member_id<>member.id) AS losses,
          count(matchup.id) FILTER (WHERE matchup.winner_member_id IS NULL) AS ties,
          COALESCE(sum(CASE WHEN matchup.home_member_id=member.id THEN matchup.home_points ELSE matchup.away_points END),0) AS points_for
        FROM public.league_members member LEFT JOIN public.matchups matchup ON matchup.league_season_id=season.id
          AND member.id IN (matchup.home_member_id,matchup.away_member_id) AND matchup.is_finalized AND NOT matchup.is_voided
          AND matchup.matchup_type='regular_season'
        WHERE member.league_id=p_league_id GROUP BY member.id) record),
    -- Last season's picks are drafted in the order public.generate_linear_draft_order builds from these rows,
    -- so they are left out when any team has none.
    'previousTeams',(SELECT CASE WHEN count(*)=count(record.member_id) THEN jsonb_agg(jsonb_build_object('id',member.id,
      'wins',record.wins,'losses',record.losses,'ties',record.ties,'pointsFor',record.points_for) ORDER BY member.id) END
      FROM public.league_members member LEFT JOIN LATERAL (SELECT standing.member_id,standing.wins,standing.losses,standing.ties,standing.points_for
        FROM public.standings standing WHERE previous_id IS NOT NULL AND standing.league_id=p_league_id
          AND standing.league_season_id=previous_id AND standing.member_id=member.id ORDER BY standing.week_number DESC LIMIT 1) record ON true
      WHERE member.league_id=p_league_id),
    'matchups',(SELECT COALESCE(jsonb_agg(jsonb_build_object('week',matchup.week_number,'weekStart',first_week.week_start,
      'weekEnd',last_week.week_end,'home',matchup.home_member_id,'away',matchup.away_member_id,
      'homePoints',COALESCE(matchup.home_points,0),'awayPoints',COALESCE(matchup.away_points,0),
      'homeFinal',(SELECT (team->>'projectedFinal')::numeric FROM jsonb_array_elements(forecast.forecast->'teams') team
        WHERE team->>'memberId'=matchup.home_member_id::text AND jsonb_typeof(team->'projectedFinal')='number' LIMIT 1),
      'awayFinal',(SELECT (team->>'projectedFinal')::numeric FROM jsonb_array_elements(forecast.forecast->'teams') team
        WHERE team->>'memberId'=matchup.away_member_id::text AND jsonb_typeof(team->'projectedFinal')='number' LIMIT 1))
      ORDER BY matchup.week_number,matchup.id),'[]'::jsonb)
      FROM public.matchups matchup
      JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=matchup.week_number
      JOIN public.season_weeks last_week ON last_week.season_year=season.season_year
        AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
      LEFT JOIN public.matchup_forecasts forecast ON forecast.matchup_id=matchup.id AND forecast.valid_until>now()
      WHERE matchup.league_season_id=season.id AND matchup.matchup_type='regular_season'
        AND NOT matchup.is_finalized AND NOT matchup.is_voided),
    -- The league's last regular-season matchup week ends the games, since a new or advanced season leaves
    -- regular_season_end unset.
    'games',(SELECT COALESCE(jsonb_agg(jsonb_build_array(game.game_date,game.home_team,game.away_team) ORDER BY game.game_date,game.id),'[]'::jsonb)
      FROM public.nba_games game WHERE game.season_year=season.season_year AND public.is_regular_season_game_id(game.nba_game_id)
        AND game.status<>'Final' AND game.game_date BETWEEN today AND (SELECT max(last_week.week_end) FROM public.matchups matchup
          JOIN public.season_weeks last_week ON last_week.season_year=season.season_year
            AND last_week.week_number=COALESCE(matchup.end_week_number,matchup.week_number)
          WHERE matchup.league_season_id=season.id AND matchup.matchup_type='regular_season' AND NOT matchup.is_voided)),
    'players',(SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId',roster.member_id,
      'location',CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END,
      'projection',projection.projection_fantasy_points,
      'perGame',COALESCE(average.avg_fantasy_points,source_fantasy.avg_fantasy_points),
      'games',COALESCE((average.averages->>'games_played')::integer,source_average.games_played,0),
      'birthdate',player.birthdate,'nbaTeam',player.nba_team,'injuryStatus',player.injury_status,
      'returnDate',CASE WHEN pg_input_is_valid(player.injury_expected_return,'date') THEN player.injury_expected_return::date END,
      'nbaDraftNumber',player.nba_draft_number,'careerGames',player.career_regular_season_games,
      'taxiStart',CASE WHEN roster.is_on_taxi THEN COALESCE(roster.taxi_start_season_year,season.season_year) END)
      ORDER BY roster.member_id,player.id),'[]'::jsonb)
      FROM public.roster_players roster JOIN public.players player ON player.id=roster.player_id
      LEFT JOIN public.get_league_projection_rows(p_league_id,season.season_year,today,'week_avg',player_ids,1000,0) projection
        ON projection.player_id=player.id
      LEFT JOIN public.player_season_averages average ON average.league_id=p_league_id AND average.player_id=player.id
        AND average.season_year=season.season_year
      LEFT JOIN public.mv_player_season_averages source_average ON source_average.player_id=player.id
        AND source_average.season_year=season.season_year
      LEFT JOIN LATERAL (SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
        WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id AND fantasy.player_id=player.id
          AND fantasy.season_year=season.season_year OFFSET 0) source_fantasy ON true
      WHERE roster.league_id=p_league_id AND roster.league_season_id=season.id),
    'freeAgents',(SELECT COALESCE(jsonb_agg(jsonb_build_object('projection',projection.projection_fantasy_points,
      'perGame',average.avg_fantasy_points,'games',COALESCE((average.averages->>'games_played')::integer,0))
      ORDER BY candidate.position),'[]'::jsonb)
      FROM unnest(free_agent_ids) WITH ORDINALITY candidate(player_id,position)
      JOIN public.player_season_averages average ON average.league_id=p_league_id
        AND average.season_year=season.season_year AND average.player_id=candidate.player_id
      LEFT JOIN public.get_league_projection_rows(p_league_id,season.season_year,today,'week_avg',free_agent_ids,1000,0) projection
        ON projection.player_id=candidate.player_id),
    -- Every NBA team's regular-season games played and left, over the whole NBA season, for the taxi games rule.
    'nbaTeamGames',(SELECT COALESCE(jsonb_object_agg(counts.team,jsonb_build_object('played',counts.played,'left',counts.remaining)),'{}'::jsonb)
      FROM (SELECT side.team,count(*) FILTER (WHERE game.status='Final') AS played,count(*) FILTER (WHERE game.status<>'Final') AS remaining
        FROM public.nba_games game CROSS JOIN LATERAL (VALUES (game.home_team),(game.away_team)) side(team)
        WHERE game.season_year=season.season_year AND public.is_regular_season_game_id(game.nba_game_id) AND side.team IS NOT NULL
        GROUP BY side.team) counts),
    -- slot is the pick's place in its round once the league's draft order sets it, as get_pick_prediction_inputs reads it.
    'picks',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'year',pick.season_year,'round',pick.round,
      'originalOwnerId',pick.original_owner_id,'currentOwnerId',pick.current_owner_id,'slot',slot.pick_in_round)
      ORDER BY pick.season_year,pick.round,pick.id),'[]'::jsonb)
      FROM public.draft_picks pick
      -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
      LEFT JOIN LATERAL (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND NOT pick.is_used),
    -- Open swaps for last season's unused picks, this season's and later ones, which the projection runs as the draft would.
    'swaps',(SELECT COALESCE(jsonb_agg(jsonb_build_object('year',swap.season_year,'round',swap.round,
      'holderId',swap.holder_member_id,'counterpartyId',swap.counterparty_member_id) ORDER BY swap.season_year,swap.round,swap.created_at,swap.id),'[]'::jsonb)
      FROM public.draft_pick_swaps swap WHERE swap.league_id=p_league_id AND swap.status='open' AND swap.season_year>=private.draft_year_for_season(season.season_year)));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_pick_slot_projections(p_league_id uuid,p_rows jsonb,p_version text,p_read_at timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE team_count integer; updated integer;
BEGIN
  -- p_read_at is the readAt of the get_pick_slot_inputs reading the rows were projected from. Returns how many picks
  -- were saved, or NULL with nothing changed when a projection read after it is already saved.
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  -- The daily job and the pricing job can project one league at once. Saves of a league take turns, and each pick's
  -- slot_projected_at holds the read time of the projection saved on it, so a slower save of an older reading
  -- leaves the newer projection, its omissions and its prices as they are.
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN NULL;
  END IF;
  SELECT count(*) INTO team_count FROM public.league_members WHERE league_id=p_league_id;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    WHERE jsonb_typeof(row->'slot') IS DISTINCT FROM 'number' OR (row->>'slot')::numeric NOT BETWEEN 1 AND team_count
      OR (row->>'slot')::numeric<>trunc((row->>'slot')::numeric)
      OR jsonb_typeof(row->'odds') IS DISTINCT FROM 'array' OR jsonb_array_length(row->'odds')<>team_count
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(row->'odds') odds WHERE jsonb_typeof(odds) IS DISTINCT FROM 'number'
        OR (odds#>>'{}')::numeric NOT BETWEEN 0 AND 1)
      OR abs((SELECT sum((odds#>>'{}')::numeric) FROM jsonb_array_elements(row->'odds') odds)-1)>0.000001) THEN
    RAISE EXCEPTION 'Invalid projected pick slots or odds.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    LEFT JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id AND NOT pick.is_used
    GROUP BY row->>'id' HAVING count(*)>1 OR bool_or(pick.id IS NULL)) THEN
    RAISE EXCEPTION 'Projected slots name a pick this league cannot project.' USING ERRCODE='22023';
  END IF;
  -- One team per slot: within a draft year and round, no two picks may share a projected slot.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid
    GROUP BY pick.season_year,pick.round,(row->>'slot')::integer HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Two picks of one draft round share a projected slot.' USING ERRCODE='22023';
  END IF;
  -- A price stands on the slot odds it was made from, so new or dropped odds also drop it and its details. The job
  -- prices the league again right after this save; if that fails, readers use the round's value bands, never old odds.
  UPDATE public.draft_picks pick SET projected_slot=(row->>'slot')::smallint,
    projected_slot_odds=ARRAY(SELECT (odds#>>'{}')::real FROM jsonb_array_elements(row->'odds') WITH ORDINALITY entry(odds,ordinal) ORDER BY ordinal),
    slot_projection_version=p_version,slot_projected_at=p_read_at,
    predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,prediction_details=NULL,prediction_version=NULL,
    predicted_at=NULL,prediction_source_sha256=NULL
    FROM jsonb_array_elements(p_rows) row WHERE pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id;
  GET DIAGNOSTICS updated=ROW_COUNT;
  UPDATE public.draft_picks pick SET projected_slot=NULL,projected_slot_odds=NULL,slot_projection_version=NULL,slot_projected_at=NULL,
    predicted_tier_odds=NULL,predicted_trade_value=NULL,predicted_value_bands=NULL,prediction_details=NULL,prediction_version=NULL,
    predicted_at=NULL,prediction_source_sha256=NULL
    WHERE pick.league_id=p_league_id AND NOT pick.is_used AND pick.slot_projection_version IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row WHERE (row->>'id')::uuid=pick.id);
  RETURN updated;
END;
$$;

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

REVOKE ALL ON FUNCTION public.get_pick_slot_inputs(uuid),public.save_pick_slot_projections(uuid,jsonb,text,timestamptz),public.enqueue_pick_slot_projections() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_slot_inputs(uuid),public.save_pick_slot_projections(uuid,jsonb,text,timestamptz),public.enqueue_pick_slot_projections() TO service_role;

CREATE OR REPLACE FUNCTION public.save_pick_predictions(p_league_id uuid,p_rows jsonb,p_source_version text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE updated integer;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) row
    WHERE jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
      OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
      OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
      OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
      OR abs((row->'odds'->>'early')::numeric+(row->'odds'->>'mid')::numeric+(row->'odds'->>'late')::numeric-1)>0.000001
      OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
      OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
      OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')) THEN
    RAISE EXCEPTION 'Invalid predicted pick values or odds.' USING ERRCODE='22023';
  END IF;
  -- Each row names the draft slot and slot odds revision it was priced from. A pick whose slot or odds changed after
  -- that read keeps its price, so a slower worker cannot overwrite a price from newer odds; the worker reads again.
  UPDATE public.draft_picks pick SET predicted_tier_odds=row->'odds',predicted_trade_value=(row->>'value')::numeric,
    predicted_value_bands=row->'bands',prediction_details=row->'details',prediction_version=row->'details'->>'model',
    predicted_at=now(),prediction_source_sha256=p_source_version
    FROM jsonb_array_elements(p_rows) row WHERE pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
      AND pick.slot_projected_at IS NOT DISTINCT FROM (row->>'slotProjectedAt')::timestamptz
      -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
      AND (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) IS NOT DISTINCT FROM (row->>'slot')::integer;
  GET DIAGNOSTICS updated=ROW_COUNT;
  RETURN updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_pick_prediction_inputs(p_league_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE season public.league_seasons%ROWTYPE; previous_id uuid; team_count integer; result jsonb;
BEGIN
  SELECT * INTO season FROM public.league_seasons WHERE league_id=p_league_id ORDER BY is_current DESC,season_year DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT id INTO previous_id FROM public.league_seasons
    WHERE league_id=p_league_id AND season_year<season.season_year ORDER BY season_year DESC LIMIT 1;
  SELECT count(*) INTO team_count FROM public.league_members WHERE league_id=p_league_id;
  WITH bands AS MATERIALIZED (
    SELECT * FROM public.get_dynasty_pick_values(p_league_id)
  )
  -- Picks are priced from a set draft slot or an unused pick's slot odds, so a used pick without a slot is left out.
  -- complete_pick_prediction_refresh waits only on picks that have one or the other.
  SELECT jsonb_build_object('leagueId',p_league_id,'seasonYear',season.season_year,
    'sourceVersion',(SELECT content_sha256 FROM private.trade_value_sync_state WHERE id),'teamCount',team_count,
    -- Without a set draft slot, a pick gets slot odds from the daily projection only in the league's future pick
    -- years, or in last season's once every team has a standing from it, as get_pick_slot_inputs reads them. A pick
    -- with a set slot is priced from that slot.
    'futurePickYears',(SELECT future_pick_years FROM public.leagues WHERE id=p_league_id),
    'previousStandings',previous_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.league_members member
      WHERE member.league_id=p_league_id AND NOT EXISTS(SELECT 1 FROM public.standings standing
        WHERE standing.league_id=p_league_id AND standing.league_season_id=previous_id AND standing.member_id=member.id)),
    'picks',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'draftYear',pick.season_year,'round',pick.round,
      'slot',slot.pick_in_round,
      'slotOdds',CASE WHEN NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1' THEN to_jsonb(pick.projected_slot_odds) END,
      'slotProjectedAt',pick.slot_projected_at,
      'bands',(SELECT jsonb_object_agg(value.tier,value.trade_value) FROM bands value
        WHERE value.round=pick.round AND value.draft_year=(SELECT band.draft_year FROM bands band
          WHERE band.round=pick.round ORDER BY abs(band.draft_year-(pick.season_year)),band.draft_year LIMIT 1))) ORDER BY pick.id),'[]'::jsonb) FROM public.draft_picks pick
      -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
      LEFT JOIN LATERAL (SELECT slot.pick_in_round FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
        ORDER BY slot.picked_at DESC NULLS LAST,slot.id LIMIT 1) slot ON true
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND (NOT pick.is_used OR slot.pick_in_round IS NOT NULL))) INTO result;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_scope record; v_scan bigint;
BEGIN
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- The picks get_pick_prediction_inputs can price: a set draft slot, or an unused pick's slot odds for its team count.
  IF EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
    AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
    AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
      OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
        AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
    RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
  END IF;
  PERFORM public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  FOR v_scope IN SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
    FROM private.screen_refresh_queue queued JOIN public.trades trade ON trade.league_season_id=queued.league_season_id
    WHERE trade.status IN ('pending','accepted') LOOP
    v_scan:=private.work_enqueue('trade-revaluation-scan',v_scope.league_season_id::text||':source:'||
      (now() AT TIME ZONE 'America/New_York')::date::text,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',v_scope.league_id,'seasonId',v_scope.league_season_id,
        'version',v_scope.version,'sourcePublication',true),v_scope.league_id);
    IF v_scan IS NOT NULL THEN
      UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=v_scope.league_season_id
        AND trade.status IN ('pending','accepted');
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_picks(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; picks jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', pick.id, 'seasonYear', pick.season_year, 'round', pick.round,
    'isUsed', pick.is_used, 'originalOwnerMemberId', pick.original_owner_id, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
    'currentOwnerMemberId', pick.current_owner_id, 'currentTeamName', COALESCE(owner.team_name, 'Unknown'),
    'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) ORDER BY pick.season_year, pick.round, pick.id), '[]')
  INTO picks FROM public.draft_picks pick LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    LEFT JOIN public.league_members owner ON owner.id = pick.current_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
  WHERE pick.league_id = p_league_id AND NOT pick.is_used
    AND pick.season_year BETWEEN (context->'season'->>'season_year')::int - 1
      AND (context->'season'->>'season_year')::int + (context->'league'->>'future_pick_years')::int - 1
    AND (p_params->>'targetMemberId' IS NULL OR pick.current_owner_id = (p_params->>'targetMemberId')::uuid);
  RETURN jsonb_build_object('context', context, 'picks', picks);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_roster(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE asset_locks jsonb; context jsonb; roster jsonb; averages jsonb; stats jsonb; slots jsonb; assignments jsonb; picks jsonb;
  target uuid := COALESCE((p_params->>'targetMemberId')::uuid, p_member_id); transaction_state jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assetKind',asset_kind,'assetId',asset_id,
    'sourceKind',source_kind,'sourceId',source_id,'reason',reason) ORDER BY source_kind,source_id), '[]'::jsonb)
    INTO asset_locks FROM private.locked_assets(p_league_id,(context->>'seasonId')::uuid,p_member_id)
    WHERE target=p_member_id;
  IF NOT EXISTS (SELECT 1 FROM public.league_members WHERE id = target AND league_id = p_league_id) THEN
    RAISE EXCEPTION 'This roster is not available.' USING ERRCODE = '42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('assetLocks', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock WHERE lock->>'assetKind'='player' AND lock->>'assetId'=p.id::text),'[]'), 'id', r.id, 'is_on_ir', r.is_on_ir, 'is_on_taxi', r.is_on_taxi,
    'taxi_start_season_year', r.taxi_start_season_year, 'acquired_via', r.acquired_via, 'players', jsonb_build_object(
      'lineupPin', (SELECT pin FROM public.lineup_player_pins WHERE league_id = p_league_id
        AND league_season_id = (context->>'seasonId')::uuid AND member_id = target
        AND player_id = p.id AND game_date = (context->>'today')::date),
      'id', p.id, 'display_name', p.display_name, 'nba_team', p.nba_team, 'position', p.position,
      'eligible_positions', p.eligible_positions, 'injury_status', p.injury_status, 'nba_id', p.nba_id,
      'nba_draft_number', p.nba_draft_number, 'birthdate', p.birthdate, 'years_exp', p.years_exp, 'career_regular_season_games', p.career_regular_season_games))
      ORDER BY r.is_on_taxi, r.is_on_ir), '[]'),
    COALESCE(jsonb_object_agg(p.id::text, COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points))
      FILTER (WHERE COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points) IS NOT NULL), '{}'),
    COALESCE(jsonb_object_agg(p.id::text, COALESCE(average.averages, to_jsonb(source_average)))
      FILTER (WHERE COALESCE(average.averages, to_jsonb(source_average)) IS NOT NULL), '{}')
  INTO roster, averages, stats FROM public.roster_players r JOIN public.players p ON p.id = r.player_id
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = p.id
      AND average.season_year = COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = p.id
      AND source_average.season_year = COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
    LEFT JOIN LATERAL (
      SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
      WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id
        AND fantasy.player_id=p.id AND fantasy.season_year=COALESCE((p_params->>'seasonYear')::integer, public.current_season_year_et())
      OFFSET 0
    ) source_fantasy ON true
  WHERE r.member_id = target AND r.league_id = p_league_id AND r.league_season_id = (context->>'seasonId')::uuid;
  picks := COALESCE((SELECT jsonb_agg(jsonb_build_object('assetLocks', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock WHERE lock->>'assetKind'='pick' AND lock->>'assetId'=pick->>'id'),'[]'), 'kind', 'pick', 'pickId', pick->'id', 'seasonYear', pick->'seasonYear',
      'round', pick->'round', 'originalTeamName', pick->'originalTeamName', 'projectedSlot', pick->'projectedSlot',
      'draftSlot', pick->'draftSlot')) FROM jsonb_array_elements(
      public.view_picks(p_league_id, p_member_id, p_params || jsonb_build_object('targetMemberId', target))->'picks') pick), '[]');
  IF COALESCE((p_params->>'inventoryOnly')::boolean, false) THEN
    RETURN jsonb_build_object('roster', roster, 'picks', picks, 'avgMap', averages, 'avgStatsMap', stats);
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('slotType', slot_type, 'slotCount', slot_count)), '[]') INTO slots
    FROM public.lineup_slot_templates WHERE league_id = p_league_id;
  SELECT COALESCE(jsonb_object_agg(player_id::text, slot_type), '{}') INTO assignments FROM public.weekly_lineups
    WHERE league_id = p_league_id AND member_id = target AND league_season_id = (context->>'seasonId')::uuid
      AND game_date = COALESCE((p_params->>'date')::date, (context->>'today')::date);
  transaction_state := public.view_transaction_state(p_league_id, p_member_id, p_params);
  RETURN jsonb_build_object('tradeLockedAssets', COALESCE((SELECT jsonb_agg(lock) FROM jsonb_array_elements(asset_locks) lock
    WHERE lock->>'sourceKind'<>'trade' OR EXISTS(SELECT 1 FROM public.trades trade
      WHERE trade.id=(lock->>'sourceId')::uuid AND trade.status='accepted')),'[]'::jsonb), 'lockedAssets', asset_locks, 'context', context, 'roster', roster,
    'picks', picks,
    'claims', public.view_claims(p_league_id, p_member_id, p_params)->'claims', 'avgMap', averages, 'avgStatsMap', stats,
    'waiverPriority', (SELECT priority FROM public.waiver_priorities WHERE member_id = p_member_id AND league_season_id = (context->>'seasonId')::uuid),
    'faabBalance', CASE WHEN context->'league'->>'waiver_mode' = 'faab' THEN transaction_state->'faabBalance' END, 'transactionState', transaction_state,
    'slotPlan', jsonb_build_object('slots', slots, 'assignments', assignments),
    'taxiExitPlayerIds', COALESCE((SELECT jsonb_agg(player_id ORDER BY player_id) FROM public.league_member_taxi_exits
      WHERE member_id = target AND league_id = p_league_id), '[]'));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_trade_details(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE context jsonb; trade public.trades%ROWTYPE; participants jsonb; items jsonb; estimate jsonb; unavailable text; result jsonb; analysis_context jsonb;
  teams integer;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT * INTO trade FROM public.trades WHERE id = (p_params->>'tradeId')::uuid AND league_id = p_league_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('context', context, 'trade', NULL, 'analysis', NULL); END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId', participant.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'),
    'sortOrder', participant.sort_order, 'isInitiator', participant.is_initiator, 'acceptedAt', participant.accepted_at,
    'dropPlayerIds', participant.drop_player_ids, 'rosterMoves', participant.roster_moves)
    ORDER BY participant.sort_order, member.team_name, participant.member_id), '[]')
  INTO participants FROM public.trade_participants participant LEFT JOIN public.league_members member ON member.id = participant.member_id
    WHERE participant.trade_id = trade.id;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id = p_league_id;
  WITH pick_values AS MATERIALIZED (
    SELECT value.* FROM public.get_dynasty_pick_values(p_league_id) value
    WHERE EXISTS(SELECT 1 FROM public.trade_items item WHERE item.trade_id = trade.id AND item.pick_id IS NOT NULL)
  )
  SELECT COALESCE(jsonb_agg(CASE WHEN item.player_id IS NOT NULL THEN jsonb_build_object('kind', 'player',
      'tradeValue', (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1),
      'playerId', player.id, 'playerName', COALESCE(player.display_name, 'Unknown'), 'position', player.position,
      'eligiblePositions', player.eligible_positions, 'nbaTeam', player.nba_team, 'nbaId', player.nba_id,
      'injuryStatus', player.injury_status, 'yearsExp', player.years_exp, 'nbaDraftNumber', player.nba_draft_number,
      'careerGames', player.career_regular_season_games, 'toTaxi', item.to_taxi, 'toIR', item.to_ir,
      'fromTaxi', EXISTS (SELECT 1 FROM public.roster_players r WHERE r.player_id = player.id AND r.member_id = item.from_member_id
        AND r.league_season_id = trade.league_season_id AND r.is_on_taxi),
      'avgFantasyPoints', COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points),
      'avgMinutesPlayed', COALESCE(average.averages->'avg_minutes_played', to_jsonb(source_average.avg_minutes_played)))
    WHEN item.pick_id IS NOT NULL THEN jsonb_build_object('kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year,
      -- A set draft slot outranks a price made from slot odds before the order was set. Its tier and the bands' year
      -- follow the pricing job (get_pick_prediction_inputs): thirds of the league's teams, the nearest year with bands.
      'tradeValue', COALESCE(CASE WHEN slot.pick_in_round IS NULL THEN pick.predicted_trade_value END,(SELECT value.trade_value FROM pick_values value
        WHERE value.round=pick.round AND value.draft_year=(SELECT band.draft_year FROM pick_values band WHERE band.round=pick.round
          ORDER BY abs(band.draft_year-(pick.season_year)),band.draft_year LIMIT 1) AND value.tier=CASE
          WHEN slot.pick_in_round IS NULL THEN 'mid'
          WHEN slot.pick_in_round<=ceil(teams/3.0) THEN 'early'
          WHEN slot.pick_in_round<=ceil(teams*2/3.0) THEN 'mid'
          ELSE 'late' END)),
      'round', pick.round, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
      'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round)
    ELSE jsonb_build_object('kind', 'faab', 'amount', item.faab_amount) END
    || jsonb_build_object('fromMemberId', item.from_member_id, 'toMemberId', item.to_member_id) ORDER BY item.id), '[]')
  INTO items FROM public.trade_items item LEFT JOIN public.players player ON player.id = item.player_id
    LEFT JOIN public.draft_picks pick ON pick.id = item.pick_id LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = item.player_id
      AND average.season_year = public.current_season_year_et()
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = item.player_id
      AND source_average.season_year = public.current_season_year_et()
    LEFT JOIN public.v_player_avg_fantasy_points source_fantasy ON average.player_id IS NULL AND source_fantasy.league_id = p_league_id
      AND source_fantasy.player_id = item.player_id AND source_fantasy.season_year = public.current_season_year_et()
    WHERE item.trade_id = trade.id;
  SELECT CASE WHEN quote.id IS NOT NULL OR cached.trade_id IS NOT NULL THEN jsonb_build_object('quoteId', quote.id,
    'modelVersion',COALESCE(cached.revaluation->>'modelVersion',quote.model_version),
    'inputVersion',COALESCE(cached.revaluation->>'inputVersion',quote.input_version),
    'createdAt',COALESCE(cached.revaluation->>'createdAt',quote.created_at::text),
    'teams',COALESCE(cached.revaluation->'analysis'->'teams',quote.analysis->'teams'),
    'assets',COALESCE(cached.revaluation->'analysis'->'assets',quote.analysis->'assets')) END,
    recorded.unavailable_reason INTO estimate, unavailable FROM public.trade_estimates recorded
    LEFT JOIN public.trade_estimate_quotes quote ON quote.id = recorded.quote_id
    LEFT JOIN public.trade_value_cache cached ON cached.trade_id=trade.id AND cached.revaluation->>'modelVersion'='onenumber-trade-curve-v6'
    WHERE recorded.trade_id = trade.id;
  result := jsonb_build_object('id', trade.id, 'status', trade.status, 'completionFailureReason', trade.completion_failure_reason,
    'proposedAt', trade.proposed_at, 'acceptedAt', trade.accepted_at, 'vetoWindowExpiresAt', trade.veto_window_expires_at,
    'completedAt', trade.completed_at, 'vetoedAt', trade.vetoed_at, 'expiresAt', trade.expires_at, 'notes', trade.notes,
    'proposerMemberId', trade.proposer_member_id, 'proposerTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.proposer_member_id), 'Unknown'),
    'recipientMemberId', trade.recipient_member_id, 'recipientTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.recipient_member_id), 'Unknown'),
    'isMultiTeam', trade.is_multi_team, 'participants', participants, 'parentTradeId', trade.parent_trade_id,
    'counteredFromTradeId', trade.countered_from_trade_id, 'editedFromTradeId', trade.edited_from_trade_id, 'replacedByTradeId', trade.replaced_by_trade_id,
    'version', trade.version, 'proposerFaabAmount', trade.proposer_faab_amount, 'recipientFaabAmount', trade.recipient_faab_amount,
    'myVetoed', EXISTS (SELECT 1 FROM public.trade_vetos WHERE trade_id = trade.id AND member_id = p_member_id),
    'routedItems', items, 'estimate', estimate, 'estimateUnavailable', unavailable);
  IF COALESCE((p_params->>'cardOnly')::boolean, false) THEN
    RETURN jsonb_build_object('trade', result);
  END IF;
  analysis_context := public.view_context(p_league_id, p_member_id, jsonb_build_object('seasonId', trade.league_season_id,'tradeId',trade.id));
  RETURN jsonb_build_object('context', context, 'trade', result,
    'roster', public.view_roster(p_league_id, p_member_id, p_params - 'targetMemberId')->'roster',
    'savedQuote', (SELECT jsonb_build_object('id', q.id, 'analysis', q.analysis, 'modelVersion', q.model_version, 'inputVersion', q.input_version, 'createdAt', q.created_at, 'expiresAt', q.expires_at, 'seasonYear', q.inputs->'seasonYear') FROM public.trade_estimates e JOIN public.trade_estimate_quotes q ON q.id = e.quote_id WHERE e.trade_id = trade.id),
    'rosterPreview', CASE WHEN COALESCE((p_params->>'includeRosterPreview')::boolean, true)
      THEN public.view_trade_preview(p_league_id, p_member_id, p_params) END,
    'analysis', (SELECT revaluation FROM public.trade_value_cache WHERE trade_id = trade.id),
    'analysisStale', COALESCE((analysis_context->>'tradeAnalysisStale')::boolean,true));
END;
$$;

CREATE OR REPLACE FUNCTION public.get_trade_cards(p_league_id uuid,p_member_id uuid,p_trade_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE cards jsonb; current_year integer:=public.current_season_year_et(); teams integer;
BEGIN
  PERFORM public.view_context(p_league_id,p_member_id);
  IF p_trade_ids IS NULL OR cardinality(p_trade_ids)>100 THEN
    RAISE EXCEPTION 'Choose at most 100 trades.' USING ERRCODE='22023';
  END IF;
  IF cardinality(p_trade_ids)=0 THEN RETURN '[]'::jsonb; END IF;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id=p_league_id;
  WITH own_members AS MATERIALIZED (
    SELECT id FROM public.league_members WHERE league_id=p_league_id AND user_id=auth.uid()
  ), requested AS MATERIALIZED (
    SELECT id,ordinal FROM unnest(p_trade_ids) WITH ORDINALITY row(id,ordinal)
  ), chosen AS MATERIALIZED (
    SELECT trade.* FROM public.trades trade WHERE trade.league_id=p_league_id AND trade.id=ANY(p_trade_ids)
      AND (trade.status IN ('accepted','completed')
        OR EXISTS(SELECT 1 FROM public.trade_participants participant WHERE participant.trade_id=trade.id
          AND participant.member_id IN(SELECT id FROM own_members)))
  ), cached_values AS MATERIALIZED (
    SELECT cached.trade_id, value.* FROM chosen trade
    JOIN public.trade_value_cache cached ON cached.trade_id=trade.id
    CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(cached.revaluation)='object'
      THEN cached.revaluation ELSE '{}'::jsonb END)
      value("modelVersion" text,"inputVersion" text,"createdAt" text,analysis jsonb)
    WHERE value."modelVersion"='onenumber-trade-curve-v6'
  ), participants AS MATERIALIZED (
    SELECT participant.trade_id,COALESCE(jsonb_agg(jsonb_build_object('memberId',participant.member_id,
      'teamName',COALESCE(member.team_name,'Unknown'),'sortOrder',participant.sort_order,
      'isInitiator',participant.is_initiator,'acceptedAt',participant.accepted_at,
      'dropPlayerIds',participant.drop_player_ids,'rosterMoves',participant.roster_moves)
      ORDER BY participant.sort_order,member.team_name,participant.member_id),'[]') AS value
    FROM chosen trade JOIN public.trade_participants participant ON participant.trade_id=trade.id
    LEFT JOIN public.league_members member ON member.id=participant.member_id AND member.league_id=p_league_id
    GROUP BY participant.trade_id
  ), pick_values AS MATERIALIZED (
    SELECT value.* FROM public.get_dynasty_pick_values(p_league_id) value
    WHERE EXISTS(SELECT 1 FROM chosen trade JOIN public.trade_items item ON item.trade_id=trade.id
      JOIN public.draft_picks pick ON pick.id=item.pick_id WHERE pick.predicted_trade_value IS NULL
        OR EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)))
  ), player_data AS MATERIALIZED (
    SELECT player.id,player.display_name,player.position,player.eligible_positions,player.nba_team,player.nba_id,
      player.injury_status,player.years_exp,player.nba_draft_number,player.career_regular_season_games,
      (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id
        AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1) AS trade_value,
      COALESCE(average.avg_fantasy_points,source_fantasy.avg_fantasy_points) AS avg_fantasy_points,
      COALESCE(average.averages->'avg_minutes_played',to_jsonb(source_average.avg_minutes_played)) AS avg_minutes_played
    FROM (SELECT DISTINCT item.player_id FROM chosen trade JOIN public.trade_items item ON item.trade_id=trade.id
      WHERE item.player_id IS NOT NULL) selected
    JOIN public.players player ON player.id=selected.player_id
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = player.id
      AND average.season_year = current_year
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = player.id
      AND source_average.season_year = current_year
    LEFT JOIN LATERAL (
      SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
      WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id
        AND fantasy.player_id=player.id AND fantasy.season_year=current_year
      OFFSET 0
    ) source_fantasy ON true
  ), items AS MATERIALIZED (
    SELECT item.trade_id, COALESCE(jsonb_agg(CASE WHEN item.player_id IS NOT NULL THEN jsonb_build_object('kind', 'player',
      'tradeValue', player.trade_value,
      'playerId', player.id, 'playerName', COALESCE(player.display_name, 'Unknown'), 'position', player.position,
      'eligiblePositions', player.eligible_positions, 'nbaTeam', player.nba_team, 'nbaId', player.nba_id,
      'injuryStatus', player.injury_status, 'yearsExp', player.years_exp, 'nbaDraftNumber', player.nba_draft_number,
      'careerGames', player.career_regular_season_games, 'toTaxi', item.to_taxi, 'toIR', item.to_ir,
      'fromTaxi', EXISTS (SELECT 1 FROM public.roster_players r WHERE r.player_id = player.id AND r.member_id = item.from_member_id
        AND r.league_season_id = trade.league_season_id AND r.is_on_taxi),
      'avgFantasyPoints', player.avg_fantasy_points,
      'avgMinutesPlayed', player.avg_minutes_played)
    WHEN item.pick_id IS NOT NULL THEN jsonb_build_object('kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year,
      -- A set draft slot outranks a price made from slot odds before the order was set. Its tier and the bands' year
      -- follow the pricing job (get_pick_prediction_inputs): thirds of the league's teams, the nearest year with bands.
      'tradeValue', COALESCE(CASE WHEN slot.pick_in_round IS NULL THEN pick.predicted_trade_value END,(SELECT value.trade_value FROM pick_values value
        WHERE value.round=pick.round AND value.draft_year=(SELECT band.draft_year FROM pick_values band WHERE band.round=pick.round
          ORDER BY abs(band.draft_year-(pick.season_year)),band.draft_year LIMIT 1) AND value.tier=CASE
          WHEN slot.pick_in_round IS NULL THEN 'mid'
          WHEN slot.pick_in_round<=ceil(teams/3.0) THEN 'early'
          WHEN slot.pick_in_round<=ceil(teams*2/3.0) THEN 'mid'
          ELSE 'late' END)),
      'round', pick.round, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
      'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round)
    ELSE jsonb_build_object('kind', 'faab', 'amount', item.faab_amount) END
    || jsonb_build_object('fromMemberId', item.from_member_id, 'toMemberId', item.to_member_id) ORDER BY item.id), '[]')
    AS value FROM public.trade_items item JOIN chosen trade ON trade.id=item.trade_id LEFT JOIN player_data player ON player.id = item.player_id
    LEFT JOIN public.draft_picks pick ON pick.id = item.pick_id AND pick.league_id=p_league_id LEFT JOIN public.league_members original ON original.id = pick.original_owner_id AND original.league_id=p_league_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)

    GROUP BY item.trade_id

  )
  SELECT COALESCE(jsonb_agg(CASE WHEN trade.id IS NOT NULL THEN jsonb_build_object('id', trade.id, 'status', trade.status, 'completionFailureReason', trade.completion_failure_reason,
    'proposedAt', trade.proposed_at, 'acceptedAt', trade.accepted_at, 'vetoWindowExpiresAt', trade.veto_window_expires_at,
    'completedAt', trade.completed_at, 'vetoedAt', trade.vetoed_at, 'expiresAt', trade.expires_at, 'notes', trade.notes,
    'proposerMemberId', trade.proposer_member_id, 'proposerTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.proposer_member_id), 'Unknown'),
    'recipientMemberId', trade.recipient_member_id, 'recipientTeamName', COALESCE((SELECT team_name FROM public.league_members WHERE id = trade.recipient_member_id), 'Unknown'),
    'isMultiTeam', trade.is_multi_team, 'participants', COALESCE(participants.value,'[]'::jsonb), 'parentTradeId', trade.parent_trade_id,
    'counteredFromTradeId', trade.countered_from_trade_id, 'editedFromTradeId', trade.edited_from_trade_id, 'replacedByTradeId', trade.replaced_by_trade_id,
    'version', trade.version, 'proposerFaabAmount', trade.proposer_faab_amount, 'recipientFaabAmount', trade.recipient_faab_amount,
    'myVetoed', EXISTS (SELECT 1 FROM public.trade_vetos WHERE trade_id = trade.id AND member_id = p_member_id),
    'routedItems', COALESCE(items.value,'[]'::jsonb), 'estimate', CASE WHEN quote.id IS NOT NULL OR cached.trade_id IS NOT NULL THEN jsonb_build_object('quoteId',quote.id,'modelVersion',COALESCE(cached."modelVersion",quote.model_version),'inputVersion',COALESCE(cached."inputVersion",quote.input_version),'createdAt',COALESCE(cached."createdAt",quote.created_at::text),'teams',COALESCE(cached.analysis->'teams',quote.analysis->'teams'),'assets',COALESCE(cached.analysis->'assets',quote.analysis->'assets')) END, 'estimateUnavailable', recorded.unavailable_reason) END ORDER BY requested.ordinal),'[]')
  INTO cards FROM requested LEFT JOIN chosen trade ON trade.id=requested.id
    LEFT JOIN participants ON participants.trade_id=trade.id LEFT JOIN items ON items.trade_id=trade.id
    LEFT JOIN public.trade_estimates recorded ON recorded.trade_id=trade.id
    LEFT JOIN public.trade_estimate_quotes quote ON quote.id=recorded.quote_id
    LEFT JOIN cached_values cached ON cached.trade_id=trade.id;
  RETURN cards;
END;
$$;

CREATE OR REPLACE FUNCTION public.view_trade_block(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; items jsonb; roster jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', item.id, 'memberId', item.member_id, 'teamName', COALESCE(member.team_name, 'Unknown'),
    'note', item.note, 'updatedAt', item.updated_at, 'rosterLocation', CASE WHEN roster.id IS NOT NULL THEN
      CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END END,
    'asset', CASE WHEN player.id IS NOT NULL THEN jsonb_build_object('kind', 'player', 'playerId', player.id,
      'tradeValue', (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=player.id AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1),
      'playerName', COALESCE(player.display_name, 'Unknown'), 'position', player.position, 'eligiblePositions', player.eligible_positions,
      'nbaTeam', player.nba_team, 'nbaId', player.nba_id, 'injuryStatus', player.injury_status,
      'yearsExp', player.years_exp, 'nbaDraftNumber', player.nba_draft_number, 'careerGames', player.career_regular_season_games,
      'avgFantasyPoints', COALESCE(average.avg_fantasy_points, source_fantasy.avg_fantasy_points),
      'avgMinutesPlayed', COALESCE(average.averages->'avg_minutes_played', to_jsonb(source_average.avg_minutes_played)))
    ELSE jsonb_build_object('kind', 'pick', 'pickId', pick.id, 'seasonYear', pick.season_year,
      'round', pick.round, 'originalTeamName', COALESCE(original.team_name, 'Unknown'),
      'projectedSlot', pick.projected_slot, 'draftSlot', slot.pick_in_round) END) ORDER BY item.updated_at DESC, item.id), '[]')
  INTO items FROM public.trade_block_items item JOIN public.league_members member ON member.id = item.member_id
    LEFT JOIN public.players player ON player.id = item.player_id LEFT JOIN public.draft_picks pick ON pick.id = item.pick_id
    LEFT JOIN public.league_members original ON original.id = pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    LEFT JOIN public.roster_players roster ON roster.player_id = item.player_id AND roster.member_id = item.member_id
      AND roster.league_season_id = (context->>'seasonId')::uuid
    LEFT JOIN public.player_season_averages average ON average.league_id = p_league_id AND average.player_id = item.player_id
      AND average.season_year = public.current_season_year_et()
    LEFT JOIN public.mv_player_season_averages source_average ON average.player_id IS NULL AND source_average.player_id = item.player_id
      AND source_average.season_year = public.current_season_year_et()
    LEFT JOIN LATERAL (
      SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
      WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id
        AND fantasy.player_id=item.player_id AND fantasy.season_year=public.current_season_year_et()
      OFFSET 0
    ) source_fantasy ON true
  WHERE item.league_id = p_league_id AND (context->'season'->>'is_current')::boolean AND (player.id IS NOT NULL OR pick.id IS NOT NULL);
  IF COALESCE((p_params->>'blockOnly')::boolean, false) THEN
    RETURN jsonb_build_object('block', items);
  END IF;
  roster := public.view_roster(p_league_id, p_member_id, (p_params - 'targetMemberId') || jsonb_build_object('inventoryOnly', true));
  RETURN jsonb_build_object('context', context, 'block', items, 'items', items, 'roster', (SELECT COALESCE(jsonb_agg(entry || jsonb_build_object('tradeValue',
      (SELECT ranking.trade_value FROM public.dynasty_rankings ranking WHERE ranking.player_id=(entry->'players'->>'id')::uuid
        AND ranking.source='onenumberhoops.com' ORDER BY ranking.fetched_at DESC,ranking.source_rank LIMIT 1)) ORDER BY ordinal), '[]'::jsonb)
      FROM jsonb_array_elements(roster->'roster') WITH ORDINALITY row(entry,ordinal)), 'picks', roster->'picks',
    'avgMap', roster->'avgMap', 'avgStatsMap', roster->'avgStatsMap');
END;
$$;

CREATE OR REPLACE FUNCTION private.build_trade_estimate_inputs(p_user_id uuid,p_member_id uuid,p_items jsonb,p_require_ownership boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE; terms jsonb;
  v_item jsonb; seen text[]:='{}'; identity text; player_ids uuid[]; replacement_ids uuid[];
  player_rows jsonb; replacement_rows jsonb; player_input_rows jsonb; picks jsonb; balances jsonb; pick_values jsonb:='[]'::jsonb;
  rosters jsonb; best_free_agent numeric;
  previous_user text:=current_setting('request.jwt.claim.sub',true); teams integer;
BEGIN
  SELECT l.* INTO league FROM public.leagues l JOIN public.league_members m ON m.league_id=l.id
    WHERE m.id=p_member_id AND m.user_id=p_user_id AND l.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not authorized to estimate trades for this team.' USING ERRCODE='42501'; END IF;
  SELECT * INTO season FROM public.league_seasons WHERE league_id=league.id AND is_current;
  IF NOT FOUND THEN RAISE EXCEPTION 'This league has no active season.' USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A trade estimate needs between 1 and 100 assets.' USING ERRCODE='22023';
  END IF;
  terms:=private.canonical_trade_estimate_terms(p_items);
  FOR v_item IN SELECT value FROM jsonb_array_elements(terms) LOOP
    IF v_item->>'fromMemberId' IS NULL OR v_item->>'toMemberId' IS NULL OR v_item->>'fromMemberId'=v_item->>'toMemberId'
      OR (v_item->>'playerId' IS NOT NULL)::int+(v_item->>'pickId' IS NOT NULL)::int+((v_item->>'faabAmount')::int>0)::int<>1
      OR (v_item->>'faabAmount')::int<0 THEN
      RAISE EXCEPTION 'Each estimate asset must move between two different teams.' USING ERRCODE='22023';
    END IF;
    IF (SELECT count(*) FROM public.league_members WHERE league_id=league.id
      AND id IN((v_item->>'fromMemberId')::uuid,(v_item->>'toMemberId')::uuid))<>2 THEN
      RAISE EXCEPTION 'All trade participants must belong to this league.' USING ERRCODE='42501';
    END IF;
    identity:=CASE WHEN v_item->>'playerId' IS NOT NULL THEN 'player:'||(v_item->>'playerId')
      WHEN v_item->>'pickId' IS NOT NULL THEN 'pick:'||(v_item->>'pickId')
      ELSE 'faab:'||(v_item->>'fromMemberId')||':'||(v_item->>'toMemberId') END;
    IF identity=ANY(seen) THEN RAISE EXCEPTION 'Each trade asset must appear exactly once.' USING ERRCODE='22023'; END IF;
    seen:=array_append(seen,identity);
    IF p_require_ownership AND v_item->>'playerId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.roster_players r
      WHERE r.league_id=league.id AND r.league_season_id=season.id AND r.member_id=(v_item->>'fromMemberId')::uuid
        AND r.player_id=(v_item->>'playerId')::uuid) THEN
      RAISE EXCEPTION 'A selected player is no longer owned by the sending team.' USING ERRCODE='22023';
    END IF;
    IF p_require_ownership AND v_item->>'pickId' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.draft_picks p
      WHERE p.league_id=league.id AND p.current_owner_id=(v_item->>'fromMemberId')::uuid
        AND p.id=(v_item->>'pickId')::uuid AND NOT p.is_used) THEN
      RAISE EXCEPTION 'A selected pick is no longer available to the sending team.' USING ERRCODE='22023';
    END IF;
  END LOOP;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id=league.id;
  SELECT COALESCE(array_agg((item->>'playerId')::uuid ORDER BY item->>'playerId'),'{}') INTO player_ids
    FROM jsonb_array_elements(terms) item WHERE item->>'playerId' IS NOT NULL;
  SELECT COALESCE(array_agg(candidate.player_id),'{}') INTO replacement_ids FROM (
    SELECT average.player_id FROM (
      SELECT player_id,league_id,season_year,avg_fantasy_points FROM public.player_season_averages
        WHERE league_id=league.id AND season_year=season.season_year AND EXISTS(
          SELECT 1 FROM private.screen_refresh_queue WHERE league_season_id=season.id AND averages_initialized)
      UNION ALL
      SELECT player_id,league.id,season.season_year,avg_fantasy_points
        FROM private.trade_value_fantasy_averages(league.id,season.season_year) WHERE NOT EXISTS(
          SELECT 1 FROM private.screen_refresh_queue WHERE league_season_id=season.id AND averages_initialized)
    ) average
    JOIN public.players player ON player.id=average.player_id AND player.nba_team IS NOT NULL
    WHERE average.league_id=league.id AND average.season_year=season.season_year
      AND NOT EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_id=league.id
        AND roster.league_season_id=season.id AND roster.player_id=average.player_id)
    ORDER BY average.avg_fantasy_points DESC,average.player_id LIMIT 5
  ) candidate;
  PERFORM set_config('request.jwt.claim.sub',p_user_id::text,true);
  IF cardinality(player_ids||replacement_ids)>0 THEN
    player_input_rows:=private.trade_value_player_inputs(league.id,p_member_id,season.season_year,
      ARRAY(SELECT DISTINCT id FROM unnest(player_ids||replacement_ids) id ORDER BY id),105);
  ELSE
    player_input_rows:='[]'::jsonb;
  END IF;
  SELECT COALESCE(jsonb_agg(player ORDER BY player->>'player_id'),'[]'::jsonb) INTO player_rows
    FROM jsonb_array_elements(player_input_rows) player WHERE (player->>'player_id')::uuid=ANY(player_ids);
  SELECT COALESCE(jsonb_agg(player ORDER BY player->>'player_id'),'[]'::jsonb) INTO replacement_rows
    FROM jsonb_array_elements(player_input_rows) player WHERE (player->>'player_id')::uuid=ANY(replacement_ids);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(terms) item WHERE item->>'pickId' IS NOT NULL) THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(value)),'[]'::jsonb) INTO pick_values FROM public.get_dynasty_pick_values(league.id) value;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'seasonYear',pick.season_year,'round',pick.round,
    'ownerId',pick.current_owner_id,'originalOwnerId',pick.original_owner_id,'originalTeamName',member.team_name,
    'slot',slot.pick_in_round,
    'valueBands',COALESCE((SELECT jsonb_object_agg(value.tier,CASE WHEN value.tier='mid' AND slot.pick_in_round IS NULL THEN COALESCE(pick.predicted_trade_value,value.trade_value) ELSE value.trade_value END) FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round),CASE WHEN slot.pick_in_round IS NULL AND pick.predicted_trade_value IS NOT NULL THEN jsonb_set(pick.predicted_value_bands,'{mid}',to_jsonb(pick.predicted_trade_value)) ELSE pick.predicted_value_bands END),
    'valueFetchedAt',(SELECT max(value.fetched_at) FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round)) ORDER BY pick.id),'[]'::jsonb) INTO picks
  FROM public.draft_picks pick JOIN public.league_members member ON member.id=pick.original_owner_id
  -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
  LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
  -- The round's bands come from the nearest draft year that has them, as the pricing job reads them
  -- (get_pick_prediction_inputs), so a pick whose stored price was cleared is still valued.
  LEFT JOIN LATERAL (SELECT nearest.draft_year FROM jsonb_to_recordset(pick_values) AS nearest(draft_year integer,round integer)
    WHERE nearest.round=pick.round ORDER BY abs(nearest.draft_year-pick.season_year),nearest.draft_year LIMIT 1) band ON true
  WHERE pick.id IN(SELECT (item->>'pickId')::uuid FROM jsonb_array_elements(terms) item);
  SELECT jsonb_agg(jsonb_build_object('memberId',member.id,'balance',COALESCE(balance.balance,league.faab_starting_budget)) ORDER BY member.id)
    INTO balances FROM public.league_members member LEFT JOIN public.faab_balances balance
    ON balance.member_id=member.id AND balance.league_season_id=season.id WHERE member.league_id=league.id
    AND member.id IN(SELECT (item->>'fromMemberId')::uuid FROM jsonb_array_elements(terms) item);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId',member.id,
    'limits',jsonb_build_object('active',league.roster_size,'ir',league.ir_slots,'taxi',league.taxi_slots),
    'players',COALESCE((SELECT jsonb_agg(jsonb_build_object('playerId',roster.player_id,'location',
      CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END,
      'tradeValue',(SELECT ranking.trade_value FROM public.dynasty_rankings ranking
        WHERE ranking.player_id=roster.player_id AND ranking.source='onenumberhoops.com'
        ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1)) ORDER BY roster.player_id)
      FROM public.roster_players roster WHERE roster.league_season_id=season.id AND roster.member_id=member.id),'[]'::jsonb))
    ORDER BY member.id),'[]'::jsonb) INTO rosters FROM public.league_members member WHERE member.league_id=league.id
    AND member.id IN(SELECT (item->>'fromMemberId')::uuid FROM jsonb_array_elements(terms) item
      UNION SELECT (item->>'toMemberId')::uuid FROM jsonb_array_elements(terms) item);
  SELECT COALESCE(max(candidate.trade_value),0) INTO best_free_agent FROM (
    SELECT DISTINCT ON (ranking.player_id) ranking.player_id,ranking.trade_value
    FROM public.dynasty_rankings ranking JOIN public.players player ON player.id=ranking.player_id
    WHERE ranking.source='onenumberhoops.com' AND player.nba_team IS NOT NULL
      AND NOT ranking.player_id=ANY(player_ids)
      AND NOT EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id
        AND roster.player_id=ranking.player_id)
    ORDER BY ranking.player_id,ranking.fetched_at DESC,ranking.source_rank,ranking.id
  ) candidate WHERE candidate.trade_value BETWEEN 0 AND 1000;
  PERFORM set_config('request.jwt.claim.sub',COALESCE(previous_user,''),true);
  RETURN jsonb_build_object('pickYearConvention','calendar','leagueId',league.id,'seasonId',season.id,'seasonYear',season.season_year,
    'teams',teams,'rosterSize',league.roster_size,'scoringSettings',league.scoring_settings,'faabBudget',league.faab_starting_budget,
    'rosters',rosters,'bestFreeAgentValue',best_free_agent,'terms',terms,'players',player_rows,'replacementPlayers',replacement_rows,'picks',picks,'balances',balances);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_trade_estimate_reanalysis_inputs(p_trade_id uuid,p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  trade public.trades%ROWTYPE; league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE;
  terms jsonb; player_ids uuid[]; replacement_ids uuid[]; players jsonb; replacements jsonb; picks jsonb; pick_values jsonb:='[]'::jsonb;
  rosters jsonb; best_free_agent numeric;
  actor uuid; teams integer; inputs jsonb;
  previous_user text:=current_setting('request.jwt.claim.sub',true);
BEGIN
  SELECT * INTO STRICT trade FROM public.trades WHERE id=p_trade_id;
  IF EXISTS(SELECT 1 FROM public.trade_estimate_history WHERE trade_id=p_trade_id AND formula_version=p_run) THEN RETURN NULL; END IF;
  SELECT * INTO STRICT league FROM public.leagues WHERE id=trade.league_id;
  SELECT * INTO STRICT season FROM public.league_seasons WHERE id=trade.league_season_id;
  SELECT user_id INTO actor FROM public.league_members WHERE id=trade.proposer_member_id;
  SELECT count(*) INTO teams FROM public.league_members WHERE league_id=league.id;
  SELECT private.canonical_trade_estimate_terms(COALESCE(jsonb_agg(jsonb_build_object(
    'fromMemberId',i.from_member_id,'toMemberId',i.to_member_id,'playerId',i.player_id,'pickId',i.pick_id,'faabAmount',i.faab_amount)),'[]'::jsonb))
    INTO terms FROM public.trade_items i WHERE i.trade_id=trade.id;
  SELECT COALESCE(array_agg((item->>'playerId')::uuid),'{}') INTO player_ids
    FROM jsonb_array_elements(terms) item WHERE item->>'playerId' IS NOT NULL;
  SELECT COALESCE(array_agg(candidate.player_id),'{}') INTO replacement_ids FROM (
    SELECT average.player_id FROM private.trade_value_fantasy_averages(league.id,season.season_year) average
    JOIN public.players player ON player.id=average.player_id AND player.nba_team IS NOT NULL
    WHERE NOT EXISTS(SELECT 1 FROM public.roster_players r WHERE r.league_id=league.id AND r.league_season_id=season.id AND r.player_id=average.player_id)
    ORDER BY average.avg_fantasy_points DESC,average.player_id LIMIT 5
  ) candidate;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  players:=private.trade_value_player_inputs(league.id,trade.proposer_member_id,season.season_year,player_ids,100);
  replacements:=private.trade_value_player_inputs(league.id,trade.proposer_member_id,season.season_year,replacement_ids,5);
  -- Picks take the bands quotes and trade cards read (get_dynasty_pick_values), which carry the third-round floor
  -- and extend the source's last year across the league's future pick years.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(terms) item WHERE item->>'pickId' IS NOT NULL) THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(value)),'[]'::jsonb) INTO pick_values FROM public.get_dynasty_pick_values(league.id) value;
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pick.id,'seasonYear',pick.season_year,'round',pick.round,
    'ownerId',pick.current_owner_id,'originalOwnerId',pick.original_owner_id,'originalTeamName',member.team_name,'slot',slot.pick_in_round,
    'valueBands',COALESCE((SELECT jsonb_object_agg(value.tier,CASE WHEN value.tier='mid' AND slot.pick_in_round IS NULL THEN COALESCE(pick.predicted_trade_value,value.trade_value) ELSE value.trade_value END)
      FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round),CASE WHEN slot.pick_in_round IS NULL AND pick.predicted_trade_value IS NOT NULL THEN jsonb_set(pick.predicted_value_bands,'{mid}',to_jsonb(pick.predicted_trade_value)) ELSE pick.predicted_value_bands END),
    'valueFetchedAt',(SELECT max(value.fetched_at) FROM jsonb_to_recordset(pick_values) AS value(draft_year integer,round integer,tier text,trade_value numeric,fetched_at timestamptz)
      WHERE value.draft_year=band.draft_year AND value.round=pick.round)) ORDER BY pick.id),'[]'::jsonb)
    INTO picks FROM public.draft_picks pick JOIN public.league_members member ON member.id=pick.original_owner_id
    -- A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock)
    -- The round's bands come from the nearest draft year that has them, as the pricing job reads them
    -- (get_pick_prediction_inputs), so a pick whose stored price was cleared is still valued.
    LEFT JOIN LATERAL (SELECT nearest.draft_year FROM jsonb_to_recordset(pick_values) AS nearest(draft_year integer,round integer)
      WHERE nearest.round=pick.round ORDER BY abs(nearest.draft_year-pick.season_year),nearest.draft_year LIMIT 1) band ON true
    WHERE pick.id IN(SELECT (item->>'pickId')::uuid FROM jsonb_array_elements(terms) item WHERE item->>'pickId' IS NOT NULL);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('memberId',member.id,
    'limits',jsonb_build_object('active',league.roster_size,'ir',league.ir_slots,'taxi',league.taxi_slots),
    'players',COALESCE((SELECT jsonb_agg(jsonb_build_object('playerId',roster.player_id,'location',
      CASE WHEN roster.is_on_taxi THEN 'taxi' WHEN roster.is_on_ir THEN 'ir' ELSE 'active' END,
      'tradeValue',(SELECT ranking.trade_value FROM public.dynasty_rankings ranking
        WHERE ranking.player_id=roster.player_id AND ranking.source='onenumberhoops.com'
        ORDER BY ranking.fetched_at DESC,ranking.source_rank,ranking.id LIMIT 1)) ORDER BY roster.player_id)
      FROM (
        SELECT roster.player_id,roster.is_on_ir,roster.is_on_taxi,CASE WHEN trade.status='completed' AND item.player_id IS NOT NULL
          THEN item.from_member_id ELSE roster.member_id END AS member_id
        FROM public.roster_players roster LEFT JOIN public.trade_items item ON item.trade_id=trade.id AND item.player_id=roster.player_id
        WHERE roster.league_season_id=season.id
        UNION ALL SELECT item.player_id,false,false,item.from_member_id FROM public.trade_items item
        WHERE item.trade_id=trade.id AND item.player_id IS NOT NULL AND NOT EXISTS(
          SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id AND roster.player_id=item.player_id)
      ) roster WHERE roster.member_id=member.id),'[]'::jsonb))
    ORDER BY member.id),'[]'::jsonb) INTO rosters FROM public.league_members member WHERE member.league_id=league.id
    AND member.id IN(SELECT (item->>'fromMemberId')::uuid FROM jsonb_array_elements(terms) item
      UNION SELECT (item->>'toMemberId')::uuid FROM jsonb_array_elements(terms) item);
  SELECT COALESCE(max(candidate.trade_value),0) INTO best_free_agent FROM (
    SELECT DISTINCT ON (ranking.player_id) ranking.player_id,ranking.trade_value
    FROM public.dynasty_rankings ranking JOIN public.players player ON player.id=ranking.player_id
    WHERE ranking.source='onenumberhoops.com' AND player.nba_team IS NOT NULL
      AND NOT ranking.player_id=ANY(player_ids)
      AND NOT EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id
        AND roster.player_id=ranking.player_id)
    ORDER BY ranking.player_id,ranking.fetched_at DESC,ranking.source_rank,ranking.id
  ) candidate WHERE candidate.trade_value BETWEEN 0 AND 1000;
  PERFORM set_config('request.jwt.claim.sub',COALESCE(previous_user,''),true);
  inputs:=jsonb_build_object('pickYearConvention','calendar','leagueId',league.id,'seasonId',season.id,'seasonYear',season.season_year,'teams',teams,
    'rosterSize',league.roster_size,'scoringSettings',league.scoring_settings,'faabBudget',league.faab_starting_budget,
    'rosters',rosters,'bestFreeAgentValue',best_free_agent,'terms',terms,'players',players,'replacementPlayers',replacements,'picks',picks,'revaluationTradeId',trade.id);
  inputs:=inputs||jsonb_build_object('playerDestinations',(
    SELECT COALESCE(jsonb_object_agg(item.player_id::text,CASE WHEN item.to_taxi THEN 'taxi' WHEN item.to_ir THEN 'ir' ELSE
      CASE WHEN EXISTS(SELECT 1 FROM public.roster_players roster WHERE roster.league_season_id=season.id
        AND roster.player_id=item.player_id AND roster.is_on_taxi) THEN 'taxi' ELSE 'active' END END),'{}'::jsonb)
    FROM public.trade_items item WHERE item.trade_id=p_trade_id AND item.player_id IS NOT NULL));
  RETURN inputs||jsonb_build_object('inputVersion',md5(inputs::text),'observedAt',now());
END;
$$;

COMMIT;
