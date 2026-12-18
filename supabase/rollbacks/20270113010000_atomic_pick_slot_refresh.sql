-- Apply only after rolling the api function back to its previous two-save workers.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';
DROP FUNCTION IF EXISTS public.save_pick_slot_refresh(uuid,boolean,jsonb,jsonb,text,timestamptz,text,text,bigint);
DELETE FROM private.retention_status WHERE relation_name='private.pick_slot_refresh_marks';
DELETE FROM private.retention_rules WHERE relation_name='private.pick_slot_refresh_marks';
DROP TABLE IF EXISTS private.pick_slot_refresh_marks;
DROP FUNCTION IF EXISTS private.pick_pricing_inputs(uuid);
DROP FUNCTION IF EXISTS private.pick_refresh_membership(uuid);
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

CREATE OR REPLACE FUNCTION private.broadcast_live_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE current_row jsonb:='{}'; previous_row jsonb:='{}'; payload jsonb; target text; targets text[]:=ARRAY[]::text[];
  row_data jsonb; league_id uuid; draft_id uuid; new_data jsonb:='{}'; old_data jsonb:='{}'; headers jsonb;
BEGIN
  IF TG_OP<>'DELETE' THEN current_row:=to_jsonb(NEW); END IF;
  IF TG_OP<>'INSERT' THEN previous_row:=to_jsonb(OLD); END IF;
  IF TG_TABLE_NAME='matchup_forecasts' AND TG_OP='UPDATE'
    AND current_row->'forecast' IS NOT DISTINCT FROM previous_row->'forecast'
    AND current_row->'matchup_id' IS NOT DISTINCT FROM previous_row->'matchup_id'
    AND current_row->'league_id' IS NOT DISTINCT FROM previous_row->'league_id' THEN RETURN NULL; END IF;
  headers:=COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb);
  IF TG_TABLE_NAME='league_change_hints' AND auth.role()='service_role'
    AND headers->>'x-pancake-public-checkpoint'='true'
    AND current_setting('pancake.official_broadcast',true) IS DISTINCT FROM 'true'
    AND EXISTS(SELECT 1 FROM public.live_poll_leases WHERE lock_key=779001
      AND holder_id::text=headers->>'x-pancake-live-holder' AND expires_at>clock_timestamp())
    AND (current_row->>'topic' IN ('score','stat','game','player_stats') OR current_row->>'topic'='version'
      AND jsonb_array_length(COALESCE(current_row->'details'->0->'scope'->'tables','[]'::jsonb))>0
      AND current_row->'details'->0->'scope'->'tables' <@ '["matchups","matchup_totals","nba_games","player_game_stats"]'::jsonb) THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME='league_change_hints' THEN
    new_data:=current_row;
    IF TG_OP='DELETE' THEN old_data:=previous_row; END IF;
  ELSIF TG_TABLE_NAME='roster_players' THEN
    new_data:=jsonb_strip_nulls(jsonb_build_object('member_id',current_row->'member_id'));
    old_data:=jsonb_strip_nulls(jsonb_build_object('member_id',previous_row->'member_id'));
  ELSIF TG_TABLE_NAME='matchup_forecasts' THEN
    new_data:=jsonb_strip_nulls(jsonb_build_object('matchup_id',current_row->'matchup_id'));
    old_data:=jsonb_strip_nulls(jsonb_build_object('matchup_id',previous_row->'matchup_id'));
  END IF;
  payload:=jsonb_build_object('schema','public','table',TG_TABLE_NAME,'eventType',TG_OP,
    'commit_timestamp',clock_timestamp(),'new',new_data,'old',old_data,'errors','[]'::jsonb);
  FOREACH row_data IN ARRAY ARRAY[current_row,previous_row] LOOP
    IF row_data='{}'::jsonb THEN CONTINUE; END IF;
    IF TG_TABLE_NAME='waiver_claims' THEN
      targets:=array_append(targets,'l1:member:'||(row_data->>'member_id'));
      CONTINUE;
    END IF;
    league_id:=NULL; draft_id:=NULL;
    IF TG_TABLE_NAME='leagues' THEN league_id:=(row_data->>'id')::uuid;
    ELSE league_id:=(row_data->>'league_id')::uuid; END IF;
    IF TG_TABLE_NAME='drafts' THEN draft_id:=(row_data->>'id')::uuid;
    ELSIF TG_TABLE_NAME IN ('draft_budgets','nominations','snake_draft_picks') THEN draft_id:=(row_data->>'draft_id')::uuid; END IF;
    IF draft_id IS NOT NULL THEN
      targets:=array_append(targets,'l1:draft:'||draft_id::text);
      IF league_id IS NULL THEN SELECT draft.league_id INTO league_id FROM public.drafts draft WHERE draft.id=draft_id; END IF;
    END IF;
    IF league_id IS NOT NULL THEN targets:=array_append(targets,'l1:league:'||league_id::text); END IF;
    IF TG_TABLE_NAME='league_members' THEN targets:=array_append(targets,'l1:user:'||(row_data->>'user_id')); END IF;
  END LOOP;
  FOR target IN SELECT DISTINCT value FROM unnest(targets) value WHERE value IS NOT NULL ORDER BY value LOOP
    IF TG_TABLE_NAME='league_change_hints' THEN
      row_data:=CASE WHEN TG_OP='DELETE' THEN previous_row ELSE current_row END;
      IF target='l1:league:'||(row_data->>'league_id') THEN row_data:=row_data-'league_id'; END IF;
      INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
        VALUES(pg_current_xact_id(),target,jsonb_build_array(jsonb_build_object('event',TG_OP,
          'row',row_data)))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
    ELSIF target LIKE 'l1:league:%' AND TG_TABLE_NAME NOT IN ('leagues','league_members') THEN
      INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
        VALUES(pg_current_xact_id(),target,jsonb_build_array(jsonb_build_object('payload',payload)))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
    ELSE
      PERFORM realtime.send(payload,'change',target,true);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

COMMIT;
