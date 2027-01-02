BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.queue_changed_matchup_forecasts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target_league uuid; target_matchup uuid; target_player uuid; affected jsonb;
  today date:=(now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  IF TG_TABLE_NAME='matchups' THEN
    IF TG_OP='UPDATE' AND (NEW.week_number,NEW.end_week_number,NEW.home_member_id,NEW.away_member_id,
      NEW.is_finalized,NEW.is_voided,NEW.home_points,NEW.away_points) IS NOT DISTINCT FROM
      (OLD.week_number,OLD.end_week_number,OLD.home_member_id,OLD.away_member_id,
      OLD.is_finalized,OLD.is_voided,OLD.home_points,OLD.away_points) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.is_finalized AND
      (NEW.is_finalized,NEW.home_points,NEW.away_points) IS DISTINCT FROM (OLD.is_finalized,OLD.home_points,OLD.away_points) THEN
      UPDATE private.matchup_forecast_queue SET finalized=false WHERE matchup_id=NEW.id AND finalized;
    END IF;
    IF TG_OP='INSERT' OR NEW.is_finalized OR NEW.week_number IS DISTINCT FROM OLD.week_number
      OR NEW.end_week_number IS DISTINCT FROM OLD.end_week_number OR NEW.is_voided IS DISTINCT FROM OLD.is_voided THEN
      PERFORM private.queue_matchup_forecasts(NEW.league_id,NEW.id);
      RETURN NEW;
    END IF;
    target_league:=NEW.league_id;
    target_matchup:=NEW.id;
  ELSIF TG_TABLE_NAME='lineup_optimizer_settings' THEN
    -- A refill updates its checkpoint while the forecast worker may be publishing. Only a
    -- change in automatic membership can invalidate that claim, not the refill timestamp.
    IF TG_OP='UPDATE' AND (OLD.league_season_id,OLD.member_id,OLD.enabled)
      IS NOT DISTINCT FROM (NEW.league_season_id,NEW.member_id,NEW.enabled) THEN RETURN NEW; END IF;
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id WHEN TG_OP='INSERT' OR OLD.league_id=NEW.league_id THEN NEW.league_id END;
    affected:=jsonb_build_array(
      CASE WHEN OLD.enabled THEN jsonb_build_object('season_id',OLD.league_season_id,'member_id',OLD.member_id) END,
      CASE WHEN NEW.enabled THEN jsonb_build_object('season_id',NEW.league_season_id,'member_id',NEW.member_id) END);
  ELSIF TG_TABLE_NAME='lineup_player_pins' THEN
    -- Saving a pin need not change a slot. Fence prior claims before the optimizer runs.
    IF GREATEST(OLD.game_date,NEW.game_date)<today OR (TG_OP='UPDATE' AND OLD IS NOT DISTINCT FROM NEW) THEN RETURN NEW; END IF;
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id WHEN TG_OP='INSERT' OR OLD.league_id=NEW.league_id THEN NEW.league_id END;
    affected:=jsonb_build_array(
      CASE WHEN OLD.game_date>=today THEN jsonb_build_object('season_id',OLD.league_season_id,'member_id',OLD.member_id,'date',OLD.game_date) END,
      CASE WHEN NEW.game_date>=today THEN jsonb_build_object('season_id',NEW.league_season_id,'member_id',NEW.member_id,'date',NEW.game_date) END);
  ELSIF TG_TABLE_NAME='lineup_slot_templates' THEN
    target_league:=CASE WHEN TG_OP='DELETE' THEN OLD.league_id ELSE NEW.league_id END;
  ELSIF TG_TABLE_NAME='players' THEN
    target_player:=NEW.id;
  ELSIF NEW.topic IN ('lineup','roster') THEN
    target_league:=NEW.league_id;
    affected:=NEW.scopes;
  ELSIF NEW.topic='inventory' AND (NEW.details IS NULL OR NEW.details @> '[{"resource":"season"}]'::jsonb)
    OR NEW.topic='version' AND NEW.details->0->'scope'->'topics' ? 'trade'
      AND NEW.details->0->'scope'->'tables' ?| ARRAY['weekly_lineups','roster_players'] THEN
    -- Only deferred trade publication omits the scoped lineup and roster hints above.
    target_league:=NEW.league_id;
  ELSE
    -- Score changes already carry the exact matchup above; a second league walk would duplicate them.
    RETURN NEW;
  END IF;

  -- Even a no-op ON CONFLICT update locks the row. A player update must not hold the
  -- request live scoring writes, and either transaction can still roll back independently.
  INSERT INTO private.forecast_refresh_requests AS request(scope,league_id,matchup_id,available_at)
  SELECT CASE WHEN target_player IS NULL THEN 'matchup:' ELSE 'availability:' END||m.id,m.league_id,m.id,now()
  FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
  JOIN public.leagues l ON l.id=m.league_id AND l.deleted_at IS NULL
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE NOT m.is_voided AND NOT m.is_finalized AND w.week_start<=today AND e.week_end>=today-1
    AND (target_league IS NULL OR m.league_id=target_league)
    AND (target_matchup IS NULL OR m.id=target_matchup)
    AND (target_player IS NULL OR EXISTS(SELECT 1 FROM public.roster_players r WHERE r.player_id=target_player
      AND r.league_season_id=s.id AND r.member_id IN(m.home_member_id,m.away_member_id)))
    AND (affected IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(affected) hint
      WHERE hint->>'season_id'=s.id::text AND hint->>'member_id' IN(m.home_member_id::text,m.away_member_id::text)
        -- A correction may remove the last live start; check the date even if none remain.
        AND (hint->>'date' IS NULL OR (hint->>'date')::date BETWEEN GREATEST(w.week_start,today-1) AND e.week_end)))
  ORDER BY m.id
  ON CONFLICT(scope) DO UPDATE SET revision=request.revision+1,available_at=now()
    WHERE request.available_at>now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.matchup_forecast_refresh_pending(p_matchup_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.matchups matchup JOIN private.forecast_refresh_requests requested
    ON requested.scope IN('all','league:'||matchup.league_id,'matchup:'||matchup.id,'availability:'||matchup.id)
    WHERE matchup.id=p_matchup_id AND requested.available_at<=now());
$$;

CREATE OR REPLACE FUNCTION private.complete_forecast_input_chunk()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE candidate private.forecast_refresh_requests%ROWTYPE; requested private.forecast_refresh_requests%ROWTYPE; matchup uuid; due timestamptz; processed integer:=0; input_revision bigint;
BEGIN
  SELECT matchup_id INTO matchup FROM private.matchup_forecast_expiries WHERE available_at<=now()
    ORDER BY available_at,matchup_id LIMIT 1;
  IF FOUND THEN
    PERFORM 1 FROM public.matchups WHERE id=matchup FOR KEY SHARE;
    IF FOUND THEN PERFORM private.queue_matchup_forecasts(NULL,matchup); END IF;
    DELETE FROM private.matchup_forecast_expiries WHERE matchup_id=matchup AND available_at<=now();
    RETURN jsonb_build_object('processed',0,'remaining',true);
  END IF;
  -- A roster write locks its league before that league's request row. A second update of a request row in one
  -- transaction re-checks its league key, so this locks the league first as well, and leaves a league a write holds.
  FOR candidate IN SELECT * FROM private.forecast_refresh_requests WHERE available_at<=now() ORDER BY available_at,scope LOOP
    IF candidate.league_id IS NOT NULL THEN
      PERFORM 1 FROM public.leagues WHERE id=candidate.league_id FOR KEY SHARE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
    END IF;
    SELECT * INTO requested FROM private.forecast_refresh_requests
      WHERE scope=candidate.scope AND available_at<=now() FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    IF candidate.scope='availability:'||candidate.matchup_id THEN
      -- Fold the one-shot signal into the regular deadline before reading inputs. Leave
      -- it pending if a scorer or another chunk owns that deadline, even if it is parked.
      SELECT * INTO requested FROM private.forecast_refresh_requests
        WHERE scope='matchup:'||candidate.matchup_id FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN
        INSERT INTO private.forecast_refresh_requests(scope,league_id,matchup_id)
          SELECT 'matchup:'||candidate.matchup_id,candidate.league_id,candidate.matchup_id
          WHERE NOT EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE scope='matchup:'||candidate.matchup_id)
          ON CONFLICT DO NOTHING RETURNING * INTO requested;
        CONTINUE WHEN NOT FOUND;
      END IF;
      DELETE FROM private.forecast_refresh_requests WHERE scope=candidate.scope;
    END IF;
    EXIT;
  END LOOP;
  IF requested.scope IS NULL THEN RETURN jsonb_build_object('processed',0,'remaining',false); END IF;
  IF requested.matchup_id IS NOT NULL THEN
    matchup:=requested.matchup_id;
  ELSE
    SELECT item.id INTO matchup FROM public.matchups item
    JOIN public.league_seasons season ON season.id=item.league_season_id AND season.is_current
    JOIN public.leagues league ON league.id=item.league_id AND league.deleted_at IS NULL
    JOIN public.season_weeks first_week ON first_week.season_year=season.season_year AND first_week.week_number=item.week_number
    JOIN public.season_weeks last_week ON last_week.season_year=season.season_year AND last_week.week_number=COALESCE(item.end_week_number,item.week_number)
    WHERE NOT item.is_voided AND (requested.league_id IS NULL OR item.league_id=requested.league_id)
      AND (requested.after_matchup_id IS NULL OR item.id>requested.after_matchup_id)
      AND last_week.week_end>=(now() AT TIME ZONE 'America/New_York')::date-1
      AND first_week.week_start<=(now() AT TIME ZONE 'America/New_York')::date+14
    ORDER BY item.id LIMIT 1;
  END IF;
  IF matchup IS NULL THEN
    DELETE FROM private.forecast_refresh_requests WHERE scope=requested.scope;
  ELSE
    SELECT current.revision INTO input_revision FROM private.forecast_refresh_requests current WHERE scope='matchup:'||matchup;
    due:=private.refresh_matchup_forecast_input(matchup);
    processed:=1;
    IF requested.matchup_id IS NOT NULL THEN
      IF due IS NULL THEN DELETE FROM private.forecast_refresh_requests WHERE scope=requested.scope;
      ELSE UPDATE private.forecast_refresh_requests SET available_at=due,after_matchup_id=NULL WHERE scope=requested.scope;
      END IF;
    ELSE
      UPDATE private.forecast_refresh_requests SET after_matchup_id=matchup WHERE scope=requested.scope;
      IF due IS NOT NULL THEN
        IF input_revision IS NOT NULL THEN
          -- An event leaves the revision of an already due request alone, so parking one here could hide newer
          -- inputs. Its own pass locks it first. A long turn's now() would miss a request that came due since.
          UPDATE private.forecast_refresh_requests SET available_at=due,after_matchup_id=NULL
            WHERE scope='matchup:'||matchup AND revision=input_revision AND available_at>clock_timestamp();
        ELSE
          INSERT INTO private.forecast_refresh_requests(scope,matchup_id,available_at)
            VALUES('matchup:'||matchup,matchup,due) ON CONFLICT DO NOTHING;
        END IF;
      END IF;
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=now()
    AND (SELECT due_at FROM private.matchup_forecast_schedule schedule WHERE schedule.matchup_id=private.matchup_forecast_queue.matchup_id)<=now()
    AND NOT private.matchup_forecast_refresh_pending(matchup_id)
    AND (claimed_at IS NULL OR claimed_at<now()-interval '3 minutes')) THEN
    PERFORM private.work_enqueue('matchup-forecasts',date_trunc('minute',now())::text,now());
  END IF;
  RETURN jsonb_build_object('processed',processed,'remaining',EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=now())
    OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=now()));
END;
$$;

CREATE OR REPLACE FUNCTION public.view_home(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = force_generic_plan AS $$
DECLARE context jsonb; matchup public.matchups%ROWTYPE; opponent uuid; subject uuid; selected date;
  requested_week integer := (p_params->>'weekNumber')::integer;
  is_compact boolean := (p_params->>'compact' = 'true');
  v_season_id uuid; v_season_year integer; v_week_number integer; v_is_current boolean;
  mine jsonb; theirs jsonb; records jsonb; matchup_data jsonb; league_matchups jsonb; announcements jsonb;
  league_today date; league_week integer; basis jsonb; forecast_data jsonb;
  week_days jsonb; games_data jsonb; started_teams jsonb; team_matchups jsonb; live_stats jsonb;
  all_player_ids uuid[]; bench_slots integer;
  payload jsonb; live_games jsonb; home_tags jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  context := context || jsonb_build_object('version',COALESCE((SELECT version FROM public.league_versions WHERE league_id=p_league_id),0)::text);
  v_season_id := (context->>'seasonId')::uuid;
  v_season_year := (context->>'seasonYear')::integer;
  v_is_current := COALESCE((context->'season'->>'is_current')::boolean, false);
  league_today := (context->>'today')::date;
  league_week := (context->>'weekNumber')::integer;
  p_params := p_params || jsonb_build_object('weekNumber', context->'weekNumber');
  IF p_params->>'matchupId' IS NOT NULL THEN
    SELECT * INTO matchup FROM public.matchups WHERE id=(p_params->>'matchupId')::uuid
      AND league_id=p_league_id AND league_season_id=v_season_id AND NOT is_voided;
    IF NOT FOUND THEN RAISE EXCEPTION 'This matchup is not available.' USING ERRCODE='42501'; END IF;
    SELECT week_number INTO league_week FROM public.season_weeks
      WHERE season_year=v_season_year
        AND COALESCE((p_params->>'date')::date,league_today) BETWEEN week_start AND week_end
        AND week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number);
    context := context || jsonb_build_object('weekNumber',COALESCE(requested_week,league_week,matchup.week_number));
    p_params := p_params || jsonb_build_object('weekNumber',context->'weekNumber');
  ELSE
    SELECT * INTO matchup FROM public.matchups WHERE league_id = p_league_id AND league_season_id = v_season_id
    AND NOT is_voided AND p_member_id IN (home_member_id, away_member_id) AND week_number <= (context->>'weekNumber')::integer
    AND COALESCE(end_week_number, week_number) >= (context->>'weekNumber')::integer
    AND v_is_current ORDER BY week_number DESC, id LIMIT 1;
  END IF;
  v_week_number := COALESCE((context->>'weekNumber')::integer, 1);
  IF p_params->>'section'='forecast' THEN
    SELECT cached.forecast||jsonb_build_object('matchupId',cached.matchup_id,'calculatedAt',cached.calculated_at,
      'inputRevision',cached.input_revision,'validUntil',cached.valid_until,
      'stale',COALESCE(queued.dirty,false) OR cached.valid_until<=now() OR private.matchup_forecast_refresh_pending(matchup.id))
    INTO forecast_data FROM public.matchup_forecasts cached
    LEFT JOIN private.matchup_forecast_queue queued ON queued.matchup_id=cached.matchup_id
    WHERE cached.matchup_id=matchup.id;
    RETURN jsonb_build_object('section','forecast','context',jsonb_build_object('leagueId',p_league_id,
      'seasonId',context->'seasonId','version',context->'version'),'matchup',jsonb_build_object('id',matchup.id),
      'forecast',private.compact_home_forecast(forecast_data));
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(row)), '[]') INTO announcements FROM (
    SELECT * FROM (
      SELECT * FROM public.league_announcements WHERE league_id = p_league_id ORDER BY published_at DESC, id DESC LIMIT 50
    ) item
    WHERE item.author_member_id IS DISTINCT FROM p_member_id AND item.published_at >= now() - interval '14 days'
    LIMIT 5
  ) row;
  IF matchup.id IS NULL THEN RETURN jsonb_build_object('context', context, 'matchup', NULL, 'weekDays', '[]'::jsonb,
    'leagueMatchups', '[]'::jsonb, 'myLineup', NULL, 'oppLineup', NULL, 'forecast', NULL, 'announcements', announcements,
    'todaysGames', '[]'::jsonb, 'liveStats', '{}'::jsonb, 'startedTeams', '[]'::jsonb, 'teamMatchups', '{}'::jsonb,
    'selectedDate', COALESCE(p_params->>'date', context->>'today')); END IF;
  subject := CASE WHEN p_member_id IN (matchup.home_member_id,matchup.away_member_id) THEN p_member_id ELSE matchup.home_member_id END;
  opponent := CASE WHEN matchup.home_member_id = subject THEN matchup.away_member_id ELSE matchup.home_member_id END;
  selected := COALESCE((p_params->>'date')::date, league_today);
  SELECT GREATEST(LEAST(selected, week_end), CASE WHEN week_number = 1 THEN date_trunc('week', week_start::timestamp)::date ELSE week_start END)
    INTO selected FROM public.season_weeks WHERE season_year = v_season_year AND week_number = v_week_number;

  SELECT COALESCE((SELECT slot_count FROM public.lineup_slot_templates WHERE league_id = p_league_id AND slot_type = 'BE'), 0) INTO bench_slots;

  WITH target_members AS (
    SELECT subject AS member_id, true AS is_mine
    UNION ALL
    SELECT opponent AS member_id, false AS is_mine
  ), assignments AS MATERIALIZED (
    SELECT member_id, player_id, slot_type FROM public.weekly_lineups
    WHERE league_id = p_league_id AND league_season_id = v_season_id AND game_date = selected
      AND member_id IN (subject, opponent)
  ), roster AS MATERIALIZED (
    SELECT * FROM public.roster_players
    WHERE league_id = p_league_id AND league_season_id = v_season_id
      AND member_id IN (subject, opponent)
  ), needed_players AS MATERIALIZED (
    SELECT member_id, player_id FROM roster
    UNION
    SELECT member_id, player_id FROM assignments
  ), pins AS MATERIALIZED (
    SELECT member_id, player_id, pin FROM public.lineup_player_pins
    WHERE league_id = p_league_id AND league_season_id = v_season_id
      AND member_id IN (subject, opponent) AND game_date = league_today
  ), players AS MATERIALIZED (
    SELECT np.member_id, p.id, r.is_on_ir, r.is_on_taxi, r.id AS roster_id,
      CASE WHEN is_compact THEN
        jsonb_build_array(COALESCE(r.id::text, ''), p.id, COALESCE(p.display_name, ''), p.position,
          CASE WHEN cardinality(p.eligible_positions) > 0 THEN to_jsonb(p.eligible_positions)
            WHEN p.position IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.position) END,
          p.nba_team, p.years_exp, p.career_regular_season_games, p.injury_status,
          p.nba_id, p.espn_id, '[]'::jsonb, pin.pin)
      ELSE
        jsonb_build_object('rosterPlayerId', COALESCE(r.id::text, ''),
          'assetLocks', '[]'::jsonb, 'playerId', p.id, 'displayName', COALESCE(p.display_name, ''), 'position', p.position,
          'eligiblePositions', CASE WHEN cardinality(p.eligible_positions) > 0 THEN to_jsonb(p.eligible_positions)
            WHEN p.position IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.position) END,
          'nbaTeam', p.nba_team, 'yearsExp', p.years_exp, 'careerGames', p.career_regular_season_games,
          'lineupPin', pin.pin, 'injuryStatus', p.injury_status, 'nbaId', p.nba_id, 'espnId', p.espn_id)
      END AS data
    FROM needed_players np
    JOIN public.players p ON p.id = np.player_id
    LEFT JOIN roster r ON r.member_id = np.member_id AND r.player_id = p.id
    LEFT JOIN pins pin ON pin.member_id = np.member_id AND pin.player_id = p.id
  ), placed AS MATERIALIZED (
    SELECT a.member_id, a.player_id, a.slot_type,
      row_number() OVER (PARTITION BY a.member_id, a.slot_type ORDER BY a.player_id) AS slot_number
    FROM assignments a LEFT JOIN roster r ON r.member_id = a.member_id AND r.player_id = a.player_id
    WHERE a.slot_type NOT IN ('BE', 'IR') AND (selected <= league_today OR NOT COALESCE(r.is_on_ir OR r.is_on_taxi, false))
  ), templates AS MATERIALIZED (
    SELECT t.slot_type, sequence.number
    FROM public.lineup_slot_templates t
    CROSS JOIN LATERAL generate_series(1, t.slot_count) sequence(number)
    WHERE t.league_id = p_league_id AND t.slot_type NOT IN ('BE', 'IR')
  ), occupied AS MATERIALIZED (
    SELECT tm.member_id, t.slot_type, t.number, player.data, player.id
    FROM target_members tm
    CROSS JOIN templates t
    LEFT JOIN placed a ON a.member_id = tm.member_id AND a.slot_type = t.slot_type AND a.slot_number = t.number
    LEFT JOIN players player ON player.member_id = tm.member_id AND player.id = a.player_id
  ), by_member AS (
    SELECT tm.member_id,
      COALESCE((SELECT jsonb_agg(
        CASE WHEN is_compact THEN jsonb_build_array(o.slot_type, COALESCE(o.data, 'null'::jsonb))
          ELSE jsonb_build_object('slotType', o.slot_type, 'player', o.data) END
        ORDER BY o.slot_type, o.number) FROM occupied o WHERE o.member_id = tm.member_id), '[]'::jsonb) AS starters,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.roster_id IS NOT NULL AND NOT p.is_on_ir AND NOT p.is_on_taxi
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)
          AND NOT (selected < league_today AND EXISTS (SELECT 1 FROM public.roster_transactions transaction
            WHERE transaction.member_id = tm.member_id AND transaction.league_id = p_league_id AND transaction.league_season_id = v_season_id
              AND transaction.player_id = p.id AND transaction.transaction_type IN ('fa_add', 'waiver_add', 'trade_in', 'draft_won', 'carry_over')
              AND transaction.occurred_at > ((selected + 1)::timestamp AT TIME ZONE 'America/New_York') - interval '1 millisecond'))), '[]'::jsonb) AS bench,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.is_on_ir
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)), '[]'::jsonb) AS ir,
      COALESCE((SELECT jsonb_agg(p.data ORDER BY p.id) FROM players p
        WHERE p.member_id = tm.member_id AND p.is_on_taxi
          AND NOT EXISTS (SELECT 1 FROM occupied o WHERE o.member_id = tm.member_id AND o.id = p.id)), '[]'::jsonb) AS taxi
    FROM target_members tm
  )
  SELECT
    (SELECT CASE WHEN is_compact THEN jsonb_build_object('starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots)
      ELSE jsonb_build_object('lockedAssets', '[]'::jsonb, 'starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots) END
      FROM by_member bm WHERE bm.member_id = subject),
    (SELECT CASE WHEN is_compact THEN jsonb_build_object('starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots)
      ELSE jsonb_build_object('lockedAssets', '[]'::jsonb, 'starters', bm.starters, 'bench', bm.bench, 'ir', bm.ir, 'taxi', bm.taxi, 'benchSlots', bench_slots) END
      FROM by_member bm WHERE bm.member_id = opponent),
    COALESCE((SELECT array_agg(DISTINCT player_id) FROM needed_players), ARRAY[]::uuid[])
  INTO mine, theirs, all_player_ids;

  WITH dates AS MATERIALIZED (
    SELECT generate_series(CASE WHEN week.week_number = 1 THEN date_trunc('week', week.week_start::timestamp)::date ELSE week.week_start END,
      week.week_end, interval '1 day')::date AS day FROM public.season_weeks week
      WHERE week.season_year = v_season_year AND week.week_number = v_week_number
    UNION
    SELECT DISTINCT game.game_date FROM public.nba_games game
      WHERE game.season_year = v_season_year AND game.week_number = v_week_number
        AND NOT EXISTS (SELECT 1 FROM public.season_weeks week WHERE week.season_year = v_season_year AND week.week_number = v_week_number)
  ), week_games AS MATERIALIZED (
    SELECT g.id, g.game_date, g.home_team, g.away_team
    FROM public.nba_games g
    WHERE g.season_year = v_season_year AND g.game_date IN (SELECT day FROM dates)
  ), slate AS MATERIALIZED (
    SELECT id, nba_game_id, home_team, away_team, home_score, away_score, status, game_status_text, game_date, game_time, started_at,
      live_scoreboard_elapsed_seconds, live_stats_elapsed_seconds
    FROM public.nba_games WHERE game_date = selected
  ), slate_started AS MATERIALIZED (
    SELECT id, home_team, away_team,
      CASE
        WHEN private.lineup_game_available(status, game_status_text) THEN
          status IN ('InProgress','Final') OR game_time <= now() OR started_at <= now()
        ELSE
          -- Keep games suspended after play began locked so recorded fantasy points stay protected.
          status = 'Final'
          OR COALESCE(home_score, 0) > 0
          OR COALESCE(away_score, 0) > 0
          OR COALESCE(live_scoreboard_elapsed_seconds, 0) > 0
          OR COALESCE(live_stats_elapsed_seconds, 0) > 0
          OR EXISTS (
            SELECT 1 FROM public.player_game_stats stat
            WHERE stat.game_id = slate.id AND NOT stat.did_not_play
          )
      END AS started
    FROM slate
  ), teams AS (
    SELECT id, home_team AS team, away_team AS opp_team, true AS home, started FROM slate_started
    UNION ALL SELECT id, away_team, home_team, false, started FROM slate_started
  )
  SELECT
    COALESCE((SELECT jsonb_agg(jsonb_build_object('date', day, 'dayLabel', substring('SMTWTFS', extract(dow FROM day)::integer + 1, 1),
      'dateNum', extract(day FROM day), 'isToday', day = league_today,
      'hasGames', EXISTS (SELECT 1 FROM week_games g WHERE g.game_date = day),
      'playingTeams', COALESCE((SELECT jsonb_agg(team ORDER BY game_id, side) FROM (
        SELECT g.id AS game_id, 0 AS side, g.home_team AS team FROM week_games g WHERE g.game_date = day
        UNION ALL SELECT g.id, 1, g.away_team FROM week_games g WHERE g.game_date = day
      ) t), '[]')) ORDER BY day) FROM dates), '[]'),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'nba_game_id', nba_game_id, 'home_team', home_team,
      'away_team', away_team, 'home_score', home_score, 'away_score', away_score, 'status', status,
      'game_status_text', game_status_text, 'game_date', game_date, 'game_time', game_time)
      || CASE WHEN status='InProgress' THEN COALESCE((
        SELECT jsonb_build_object('liveFeed',jsonb_build_object(
          'clockAt',floor(extract(epoch FROM feed.scoreboard_updated_at)*1000),
          'statsAt',floor(extract(epoch FROM feed.stats_updated_at)*1000),'source',feed.stats_source,
          'players',ARRAY(SELECT player FROM unnest(feed.stats_player_ids) player WHERE player=ANY(all_player_ids)),
          'onCourt',ARRAY(SELECT player FROM unnest(feed.on_court_player_ids) player WHERE player=ANY(all_player_ids))))
        FROM private.live_feed_state feed WHERE feed.game_id=slate.id
      ),'{}'::jsonb) ELSE '{}'::jsonb END ORDER BY game_time, id) FROM slate WHERE nba_game_id LIKE '002%'), '[]'),
    COALESCE((SELECT jsonb_agg(DISTINCT team) FILTER (WHERE started AND team IS NOT NULL) FROM teams), '[]'),
    COALESCE((SELECT jsonb_object_agg(team, jsonb_build_object('opponent', opp_team, 'isHome', home) ORDER BY id) FILTER (WHERE team IS NOT NULL AND opp_team IS NOT NULL) FROM teams), '{}')
  INTO week_days, games_data, started_teams, team_matchups;

  IF cardinality(all_player_ids) = 0 THEN
    live_stats := '{}'::jsonb;
  ELSIF is_compact THEN
    SELECT COALESCE(jsonb_object_agg(stat.player_id::text, jsonb_build_array(
      COALESCE(stat.points, 0), COALESCE(stat.rebounds, 0), COALESCE(stat.assists, 0), COALESCE(stat.steals, 0),
      COALESCE(stat.blocks, 0), stat.turnovers, COALESCE(stat.three_pointers_made, 0),
      COALESCE(stat.field_goals_made, 0), COALESCE(stat.field_goals_attempted, 0),
      COALESCE(stat.free_throws_made, 0), COALESCE(stat.free_throws_attempted, 0),
      COALESCE(stat.personal_fouls, 0), COALESCE(stat.double_double, false),
      COALESCE(stat.triple_double, false), stat.minutes_played, COALESCE(stat.did_not_play, false)) ORDER BY stat.id), '{}'::jsonb)
    INTO live_stats FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id AND game.nba_game_id LIKE '002%'
    WHERE stat.game_date = selected AND stat.player_id = ANY(all_player_ids);
  ELSE
    SELECT COALESCE(jsonb_object_agg(stat.player_id::text, jsonb_build_object('points', COALESCE(stat.points, 0),
      'rebounds', COALESCE(stat.rebounds, 0), 'assists', COALESCE(stat.assists, 0), 'steals', COALESCE(stat.steals, 0),
      'blocks', COALESCE(stat.blocks, 0), 'turnovers', stat.turnovers, 'threeMade', COALESCE(stat.three_pointers_made, 0),
      'fgMade', COALESCE(stat.field_goals_made, 0), 'fgAttempted', COALESCE(stat.field_goals_attempted, 0),
      'ftMade', COALESCE(stat.free_throws_made, 0), 'ftAttempted', COALESCE(stat.free_throws_attempted, 0),
      'fouls', COALESCE(stat.personal_fouls, 0), 'doubleDouble', COALESCE(stat.double_double, false),
      'tripleDouble', COALESCE(stat.triple_double, false), 'minutesPlayed', stat.minutes_played, 'didNotPlay', COALESCE(stat.did_not_play, false)) ORDER BY stat.id), '{}'::jsonb)
    INTO live_stats FROM public.player_game_stats stat JOIN public.nba_games game ON game.id = stat.game_id AND game.nba_game_id LIKE '002%'
    WHERE stat.game_date = selected AND stat.player_id = ANY(all_player_ids);
  END IF;

  SELECT
    (SELECT jsonb_build_object('id', matchup.id, 'weekNumber', v_week_number,
      'roundStartWeek', matchup.week_number, 'roundEndWeek', COALESCE(matchup.end_week_number, matchup.week_number),
      'myPoints', CASE WHEN matchup.home_member_id = subject THEN matchup.home_points ELSE matchup.away_points END,
      'opponentPoints', CASE WHEN matchup.home_member_id = subject THEN matchup.away_points ELSE matchup.home_points END,
      'myTeamName', COALESCE(member.team_name, 'My Team'), 'opponentTeamName', COALESCE(other.team_name, 'Opponent'),
      'myUsername', COALESCE(profile.display_name, ''), 'opponentUsername', COALESCE(other_profile.display_name, ''),
      'myWins', COALESCE(my_standing.wins, 0),
      'myLosses', COALESCE(my_standing.losses, 0),
      'opponentWins', COALESCE(opp_standing.wins, 0),
      'opponentLosses', COALESCE(opp_standing.losses, 0),
      'isFinalized', matchup.is_finalized, 'iWon', CASE WHEN matchup.winner_member_id IS NOT NULL THEN matchup.winner_member_id = subject END,
      'myMemberId', subject, 'opponentMemberId', opponent, 'seasonId', matchup.league_season_id, 'seasonYear', v_season_year)
    FROM public.league_members member JOIN public.league_members other ON other.id = opponent
      LEFT JOIN public.profiles profile ON profile.id = member.user_id LEFT JOIN public.profiles other_profile ON other_profile.id = other.user_id
      LEFT JOIN public.standings_current my_standing ON my_standing.member_id = subject AND my_standing.league_season_id = v_season_id AND v_is_current
      LEFT JOIN public.standings_current opp_standing ON opp_standing.member_id = opponent AND opp_standing.league_season_id = v_season_id AND v_is_current
      WHERE member.id = subject),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', m.id, 'homeMemberId', m.home_member_id, 'awayMemberId', m.away_member_id,
      'homeTeamName', COALESCE(home.team_name, 'Home'), 'awayTeamName', COALESCE(away.team_name, 'Away'),
      'homePoints', m.home_points, 'awayPoints', m.away_points, 'isFinalized', m.is_finalized,
      'isMine', p_member_id IN (m.home_member_id, m.away_member_id)) ORDER BY p_member_id IN (m.home_member_id, m.away_member_id) DESC,
        GREATEST(COALESCE(m.home_points, 0), COALESCE(m.away_points, 0)) DESC, m.id), '[]')
    FROM public.matchups m JOIN public.league_members home ON home.id = m.home_member_id
      JOIN public.league_members away ON away.id = m.away_member_id
    WHERE m.league_id = p_league_id AND m.league_season_id = matchup.league_season_id AND NOT m.is_voided
      AND m.week_number <= v_week_number AND COALESCE(m.end_week_number, m.week_number) >= v_week_number),
    (SELECT cached.forecast||jsonb_build_object('matchupId',cached.matchup_id,'calculatedAt',cached.calculated_at,
      'inputRevision',cached.input_revision,'validUntil',cached.valid_until,
      'stale',COALESCE(queued.dirty,false) OR cached.valid_until<=now() OR EXISTS(
        SELECT 1 FROM private.forecast_refresh_requests requested
        WHERE requested.scope IN('all','league:'||p_league_id,'matchup:'||matchup.id,'availability:'||matchup.id)
          AND requested.available_at<=now()))
    FROM public.matchup_forecasts cached
    LEFT JOIN private.matchup_forecast_queue queued ON queued.matchup_id=cached.matchup_id
    WHERE cached.matchup_id=matchup.id)
  INTO matchup_data, league_matchups, forecast_data;

  basis := CASE WHEN selected=league_today OR EXISTS(SELECT 1 FROM public.nba_games game
    WHERE game.season_year=v_season_year
      AND game.week_number BETWEEN matchup.week_number AND COALESCE(matchup.end_week_number,matchup.week_number)
      AND (game.status='InProgress' OR game.status='Final' AND game.stats_synced_at IS NULL)) THEN private.live_score_basis(p_league_id,matchup.league_season_id,
    v_week_number,selected,matchup.id) ELSE '[]'::jsonb END;
  IF basis = '[]'::jsonb THEN
    live_games := '[]'::jsonb;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object('nba_game_id',game.nba_game_id,
      'game_date',game.game_date,'game_time',game.game_time,'status',game.status,'stats_synced_at',game.stats_synced_at)), '[]'::jsonb)
      INTO live_games FROM public.nba_games game WHERE game.season_year=v_season_year
      AND private.lineup_game_available(game.status, game.game_status_text)
      AND (game.status<>'Final' OR game.stats_synced_at IS NULL)
      AND game.nba_game_id IN (SELECT player->>'gameId' FROM jsonb_array_elements(basis) item,
        jsonb_array_elements(item->'players') player);
  END IF;
  IF is_compact THEN
    IF basis <> '[]'::jsonb THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_array(item->'id',item->'homeMemberId',item->'awayMemberId',item->'homePoints',
        item->'awayPoints',item->'finalized',item->'ready',(SELECT COALESCE(jsonb_agg(jsonb_build_array(player->'playerId',
          CASE WHEN player->>'memberId'=item->>'homeMemberId' THEN 0 ELSE 1 END,player->'nbaId',player->'espnId',player->'team',
          player->'gameId',player->'savedPoints',player->'savedAt',player->'starter',player->'final',player->'gameDate')),'[]'::jsonb)
          FROM jsonb_array_elements(item->'players') player))),'[]'::jsonb)
      INTO basis FROM jsonb_array_elements(basis) item;
    END IF;
    context := (context-'member'-'season') || jsonb_build_object('league',jsonb_build_object('id',p_league_id,
      'timezone',context->'league'->'timezone','scoring_settings',context->'league'->'scoring_settings'));
    IF forecast_data IS NULL OR forecast_data = 'null'::jsonb THEN
      forecast_data := 'null'::jsonb;
    ELSE
      forecast_data := jsonb_build_object('stale',forecast_data->'stale',
        'tieProbability',forecast_data->'tieProbability','missingInputs',COALESCE((
          SELECT jsonb_agg(value) FROM jsonb_array_elements_text(forecast_data->'missingInputs') value
          WHERE value LIKE 'Projection substituted:%'),'[]'::jsonb),
        'teams',COALESCE((SELECT jsonb_agg(jsonb_build_object('memberId',team->'memberId','projectedFinal',team->'projectedFinal',
          'currentPoints',team->'currentPoints','winProbability',team->'winProbability'))
          FROM jsonb_array_elements(forecast_data->'teams') team),'[]'::jsonb),
        'games',COALESCE((SELECT jsonb_agg(jsonb_build_object('gameId',game->'gameId','playerId',game->'playerId','memberId',game->'memberId'))
          FROM jsonb_array_elements(forecast_data->'games') game WHERE forecast_data->'missingInputs'
            @>jsonb_build_array('Projection substituted: '||(game->>'playerId')||':'||(game->>'gameId'))),'[]'::jsonb));
    END IF;
  END IF;
  payload := jsonb_build_object('context', context, 'matchup', matchup_data, 'weekDays', week_days, 'selectedDate', selected,
    'leagueMatchups', league_matchups, 'myLineup', mine, 'oppLineup', theirs,
    'forecast', forecast_data, 'announcements', announcements, 'todaysGames', games_data,
    'liveStats', live_stats, 'startedTeams', started_teams, 'teamMatchups', team_matchups,
    'liveBasis', basis, 'liveGames', live_games);
  IF is_compact THEN
    payload := payload || jsonb_build_object('wireVersion', 1);
  END IF;
  IF p_params->>'section'='scores' THEN
    payload := (payload-ARRAY['myLineup','oppLineup','forecast','announcements'])||jsonb_build_object('section','scores',
      'context',jsonb_build_object('leagueId',p_league_id,'seasonId',context->'seasonId','version',context->'version'),
      'forecastStale',payload->'forecast'->'stale');
  END IF;
  IF is_compact AND jsonb_typeof(p_params->'homeTags')='object' THEN
    -- A league version alone cannot validate a clock, a pending forecast or an official correction.
    -- Tag only the authorized response, after section selection. Keep identity and small fields inline.
    SELECT COALESCE(jsonb_object_agg(part.key,encode(sha256(convert_to(part.value::text,'UTF8')),'base64')), '{}')
      INTO home_tags FROM jsonb_each(payload) part
      WHERE part.key NOT IN ('context','matchup') AND jsonb_typeof(part.value) IN ('array','object')
        AND pg_column_size(part.value)>128;
    payload := (payload - ARRAY(SELECT tag.key FROM jsonb_each(home_tags) tag
      WHERE tag.value=p_params->'homeTags'->tag.key)) || jsonb_build_object('homeTags',home_tags);
  END IF;
  RETURN payload;
END;
$$;

COMMIT;
