BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';

CREATE TABLE private.pick_refresh_runs (
  path text NOT NULL CHECK(path IN ('daily','source')),
  revision text NOT NULL,
  cursor uuid,
  downstream_cursor uuid,
  scan_complete boolean NOT NULL DEFAULT false,
  continuation_seq bigint NOT NULL DEFAULT 0,
  queued bigint NOT NULL DEFAULT 0,
  processed bigint NOT NULL DEFAULT 0,
  unchanged bigint NOT NULL DEFAULT 0,
  stale bigint NOT NULL DEFAULT 0,
  failed bigint NOT NULL DEFAULT 0,
  unsupported bigint NOT NULL DEFAULT 0,
  picks_changed bigint NOT NULL DEFAULT 0,
  bytes bigint NOT NULL DEFAULT 0,
  duration_ms bigint NOT NULL DEFAULT 0,
  cpu_ms bigint,
  cpu_unavailable bigint NOT NULL DEFAULT 0,
  retries bigint NOT NULL DEFAULT 0,
  last_progress_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  rearmed_at timestamptz,
  alert_state text,
  alerted_at timestamptz,
  PRIMARY KEY(path,revision)
);
ALTER TABLE private.pick_refresh_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.pick_refresh_runs FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX pick_refresh_runs_retention ON private.pick_refresh_runs(completed_at,path,revision) WHERE completed_at IS NOT NULL;
CREATE INDEX leagues_pick_refresh_scan ON public.leagues(id) WHERE deleted_at IS NULL;
CREATE INDEX draft_picks_pick_refresh_eligible ON public.draft_picks(league_id,id) WHERE NOT is_used;
CREATE INDEX draft_picks_pick_refresh_history ON public.draft_picks(league_id,id) WHERE is_used AND round BETWEEN 1 AND 3;
CREATE INDEX work_items_pick_active ON private.work_items(kind)
  WHERE league_id IS NOT NULL AND status IN ('pending','running','failed');
CREATE INDEX work_items_pick_source_open ON private.work_items((payload->>'sourceVersion'),id)
  WHERE kind='pick-predictions' AND league_id IS NOT NULL AND status<>'succeeded';
CREATE INDEX work_items_pick_daily_open ON private.work_items((payload->>'day'),id)
  WHERE kind='pick-slot-projections' AND league_id IS NOT NULL AND status<>'succeeded';
INSERT INTO private.retention_rules(relation_name,retention_rule,worker,run_order) VALUES
  ('private.pick_refresh_runs','Completed daily and source coverage totals: 90 days; 1000 runs per batch','retain_pick_refresh_runs',161)
ON CONFLICT(relation_name) DO UPDATE SET retention_rule=EXCLUDED.retention_rule,worker=EXCLUDED.worker,run_order=EXCLUDED.run_order;
INSERT INTO private.retention_status(relation_name) VALUES('private.pick_refresh_runs') ON CONFLICT(relation_name) DO NOTHING;
INSERT INTO private.work_kinds(kind,function_name) VALUES('pick-source-completion',NULL);

-- Canonical SQL source for private.pick_work_lease_current.
-- Attached children inherit the parent's lease token, not its unique invocation key.
-- Lock the invocation owner first so every attached save uses the same parent-before-child order.
CREATE OR REPLACE FUNCTION private.pick_work_lease_current(
  p_work_id bigint,
  p_league_id uuid DEFAULT NULL,
  p_require_matching_league boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE invocation text:=nullif(nullif(current_setting('request.headers',true),'')::jsonb->>'x-pancake-work-key','');
  owner_token uuid;
BEGIN
  IF invocation IS NOT NULL THEN
    SELECT owner.lease_token INTO owner_token FROM private.work_items owner
      WHERE owner.invocation_key=invocation::uuid AND owner.status='running' AND owner.lease_until>clock_timestamp()
        AND owner.kind IN ('pick-slot-projections','pick-predictions') FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  RETURN EXISTS(
    SELECT 1 FROM private.work_items item
    WHERE item.id=p_work_id AND item.status='running' AND item.lease_until>clock_timestamp()
      AND item.kind IN ('pick-slot-projections','pick-predictions')
      AND (p_league_id IS NULL OR item.kind='pick-predictions'
        OR item.league_id=p_league_id)
      AND (NOT p_require_matching_league OR item.league_id=p_league_id)
      AND (invocation IS NULL OR item.lease_token=owner_token)
    FOR SHARE
  );
END;
$$;


DROP FUNCTION private.pick_pricing_inputs(uuid);

-- Shared pick-pricing read for the daily and source-publication workers.
-- Each distinct draft year and round resolves its nearest bands once for that pair. Historical pages retain only used
-- picks with a real slot; the default keeps the released all-pick result for old workers during the release window.
CREATE OR REPLACE FUNCTION private.pick_pricing_inputs(
  p_league_id uuid,
  p_after uuid DEFAULT NULL,
  p_limit integer DEFAULT NULL,
  p_scope text DEFAULT 'all'
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_scope IS NULL OR p_scope NOT IN ('all','current','history') OR p_limit IS NOT NULL AND (p_limit<1 OR p_limit>256)
    OR p_scope<>'history' AND (p_after IS NOT NULL OR p_limit IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid pick pricing page.' USING ERRCODE='22023';
  END IF;
  RETURN (
    WITH league_context AS (
      SELECT league.future_pick_years,season.season_year
      FROM public.leagues league JOIN public.league_seasons season ON season.league_id=league.id
      WHERE league.id=p_league_id
      ORDER BY season.is_current DESC,season.season_year DESC LIMIT 1
    ), season_context AS (
      SELECT context.*,(SELECT previous.id FROM public.league_seasons previous
        WHERE previous.league_id=p_league_id AND previous.season_year<context.season_year
        ORDER BY previous.season_year DESC LIMIT 1) AS previous_id
      FROM league_context context
    ), members AS MATERIALIZED (
      SELECT member.id FROM public.league_members member WHERE member.league_id=p_league_id ORDER BY member.id
    ), bands AS MATERIALIZED (
      SELECT value.draft_year,value.round,value.tier,value.trade_value
      FROM public.get_dynasty_pick_values(p_league_id) value
    ), picks AS MATERIALIZED (
      SELECT pick.id,pick.season_year AS draft_year,pick.round,slot.pick_in_round AS slot,
        CASE WHEN NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1' THEN to_jsonb(pick.projected_slot_odds) END AS slot_odds,
        pick.slot_projected_at
      FROM public.draft_picks pick
      LEFT JOIN LATERAL (
        SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
        WHERE draft_slot.draft_pick_id=pick.id
          AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
        ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
      ) slot ON true
      WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3
        AND (NOT pick.is_used OR slot.pick_in_round IS NOT NULL)
        AND (p_scope='all' OR p_scope='current' AND NOT pick.is_used OR p_scope='history' AND pick.is_used)
        AND (p_after IS NULL OR pick.id>p_after)
      ORDER BY pick.id
      LIMIT CASE WHEN p_scope='history' THEN LEAST(GREATEST(COALESCE(p_limit,128),1),256) END
    ), targets AS MATERIALIZED (
      SELECT DISTINCT pick.draft_year,pick.round FROM picks pick
    ), resolved_bands AS MATERIALIZED (
      SELECT target.draft_year,target.round,nearest.draft_year AS source_year,
        jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
      FROM targets target JOIN LATERAL (
        SELECT band.draft_year FROM bands band WHERE band.round=target.round
        ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
      ) nearest ON true
      JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
      GROUP BY target.draft_year,target.round,nearest.draft_year
    )
    SELECT jsonb_build_object(
      'leagueId',p_league_id,
      'seasonYear',context.season_year,
      'readAt',now(),
      'sourceVersion',(SELECT state.content_sha256 FROM private.trade_value_sync_state state WHERE state.id),
      'teamCount',(SELECT count(*) FROM members),
      'membership',private.pick_refresh_membership(p_league_id),
      'futurePickYears',context.future_pick_years,
      'previousStandings',context.previous_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM members member WHERE NOT EXISTS(
          SELECT 1 FROM public.standings standing WHERE standing.league_id=p_league_id
            AND standing.league_season_id=context.previous_id AND standing.member_id=member.id)),
      'picks',COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',pick.id,'draftYear',pick.draft_year,'round',pick.round,'slot',pick.slot,
        'slotOdds',pick.slot_odds,'slotProjectedAt',pick.slot_projected_at,'bands',band.values)
        ORDER BY pick.id) FROM picks pick
        LEFT JOIN resolved_bands band ON band.round=pick.round AND band.draft_year=pick.draft_year),'[]'::jsonb)
    ) || CASE WHEN p_scope='history' THEN jsonb_build_object(
      'nextCursor',(SELECT pick.id FROM picks pick ORDER BY pick.id DESC LIMIT 1),
      'hasMore',EXISTS(
        SELECT 1 FROM public.draft_picks pick
        LEFT JOIN LATERAL (
          SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot
          WHERE draft_slot.draft_pick_id=pick.id
            AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
          ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
        ) slot ON true
        WHERE pick.league_id=p_league_id AND pick.round BETWEEN 1 AND 3 AND pick.is_used
          AND slot.pick_in_round IS NOT NULL AND pick.id>(SELECT page.id FROM picks page ORDER BY page.id DESC LIMIT 1))
    ) ELSE '{}'::jsonb END FROM season_context context
  );
END;
$$;


DROP FUNCTION public.get_pick_prediction_inputs(uuid);

-- Canonical SQL source for public.get_pick_prediction_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_prediction_inputs(p_league_id uuid, p_scope text DEFAULT 'all')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_scope=>p_scope);
$$;


-- One indexed page of used picks with real slots. The released reader remains available for old workers.
CREATE OR REPLACE FUNCTION public.get_pick_prediction_page(p_league_id uuid,p_after uuid DEFAULT NULL,p_limit integer DEFAULT 128)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.pick_pricing_inputs(p_league_id,p_after,p_limit,'history');
$$;


DROP FUNCTION public.get_pick_slot_inputs(uuid);

-- Canonical SQL source for public.get_pick_slot_inputs.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.get_pick_slot_inputs(p_league_id uuid, p_include_history boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE league public.leagues%ROWTYPE; season public.league_seasons%ROWTYPE; previous_id uuid; player_ids uuid[];
  free_agent_ids uuid[]; projection_ids uuid[]; projections jsonb:='{}'; projection_page jsonb; page_offset integer; pricing jsonb;
  today date := (now() AT TIME ZONE 'America/New_York')::date;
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
  SELECT array_agg(DISTINCT player_id) INTO projection_ids FROM unnest(player_ids||free_agent_ids) player_id;
  -- One weekly-projection lookup per distinct rostered or free player. Pages stay bounded without dropping players
  -- beyond the public reader's 1,000-row page size.
  IF projection_ids IS NOT NULL THEN
    FOR page_offset IN 0..array_length(projection_ids,1)-1 BY 1000 LOOP
      SELECT COALESCE(jsonb_object_agg(player_id,projection_fantasy_points),'{}') INTO projection_page
        FROM public.get_league_projection_rows(p_league_id,season.season_year,today,'week_avg',
          projection_ids[page_offset+1:LEAST(page_offset+1000,array_length(projection_ids,1))],1000,0);
      projections:=projections||projection_page;
    END LOOP;
  END IF;
  pricing:=private.pick_pricing_inputs(p_league_id,p_scope=>CASE WHEN p_include_history THEN 'all' ELSE 'current' END);
  -- readAt orders projections: save_pick_slot_projections keeps one only while no projection read later is saved.
  RETURN jsonb_build_object('leagueId',p_league_id,'seasonYear',season.season_year,'today',today,'readAt',now(),
    'pricing',pricing,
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
      'projection',(projections->>player.id::text)::numeric,
      'perGame',COALESCE(average.avg_fantasy_points,source_fantasy.avg_fantasy_points),
      'games',COALESCE((average.averages->>'games_played')::integer,source_average.games_played,0),
      'birthdate',player.birthdate,'nbaTeam',player.nba_team,'injuryStatus',player.injury_status,
      'returnDate',CASE WHEN pg_input_is_valid(player.injury_expected_return,'date') THEN player.injury_expected_return::date END,
      'nbaDraftNumber',player.nba_draft_number,'careerGames',player.career_regular_season_games,
      'taxiStart',CASE WHEN roster.is_on_taxi THEN COALESCE(roster.taxi_start_season_year,season.season_year) END)
      ORDER BY roster.member_id,player.id),'[]'::jsonb)
      FROM public.roster_players roster JOIN public.players player ON player.id=roster.player_id
      LEFT JOIN public.player_season_averages average ON average.league_id=p_league_id AND average.player_id=player.id
        AND average.season_year=season.season_year
      LEFT JOIN public.mv_player_season_averages source_average ON source_average.player_id=player.id
        AND source_average.season_year=season.season_year
      LEFT JOIN LATERAL (SELECT fantasy.avg_fantasy_points FROM public.v_player_avg_fantasy_points fantasy
        WHERE average.player_id IS NULL AND fantasy.league_id=p_league_id AND fantasy.player_id=player.id
          AND fantasy.season_year=season.season_year OFFSET 0) source_fantasy ON true
      WHERE roster.league_id=p_league_id AND roster.league_season_id=season.id),
    'freeAgents',(SELECT COALESCE(jsonb_agg(jsonb_build_object('projection',(projections->>candidate.player_id::text)::numeric,
      'perGame',average.avg_fantasy_points,'games',COALESCE((average.averages->>'games_played')::integer,0))
      ORDER BY candidate.position),'[]'::jsonb)
      FROM unnest(free_agent_ids) WITH ORDINALITY candidate(player_id,position)
      JOIN public.player_season_averages average ON average.league_id=p_league_id
        AND average.season_year=season.season_year AND average.player_id=candidate.player_id
      ),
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
      WHERE pick.league_id=p_league_id AND NOT pick.is_used
        AND pick.season_year>=private.draft_year_for_season(season.season_year)
        AND pick.season_year<=season.season_year+GREATEST(1,league.future_pick_years)-1),
    -- Open swaps for last season's unused picks, this season's and later ones, which the projection runs as the draft would.
    'swaps',(SELECT COALESCE(jsonb_agg(jsonb_build_object('year',swap.season_year,'round',swap.round,
      'holderId',swap.holder_member_id,'counterpartyId',swap.counterparty_member_id) ORDER BY swap.season_year,swap.round,swap.created_at,swap.id),'[]'::jsonb)
      FROM public.draft_pick_swaps swap WHERE swap.league_id=p_league_id AND swap.status='open'
        AND swap.season_year>=private.draft_year_for_season(season.season_year)
        AND swap.season_year<=season.season_year+GREATEST(1,league.future_pick_years)-1));
END;
$$;


-- Canonical SQL source for public.save_pick_slot_refresh.
-- One accepted call atomically publishes changed slot odds and the prices based on them, then records a no-op-safe
-- league watermark. The legacy two-save RPCs remain for the previous Edge worker during release and rollback.
CREATE OR REPLACE FUNCTION public.save_pick_slot_refresh(
  p_league_id uuid,
  p_project boolean,
  p_projection_rows jsonb,
  p_price_rows jsonb,
  p_version text,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE team_count integer; updated integer; projected integer; priced integer; current_membership text;
BEGIN
  IF p_version IS DISTINCT FROM 'slot-sim-v1' THEN
    RAISE EXCEPTION 'Unknown pick slot projection version.' USING ERRCODE='22023';
  END IF;
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A pick slot projection needs the time its inputs were read.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'projected',0,'priced',0); END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'projected',0,'priced',0);
  END IF;
  -- League-before-picks follows member joins, drafts and trades. FOR KEY SHARE fences joins and season advances
  -- without rejecting a FAAB-only trade's FOR NO KEY UPDATE; its membership and slots still gate the publication.
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  PERFORM pick.id FROM public.draft_picks pick WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE;
  SELECT count(*),private.pick_refresh_membership(p_league_id) INTO team_count,current_membership
    FROM public.league_members member WHERE member.league_id=p_league_id;
  IF current_membership IS DISTINCT FROM p_membership THEN
    RETURN jsonb_build_object('stale','membership','updated',0,'projected',0,'priced',0);
  END IF;
  IF jsonb_typeof(p_projection_rows) IS DISTINCT FROM 'array' OR jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
      WHERE jsonb_typeof(row->'slot') IS DISTINCT FROM 'number' OR (row->>'slot')::numeric NOT BETWEEN 1 AND team_count
        OR (row->>'slot')::numeric<>trunc((row->>'slot')::numeric)
        OR jsonb_typeof(row->'odds') IS DISTINCT FROM 'array' OR jsonb_array_length(row->'odds')<>team_count
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(row->'odds') odds WHERE jsonb_typeof(odds) IS DISTINCT FROM 'number'
          OR (odds#>>'{}')::numeric NOT BETWEEN 0 AND 1)
        OR abs((SELECT sum((odds#>>'{}')::numeric) FROM jsonb_array_elements(row->'odds') odds)-1)>0.000001)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
      WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
        OR (row->>'priced')::boolean AND (
          jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
          OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
          OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
          OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
          OR abs((row->'odds'->>'early')::numeric+(row->'odds'->>'mid')::numeric+(row->'odds'->>'late')::numeric-1)>0.000001
          OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
          OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
          OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_projection_rows) row) ids
      GROUP BY id HAVING count(*)>1)
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid pick slot refresh rows.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    LEFT JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id AND NOT pick.is_used
    WHERE pick.id IS NULL) THEN
    RAISE EXCEPTION 'Projected slots name a pick this league cannot project.' USING ERRCODE='22023';
  END IF;
  IF p_project AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_projection_rows) row
    JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid
    GROUP BY pick.season_year,pick.round,(row->>'slot')::integer HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Two picks of one draft round share a projected slot.' USING ERRCODE='22023';
  END IF;
  -- Reject the whole publication if a real draft slot or projection basis moved after the compact read. A selected
  -- pick retains its historical projection basis; its real slot, rather than a fresh simulation, determines its price.
  IF EXISTS(
    WITH projection_input AS (
      SELECT (row->>'id')::uuid AS id FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
    ), price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=input.id
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR (CASE WHEN p_project AND NOT pick.is_used THEN CASE WHEN projection.id IS NOT NULL THEN p_read_at END
        ELSE pick.slot_projected_at END) IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'projected',0,'priced',0);
  END IF;

  -- A successful legacy price save has no compact-read timestamp to advance this watermark. Revalidate bands under
  -- the same lock so an earlier optimized read cannot restore them; float8 matches the workers' JavaScript wire values.
  IF EXISTS(
    WITH bands AS MATERIALIZED (
      SELECT value.round,value.draft_year,value.tier,value.trade_value
      FROM public.get_dynasty_pick_values(p_league_id) value
    ), price_input AS MATERIALIZED (
      SELECT pick.id,pick.season_year AS draft_year,pick.round,row
      FROM jsonb_array_elements(p_price_rows) row
        JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
      WHERE (row->>'priced')::boolean
    ), targets AS MATERIALIZED (
      SELECT DISTINCT draft_year,round FROM price_input
    ), resolved_bands AS MATERIALIZED (
      SELECT target.draft_year,target.round,jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
      FROM targets target JOIN LATERAL (
        SELECT band.draft_year FROM bands band WHERE band.round=target.round
        ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
      ) nearest ON true
      JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
      GROUP BY target.draft_year,target.round
    )
    SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL) THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'projected',0,'priced',0);
  END IF;

  -- Locks can wait behind a user trade, so the lease that admitted this call is checked again before publication.
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'projected',0,'priced',0);
  END IF;
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH projection_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,(row->>'slot')::smallint AS slot,
      ARRAY(SELECT (odds#>>'{}')::real FROM jsonb_array_elements(row->'odds') WITH ORDINALITY entry(odds,ordinal) ORDER BY ordinal) AS odds
    FROM jsonb_array_elements(p_projection_rows) row WHERE p_project
  ), price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), ids AS (
    SELECT id FROM projection_input UNION SELECT id FROM price_input
    UNION SELECT pick.id FROM public.draft_picks pick WHERE p_project AND pick.league_id=p_league_id
      AND NOT pick.is_used AND pick.slot_projection_version IS NOT NULL
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.slot ELSE pick.projected_slot END AS next_slot,
      CASE WHEN p_project AND NOT pick.is_used THEN projection.odds ELSE pick.projected_slot_odds END AS next_odds,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN p_version
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projection_version END AS next_version,
      CASE WHEN p_project AND NOT pick.is_used AND projection.id IS NOT NULL THEN p_read_at
        WHEN p_project AND NOT pick.is_used THEN NULL ELSE pick.slot_projected_at END AS next_projected_at,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version END AS next_source,
      (p_project AND NOT pick.is_used AND (pick.projected_slot IS DISTINCT FROM projection.slot
        OR pick.projected_slot_odds IS DISTINCT FROM projection.odds
        OR pick.slot_projection_version IS DISTINCT FROM CASE WHEN projection.id IS NOT NULL THEN p_version END)) AS projection_changed,
      (pick.predicted_tier_odds IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' END
        OR pick.predicted_trade_value IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN (price.row->>'value')::numeric END
        OR pick.predicted_value_bands IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' END
        OR pick.prediction_details IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN price.row->'details' END
        OR pick.prediction_version IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' END
        OR pick.prediction_source_sha256 IS DISTINCT FROM CASE WHEN price.row->>'priced'='true' THEN p_source_version END) AS price_changed
    FROM ids JOIN public.draft_picks pick ON pick.id=ids.id AND pick.league_id=p_league_id
    LEFT JOIN projection_input projection ON projection.id=pick.id
    LEFT JOIN price_input price ON price.id=pick.id
  ), changed AS MATERIALIZED (
    SELECT * FROM calculated WHERE projection_changed OR price_changed
  ), saved AS (
    UPDATE public.draft_picks pick SET projected_slot=changed.next_slot,projected_slot_odds=changed.next_odds,
      slot_projection_version=changed.next_version,slot_projected_at=changed.next_projected_at,
      predicted_tier_odds=changed.next_tier_odds,predicted_trade_value=changed.next_value,
      predicted_value_bands=changed.next_bands,prediction_details=changed.next_details,
      prediction_version=changed.next_prediction_version,
      predicted_at=CASE WHEN changed.next_prediction_version IS NOT NULL THEN now() ELSE NULL END,
      prediction_source_sha256=changed.next_source
    FROM changed WHERE pick.id=changed.id
    RETURNING changed.projection_changed,changed.price_changed
  )
  SELECT count(*),count(*) FILTER(WHERE projection_changed),count(*) FILTER(WHERE price_changed)
    INTO updated,projected,priced FROM saved;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  INSERT INTO private.pick_slot_refresh_marks AS mark(league_id,read_at,source_version,revision,updated,picks_changed,refreshed_at)
    VALUES(p_league_id,p_read_at,p_source_version,1,updated>0,updated,now())
    ON CONFLICT(league_id) DO UPDATE SET read_at=EXCLUDED.read_at,source_version=EXCLUDED.source_version,
      revision=mark.revision+1,updated=EXCLUDED.updated,picks_changed=EXCLUDED.picks_changed,refreshed_at=EXCLUDED.refreshed_at;
  IF updated>0 THEN
    -- One empty draft_picks payload joins the transaction's deferred batch, preserving inventory/version ordering
    -- and the same coalescing as an ordinary per-row draft_picks change.
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'projected',projected,'priced',priced);
END;
$$;


-- Publish one bounded historical-price page under the same source, membership, slot and lease guards as the atomic
-- current-pick refresh. Current forecasts and their matching prices remain one separate atomic publication.
CREATE OR REPLACE FUNCTION public.save_pick_price_page(
  p_league_id uuid,
  p_price_rows jsonb,
  p_read_at timestamptz,
  p_source_version text,
  p_membership text,
  p_work_id bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE updated integer; current_membership text;
BEGIN
  IF p_read_at IS NULL OR p_read_at>now() THEN
    RAISE EXCEPTION 'A historical pick price page needs its input read time.' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(p_price_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_price_rows)>256 THEN
    RAISE EXCEPTION 'A historical pick price page holds at most 256 rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pick-slot-projections'),hashtext(p_league_id::text));
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  PERFORM 1 FROM private.trade_value_sync_state state
    WHERE state.id AND state.content_sha256 IS NOT DISTINCT FROM p_source_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('stale','source','updated',0,'priced',0); END IF;
  IF EXISTS(SELECT 1 FROM private.pick_slot_refresh_marks mark WHERE mark.league_id=p_league_id AND mark.read_at>p_read_at)
    OR EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.league_id=p_league_id AND pick.slot_projected_at>p_read_at) THEN
    RETURN jsonb_build_object('stale','newer-read','updated',0,'priced',0);
  END IF;
  PERFORM 1 FROM public.leagues league WHERE league.id=p_league_id FOR KEY SHARE;
  SELECT private.pick_refresh_membership(p_league_id) INTO current_membership;
  IF current_membership IS DISTINCT FROM p_membership THEN
    RETURN jsonb_build_object('stale','membership','updated',0,'priced',0);
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_price_rows) row
    WHERE jsonb_typeof(row->'priced') IS DISTINCT FROM 'boolean'
      OR (row->>'priced')::boolean AND (
        jsonb_typeof(row->'value') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'early') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'mid') IS DISTINCT FROM 'number'
        OR jsonb_typeof(row->'odds'->'late') IS DISTINCT FROM 'number'
        OR (row->>'value')::numeric<LEAST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)-0.000001
        OR (row->>'value')::numeric>GREATEST((row->'bands'->>'early')::numeric,(row->'bands'->>'mid')::numeric,(row->'bands'->>'late')::numeric)+0.000001
        OR abs((row->'odds'->'early')::numeric+(row->'odds'->'mid')::numeric+(row->'odds'->'late')::numeric-1)>0.000001
        OR row->'details'->>'model' IS DISTINCT FROM 'slot-sim-v1'
        OR COALESCE(jsonb_typeof(row->'slot'),'missing') NOT IN ('number','null')
        OR COALESCE(jsonb_typeof(row->'slotProjectedAt'),'missing') NOT IN ('string','null')))
    OR EXISTS(SELECT id,count(*) FROM (SELECT row->>'id' AS id FROM jsonb_array_elements(p_price_rows) row) ids
      GROUP BY id HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Invalid historical pick price rows.' USING ERRCODE='22023';
  END IF;
  PERFORM pick.id FROM public.draft_picks pick
    JOIN jsonb_array_elements(p_price_rows) input ON pick.id=(input->>'id')::uuid
    WHERE pick.league_id=p_league_id ORDER BY pick.id FOR SHARE OF pick;
  IF EXISTS(
    WITH price_input AS (
      SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
    )
    SELECT 1 FROM price_input input
    LEFT JOIN public.draft_picks pick ON pick.id=input.id AND pick.league_id=p_league_id AND pick.is_used
    LEFT JOIN LATERAL (
      SELECT draft_slot.pick_in_round FROM public.snake_draft_picks draft_slot WHERE draft_slot.draft_pick_id=pick.id
        AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=draft_slot.draft_id AND room.is_mock)
      ORDER BY draft_slot.picked_at DESC NULLS LAST,draft_slot.id LIMIT 1
    ) draft_slot ON true
    WHERE pick.id IS NULL OR draft_slot.pick_in_round IS DISTINCT FROM (input.row->>'slot')::integer
      OR pick.slot_projected_at IS DISTINCT FROM (input.row->>'slotProjectedAt')::timestamptz) THEN
    RETURN jsonb_build_object('stale','slot','updated',0,'priced',0);
  END IF;
  IF EXISTS(
    WITH bands AS MATERIALIZED (
      SELECT value.round,value.draft_year,value.tier,value.trade_value
      FROM public.get_dynasty_pick_values(p_league_id) value
    ), price_input AS MATERIALIZED (
      SELECT pick.id,pick.season_year AS draft_year,pick.round,row
      FROM jsonb_array_elements(p_price_rows) row
        JOIN public.draft_picks pick ON pick.id=(row->>'id')::uuid AND pick.league_id=p_league_id
      WHERE (row->>'priced')::boolean
    ), targets AS MATERIALIZED (
      SELECT DISTINCT draft_year,round FROM price_input
    ), resolved_bands AS MATERIALIZED (
      SELECT target.draft_year,target.round,jsonb_object_agg(band.tier,band.trade_value ORDER BY band.tier) AS values
      FROM targets target JOIN LATERAL (
        SELECT band.draft_year FROM bands band WHERE band.round=target.round
        ORDER BY abs(band.draft_year-target.draft_year),band.draft_year LIMIT 1
      ) nearest ON true
      JOIN bands band ON band.round=target.round AND band.draft_year=nearest.draft_year
      GROUP BY target.draft_year,target.round
    )
    SELECT 1 FROM price_input input LEFT JOIN resolved_bands band ON band.round=input.round AND band.draft_year=input.draft_year
      AND (band.values->>'early')::float8=(input.row->'bands'->>'early')::float8
      AND (band.values->>'mid')::float8=(input.row->'bands'->>'mid')::float8
      AND (band.values->>'late')::float8=(input.row->'bands'->>'late')::float8
    WHERE band.draft_year IS NULL) THEN
    RETURN jsonb_build_object('stale','bands','updated',0,'priced',0);
  END IF;
  IF NOT private.pick_work_lease_current(p_work_id,p_league_id,true) THEN
    RETURN jsonb_build_object('stale','lease','updated',0,'priced',0);
  END IF;
  PERFORM set_config('pancake.pick_slot_refresh',p_league_id::text,true);
  WITH price_input AS MATERIALIZED (
    SELECT (row->>'id')::uuid AS id,row FROM jsonb_array_elements(p_price_rows) row
  ), calculated AS MATERIALIZED (
    SELECT pick.id,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'odds' END AS next_tier_odds,
      CASE WHEN price.row->>'priced'='true' THEN (price.row->'value')::numeric END AS next_value,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'bands' END AS next_bands,
      CASE WHEN price.row->>'priced'='true' THEN price.row->'details' END AS next_details,
      CASE WHEN price.row->>'priced'='true' THEN 'slot-sim-v1' END AS next_prediction_version,
      CASE WHEN price.row->>'priced'='true' THEN p_source_version END AS next_source
    FROM price_input price JOIN public.draft_picks pick ON pick.id=price.id AND pick.league_id=p_league_id AND pick.is_used
  ), saved AS (
    UPDATE public.draft_picks pick SET
      predicted_tier_odds=calculated.next_tier_odds,predicted_trade_value=calculated.next_value,
      predicted_value_bands=calculated.next_bands,prediction_details=calculated.next_details,
      prediction_version=calculated.next_prediction_version,
      predicted_at=CASE WHEN calculated.next_prediction_version IS NOT NULL THEN now() ELSE NULL END,
      prediction_source_sha256=calculated.next_source
    FROM calculated WHERE pick.id=calculated.id AND (
      pick.predicted_tier_odds IS DISTINCT FROM calculated.next_tier_odds
      OR pick.predicted_trade_value IS DISTINCT FROM calculated.next_value
      OR pick.predicted_value_bands IS DISTINCT FROM calculated.next_bands
      OR pick.prediction_details IS DISTINCT FROM calculated.next_details
      OR pick.prediction_version IS DISTINCT FROM calculated.next_prediction_version
      OR pick.prediction_source_sha256 IS DISTINCT FROM calculated.next_source)
    RETURNING pick.id
  )
  SELECT count(*) INTO updated FROM saved;
  PERFORM set_config('pancake.pick_slot_refresh','',true);
  IF updated>0 THEN
    INSERT INTO private.live_hint_broadcasts AS pending(transaction_id,topic,changes)
      VALUES(pg_current_xact_id(),'l1:league:'||p_league_id::text,jsonb_build_array(jsonb_build_object(
        'payload',jsonb_build_object('schema','public','table','draft_picks','eventType','UPDATE','commit_timestamp',clock_timestamp(),
          'new','{}'::jsonb,'old','{}'::jsonb,'errors','[]'::jsonb))))
      ON CONFLICT(transaction_id,topic) DO UPDATE SET changes=pending.changes||EXCLUDED.changes;
  END IF;
  RETURN jsonb_build_object('updated',updated,'priced',jsonb_array_length(p_price_rows));
END;
$$;


CREATE OR REPLACE FUNCTION private.ensure_pick_refresh_run(p_path text,p_revision text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO private.pick_refresh_runs(path,revision) VALUES(p_path,p_revision) ON CONFLICT(path,revision) DO NOTHING;
$$;


-- Admit one stable indexed page. A durable coordinator item continues the cursor only after this transaction commits.
CREATE OR REPLACE FUNCTION public.enqueue_pick_slot_projections()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE run_day date := (now() AT TIME ZONE 'America/New_York')::date; target uuid; new_units integer := 0;
  active integer; path_active integer; available integer; last_id uuid; scanned integer := 0; parent bigint; work bigint; has_more boolean;
BEGIN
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


-- Create or continue one source-version scan. Per-league items share the same queue and one background pick lease.
CREATE OR REPLACE FUNCTION public.enqueue_pick_prediction_refresh(p_source_version text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid; new_units integer := 0; active integer; path_active integer; available integer; last_id uuid; scanned integer := 0;
  parent bigint; work bigint; has_more boolean; current_source text;
BEGIN
  SELECT state.content_sha256 INTO current_source FROM private.trade_value_sync_state state WHERE state.id;
  IF current_source IS NULL OR current_source IS DISTINCT FROM p_source_version THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',false,'stale','source');
  END IF;
  PERFORM private.ensure_pick_refresh_run('source',p_source_version);
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF EXISTS(SELECT 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version AND scan_complete) THEN
    RETURN jsonb_build_object('queued',0,'scanComplete',true);
  END IF;
  SELECT count(*) INTO active FROM private.work_items item
    WHERE item.kind IN ('pick-slot-projections','pick-predictions') AND item.league_id IS NOT NULL
      AND item.status IN ('pending','running','failed');
  SELECT count(*) INTO path_active FROM private.work_items item
    WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL AND item.status IN ('pending','running','failed');
  available:=GREATEST(0,LEAST(32,64-active,32-path_active));
  IF available>0 THEN
    FOR target IN
      WITH page AS (
        SELECT league.id FROM public.leagues league
        JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=p_source_version
        WHERE EXISTS(SELECT 1 FROM public.league_seasons season WHERE season.league_id=league.id)
          AND (run.cursor IS NULL OR league.id>run.cursor)
        ORDER BY league.id LIMIT available+1
      ) SELECT id FROM page
    LOOP
      scanned:=scanned+1;
      EXIT WHEN scanned>available;
      last_id:=target;
      work:=private.work_enqueue('pick-predictions','source:'||p_source_version||':'||target::text,now(),
        jsonb_build_object('leagueId',target,'sourceVersion',p_source_version),target);
      IF work IS NOT NULL THEN
        new_units:=new_units+1;
        UPDATE private.pick_refresh_runs SET queued=pick_refresh_runs.queued+1,updated_at=now()
          WHERE path='source' AND revision=p_source_version;
      END IF;
    END LOOP;
    has_more:=scanned>available;
  ELSE
    has_more:=true;
  END IF;
  UPDATE private.pick_refresh_runs SET cursor=COALESCE(last_id,cursor),scan_complete=NOT has_more,
    continuation_seq=continuation_seq+1,updated_at=now(),last_progress_at=CASE WHEN new_units>0 THEN now() ELSE last_progress_at END
    WHERE path='source' AND revision=p_source_version;
  IF has_more THEN
    SELECT id INTO parent FROM private.work_items item
      WHERE item.kind='pick-predictions' AND item.league_id IS NULL AND item.status='running'
      ORDER BY item.id DESC LIMIT 1;
    PERFORM private.work_enqueue('pick-predictions',
      'source:'||p_source_version||':coordinator:'||COALESCE(parent,0)::text||':'||COALESCE(last_id,'00000000-0000-0000-0000-000000000000')::text,
      CASE WHEN available=0 THEN now()+interval '1 minute' ELSE now() END,
      jsonb_build_object('sourceVersion',p_source_version,'coordinator',true,'fromWorkId',COALESCE(parent,0),'after',last_id));
  END IF;
  RETURN jsonb_build_object('queued',new_units,'scanComplete',NOT has_more);
END;
$$;


CREATE OR REPLACE FUNCTION private.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text,p_unsupported text,p_error text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE; covered_path text; covered_revision text;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id;
  IF NOT FOUND OR item.kind NOT IN ('pick-slot-projections','pick-predictions') OR item.league_id IS NULL THEN RETURN; END IF;
  covered_path:=CASE WHEN item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END;
  covered_revision:=CASE WHEN covered_path='daily' THEN item.payload->>'day' ELSE item.payload->>'sourceVersion' END;
  IF covered_revision IS NULL THEN RETURN; END IF;
  PERFORM private.ensure_pick_refresh_run(covered_path,covered_revision);
  UPDATE private.pick_refresh_runs run SET
    processed=run.processed+1,
    unchanged=run.unchanged+CASE WHEN COALESCE(p_updated,0)=0 AND p_error IS NULL AND p_stale IS NULL AND p_unsupported IS NULL THEN 1 ELSE 0 END,
    stale=run.stale+CASE WHEN p_stale IS NOT NULL THEN 1 ELSE 0 END,
    failed=run.failed+CASE WHEN p_error IS NOT NULL THEN 1 ELSE 0 END,
    unsupported=run.unsupported+CASE WHEN p_unsupported IS NOT NULL THEN 1 ELSE 0 END,
    picks_changed=run.picks_changed+GREATEST(COALESCE(p_updated,0),0),
    bytes=run.bytes+GREATEST(COALESCE(p_bytes,0),0),
    duration_ms=run.duration_ms+GREATEST(COALESCE(p_duration_ms,0),0),
    -- Null and nonpositive CPU are unavailable, not zero-work evidence, including legacy direct calls.
    cpu_ms=CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN run.cpu_ms ELSE COALESCE(run.cpu_ms,0)+p_cpu_ms END,
    cpu_unavailable=run.cpu_unavailable+CASE WHEN p_cpu_ms IS NULL OR p_cpu_ms<=0 THEN 1 ELSE 0 END,
    retries=run.retries+CASE WHEN item.attempts>1 THEN 1 ELSE 0 END,
    last_progress_at=now(),updated_at=now()
    WHERE run.path=covered_path AND run.revision=covered_revision;

END;
$$;


CREATE OR REPLACE FUNCTION public.record_pick_work_outcome(
  p_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,left(p_error,1000));
END;
$$;


-- Attach one small due unit to the caller's existing lease. Coordinators and large leagues never join a batch.
-- The child keeps a null invocation key: the parent's key is unique, and the shared token identifies this attempt.
CREATE OR REPLACE FUNCTION public.claim_pick_work_batch(p_work_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_work_id) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM private.worker_controls control WHERE control.id
    AND (control.paused OR control.scheduler_level<>'normal')) THEN RETURN NULL; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') FOR UPDATE;
  IF NOT FOUND OR parent.league_id IS NULL
    OR (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=parent.league_id)>1000
    OR EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind IN ('pick-slot-projections','pick-predictions','pick-source-completion')
      AND running.status='running' AND running.lease_until>clock_timestamp() AND running.id<>parent.id
      AND running.lease_token IS DISTINCT FROM parent.lease_token)
    OR (SELECT count(*) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp()
      AND running.id<>parent.id AND running.kind NOT IN ('pick-slot-projections','pick-predictions','pick-source-completion'))>0
    OR (SELECT count(*) FROM private.work_items running WHERE running.status='running' AND running.lease_until>clock_timestamp())>=4
    THEN RETURN NULL; END IF;
  SELECT candidate.* INTO item FROM private.work_items candidate
    JOIN private.work_kinds candidate_kind ON candidate_kind.kind=candidate.kind AND candidate_kind.retired_at IS NULL
    WHERE candidate.kind IN ('pick-slot-projections','pick-predictions') AND candidate.league_id IS NOT NULL
      AND candidate.status IN ('pending','failed') AND candidate.due_at<=clock_timestamp()
      AND (SELECT count(*) FROM public.draft_picks pick WHERE pick.league_id=candidate.league_id)<=1000
    ORDER BY candidate_kind.last_claimed_at NULLS FIRST,candidate.due_at,candidate.id
    LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE private.work_items target SET status='running',attempts=target.attempts+1,
    lease_token=parent.lease_token,lease_until=parent.lease_until,invocation_key=NULL
    WHERE target.id=item.id AND target.status IN ('pending','failed') RETURNING * INTO item;
  UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=item.kind;

  RETURN to_jsonb(item);
END;
$$;


-- Commit the history cursor as a new durable unit before the current queue item succeeds.
CREATE OR REPLACE FUNCTION public.continue_pick_history(p_work_id bigint,p_after uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE item private.work_items%ROWTYPE;
BEGIN
  IF p_after IS NULL THEN RAISE EXCEPTION 'A history continuation needs its last completed pick.' USING ERRCODE='22023'; END IF;
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp()
    AND kind IN ('pick-slot-projections','pick-predictions') AND league_id IS NOT NULL;
  IF NOT FOUND OR NOT private.pick_work_lease_current(p_work_id,item.league_id,true) THEN
    RAISE EXCEPTION 'Pick work lease is no longer current.' USING ERRCODE='PT409';
  END IF;
  RETURN private.work_enqueue(item.kind,item.key||':history:'||p_after::text||':'||p_work_id::text,now(),
    item.payload||jsonb_build_object('historyAfter',p_after,'fromWorkId',p_work_id),item.league_id);
END;
$$;


CREATE OR REPLACE FUNCTION public.finish_pick_batch_item(
  p_work_id bigint,p_parent_work_id bigint,p_updated integer,p_bytes integer,p_duration_ms integer,p_cpu_ms integer,
  p_stale text DEFAULT NULL,p_unsupported text DEFAULT NULL,p_error text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent private.work_items%ROWTYPE; item private.work_items%ROWTYPE;
BEGIN
  IF NOT private.pick_work_lease_current(p_parent_work_id) THEN RETURN false; END IF;
  SELECT * INTO parent FROM private.work_items WHERE id=p_parent_work_id AND status='running' AND lease_until>clock_timestamp();
  SELECT * INTO item FROM private.work_items WHERE id=p_work_id AND status='running' AND lease_until>clock_timestamp();
  IF parent.id IS NULL OR item.id IS NULL OR item.lease_token IS DISTINCT FROM parent.lease_token THEN RETURN false; END IF;
  PERFORM private.record_pick_work_outcome(p_work_id,p_updated,p_bytes,p_duration_ms,p_cpu_ms,p_stale,p_unsupported,left(p_error,1000));
  RETURN private.work_finish(p_work_id,parent.lease_token,p_error);
END;
$$;


-- Queue the first missing trade instead of counting the whole history. The 25-trade reader continues as history commits.
CREATE OR REPLACE FUNCTION public.queue_trade_estimate_reanalysis(p_run text DEFAULT 'onenumber-trade-curve-v6')
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid;
BEGIN
  SELECT t.id INTO target FROM public.trades t WHERE t.status IN('pending','accepted','completed')
    AND NOT EXISTS(SELECT 1 FROM public.trade_estimate_history h WHERE h.trade_id=t.id AND h.formula_version=p_run)
    ORDER BY t.id LIMIT 1;
  IF target IS NULL THEN RETURN 0; END IF;
  PERFORM private.work_enqueue('trade-estimate','reanalysis:'||p_run||':'||target::text,now(),
    jsonb_build_object('reanalysisVersion','onenumber-trade-curve-v6','runVersion',p_run));
  RETURN 1;
END;
$$;


DROP FUNCTION public.complete_pick_prediction_refresh(text);

-- Complete a source only after its indexed scan and every league unit finish. A durable run row makes the release once-only.
CREATE OR REPLACE FUNCTION public.complete_pick_prediction_refresh(p_source_version text,p_work_id bigint DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run private.pick_refresh_runs%ROWTYPE; v_legacy boolean:=false; v_enqueued bigint;
BEGIN
  IF p_work_id IS NOT NULL AND (NOT private.pick_work_lease_current(p_work_id)
    OR NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.id=p_work_id AND item.kind='pick-predictions'))
    THEN RETURN false; END IF;
  PERFORM 1 FROM private.trade_value_sync_state WHERE id AND content_sha256=p_source_version FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_run FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version FOR UPDATE;
  IF NOT FOUND THEN
    v_legacy:=true;
    PERFORM private.ensure_pick_refresh_run('source',p_source_version);
    UPDATE private.pick_refresh_runs SET scan_complete=true WHERE path='source' AND revision=p_source_version;
  ELSE
    IF NOT v_run.scan_complete THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM private.work_items item WHERE item.kind='pick-predictions' AND item.league_id IS NOT NULL
      AND item.payload->>'sourceVersion'=p_source_version AND item.status<>'succeeded'
      AND (p_work_id IS NULL OR item.id<>p_work_id)) THEN
      RETURN false;
    END IF;
  END IF;
  IF v_run.rearmed_at IS NOT NULL THEN RETURN true; END IF;
  IF v_legacy AND EXISTS(SELECT 1 FROM public.draft_picks pick WHERE pick.round BETWEEN 1 AND 3
    AND EXISTS(SELECT 1 FROM public.league_seasons WHERE league_id=pick.league_id)
    AND pick.prediction_source_sha256 IS DISTINCT FROM p_source_version
    AND (EXISTS(SELECT 1 FROM public.snake_draft_picks slot WHERE slot.draft_pick_id=pick.id AND NOT EXISTS(SELECT 1 FROM public.drafts room WHERE room.id=slot.draft_id AND room.is_mock))
      OR (NOT pick.is_used AND pick.slot_projection_version='slot-sim-v1'
        AND cardinality(pick.projected_slot_odds)=(SELECT count(*) FROM public.league_members member WHERE member.league_id=pick.league_id)))) THEN
    RAISE EXCEPTION 'Every league pick must refresh before trade re-analysis.' USING ERRCODE='40001';
  END IF;
  -- The old worker has no run row or unit cursor, so its released full barrier remains the compatibility path.
  -- New workers prove coverage from their committed indexed units instead of rescanning every pick here.
  v_enqueued:=public.queue_trade_estimate_reanalysis('onenumber-trade-v1-picks-v1');
  UPDATE private.pick_refresh_runs SET rearmed_at=now(),completed_at=COALESCE(completed_at,now()),updated_at=now()
    WHERE path='source' AND revision=p_source_version AND rearmed_at IS NULL;
  IF NOT FOUND THEN RETURN true; END IF;
  PERFORM private.work_enqueue('pick-source-completion',p_source_version,now(),jsonb_build_object('sourceVersion',p_source_version));
  RETURN true;
END;
$$;


-- Page source-publication trade scans with a durable season cursor, rather than looping every scope in the source barrier.
CREATE OR REPLACE FUNCTION private.continue_pick_source_completion(p_source_version text,p_work_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE scope record; last_id uuid; scanned integer:=0; has_more boolean:=false; scan bigint;
BEGIN
  PERFORM 1 FROM private.pick_refresh_runs WHERE path='source' AND revision=p_source_version AND rearmed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  FOR scope IN
    WITH page AS (
      SELECT DISTINCT queued.league_id,queued.league_season_id,queued.version
      FROM private.screen_refresh_queue queued
      JOIN private.pick_refresh_runs run ON run.path='source' AND run.revision=p_source_version
      WHERE (run.downstream_cursor IS NULL OR queued.league_season_id>run.downstream_cursor)
        AND EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_season_id=queued.league_season_id
          AND trade.status IN ('pending','accepted'))
      ORDER BY queued.league_season_id LIMIT 33
    ) SELECT * FROM page
  LOOP
    scanned:=scanned+1;
    IF scanned>32 THEN has_more:=true; EXIT; END IF;
    last_id:=scope.league_season_id;
    scan:=private.work_enqueue('trade-revaluation-scan',scope.league_season_id::text||':source:'||p_source_version,now(),
      jsonb_build_object('revaluationScan',true,'leagueId',scope.league_id,'seasonId',scope.league_season_id,
        'version',scope.version,'sourcePublication',true,'sourceVersion',p_source_version),scope.league_id);
    IF scan IS NOT NULL THEN
      UPDATE private.trade_revaluation_schedule schedule SET next_allowed_at=now()
        FROM public.trades trade WHERE trade.id=schedule.trade_id AND trade.league_season_id=scope.league_season_id
        AND trade.status IN ('pending','accepted');
    END IF;
  END LOOP;
  UPDATE private.pick_refresh_runs SET downstream_cursor=COALESCE(last_id,downstream_cursor),updated_at=now()
    WHERE path='source' AND revision=p_source_version;
  IF has_more THEN
    PERFORM private.work_enqueue('pick-source-completion',p_source_version||':after:'||last_id::text||':'||p_work_id::text,now(),
      jsonb_build_object('sourceVersion',p_source_version,'fromWorkId',p_work_id));
  END IF;
END;
$$;


-- Canonical SQL source for private.work_claim.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_claim(p_limit integer DEFAULT 64)
RETURNS SETOF private.work_items LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_budget integer; v_count integer:=0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  FOR v_item IN SELECT * FROM private.work_items WHERE status='running' AND lease_until<=now()
    ORDER BY lease_until,id LIMIT 500 FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE private.work_items SET lease_until=now()+interval '1 second' WHERE id=v_item.id;
    PERFORM private.work_finish(v_item.id,v_item.lease_token,'Worker lease expired');
  END LOOP;
  v_budget:=greatest(0,least(p_limit,4-(SELECT count(*)::integer FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())));
  IF v_budget=0 THEN RETURN; END IF;
  WHILE v_count<v_budget LOOP
    SELECT item.* INTO v_item FROM private.work_items item
      JOIN private.work_kinds kind ON kind.kind=item.kind AND kind.retired_at IS NULL
      CROSS JOIN LATERAL (
        SELECT CASE WHEN item.kind='matchup-forecasts' THEN
          (EXISTS(SELECT 1 FROM private.forecast_refresh_requests WHERE available_at<=now())
            OR EXISTS(SELECT 1 FROM private.matchup_forecast_expiries WHERE available_at<=now()))
          AND NOT EXISTS(SELECT 1 FROM private.matchup_forecast_queue WHERE dirty AND available_at<=now()
            AND NOT private.matchup_forecast_refresh_pending(matchup_id)
            AND (claimed_at IS NULL OR claimed_at<now()-interval '3 minutes'))
          ELSE item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan',
            'pick-slot-projections','pick-predictions','pick-source-completion') END AS background
      ) priority
    WHERE item.status IN ('pending','failed') AND item.due_at<=now()
      AND (item.kind NOT IN('pick-slot-projections','pick-predictions','pick-source-completion') OR NOT EXISTS(
        SELECT 1 FROM private.work_items running_pick WHERE running_pick.kind IN('pick-slot-projections','pick-predictions','pick-source-completion')
          AND running_pick.status='running' AND running_pick.lease_until>clock_timestamp()))
      AND (item.kind NOT IN('forecast-inputs','notification-scan') OR
        (SELECT count(*) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<3)
      AND (item.kind<>'trade-revaluation' OR
        (NOT EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation'
          AND running.status='running' AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM item.league_id)
        AND NOT EXISTS(SELECT 1 FROM private.trade_revaluation_leagues pace WHERE pace.league_id=item.league_id AND pace.next_allowed_at>now())))
    ORDER BY CASE WHEN item.kind='live-poll' THEN 0 ELSE 1 END,priority.background,CASE WHEN priority.background THEN kind.last_claimed_at END NULLS FIRST,item.due_at,item.id
    LIMIT 1 FOR UPDATE OF item SKIP LOCKED;
    EXIT WHEN NOT FOUND;
    IF v_item.kind='trade-revaluation' THEN
      IF EXISTS(SELECT 1 FROM private.work_items running WHERE running.kind='trade-revaluation' AND running.status='running'
        AND running.lease_until>clock_timestamp() AND running.league_id IS NOT DISTINCT FROM v_item.league_id) THEN CONTINUE; END IF;
      IF v_item.league_id IS NOT NULL THEN
        INSERT INTO private.trade_revaluation_leagues AS pace(league_id,next_allowed_at)
          VALUES(v_item.league_id,clock_timestamp()+interval '1 minute')
          ON CONFLICT(league_id) DO UPDATE SET next_allowed_at=EXCLUDED.next_allowed_at
          WHERE pace.next_allowed_at<=clock_timestamp();
        IF NOT FOUND THEN CONTINUE; END IF;
      END IF;
    END IF;
    UPDATE private.work_items item SET status='running',attempts=attempts+1,
      lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+CASE WHEN item.kind='pre-tipoff-policy' THEN interval '45 seconds' ELSE interval '5 minutes' END,
      invocation_key=NULL
      WHERE item.id=v_item.id RETURNING item.* INTO v_item;
    IF FOUND THEN
      IF v_item.kind IN('trade-revaluation','trade-revaluation-check','trade-revaluation-scan','forecast-inputs','notification-scan','matchup-forecasts',
        'pick-slot-projections','pick-predictions','pick-source-completion') THEN
        UPDATE private.work_kinds SET last_claimed_at=clock_timestamp() WHERE kind=v_item.kind;
      END IF;
      RETURN NEXT v_item;
      v_count:=v_count+1;
    END IF;
  END LOOP;
END;
$$;


-- Canonical SQL source for private.work_execute.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_execute(p_id bigint,p_token uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE; v_function text; v_payload jsonb; v_tipoff timestamptz; v_scope text; v_chunk jsonb; v_claim jsonb; v_started timestamptz;
  v_previous text:=coalesce(current_setting('pancake.work_id',true),'');
BEGIN
  SELECT * INTO v_item FROM private.work_items WHERE id=p_id AND lease_token=p_token AND status='running' AND lease_until>now();
  IF NOT FOUND THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM private.work_kinds WHERE kind=v_item.kind AND retired_at IS NOT NULL) THEN
    UPDATE private.work_items SET status='dead',completed_at=clock_timestamp(),lease_token=NULL,lease_until=NULL,
      invocation_key=NULL,last_error='Work kind is retired' WHERE id=p_id AND lease_token=p_token;
    RETURN;
  END IF;
  SELECT function_name INTO v_function FROM private.work_kinds WHERE kind=v_item.kind;
  v_payload:=v_item.payload;
  IF v_item.kind='trade-revaluation' THEN
    v_payload:=(v_payload-'inputs')||'{"latestInputs":true}'::jsonb;
  END IF;
  IF v_item.kind IN ('forecast-inputs','refresh-views') THEN v_function:=NULL; END IF;
  IF v_item.kind='forecast-inputs' THEN
    v_started:=clock_timestamp();
    LOOP
      v_chunk:=private.complete_forecast_input_chunk();
      EXIT WHEN NOT (v_chunk->>'remaining')::boolean OR clock_timestamp()-v_started>=interval '1 second'
        OR private.turn_blocks_a_request();
    END LOOP;
    PERFORM private.work_finish(p_id,p_token);
    IF (v_chunk->>'remaining')::boolean THEN
      PERFORM private.work_enqueue('forecast-inputs',gen_random_uuid()::text,now(),'{"schedulerChunk":"forecasts"}');
    END IF;
    RETURN;
  END IF;
  IF v_item.kind='league-inventory-hint-drain' AND (v_payload->>'delay')::int=0 THEN v_function:=NULL; END IF;
  IF v_item.kind IN ('pre-tipoff','pre-tipoff-policy') THEN
    v_tipoff:=(v_payload->>'tipoffAt')::timestamptz;
    v_scope:=COALESCE(v_payload->>'leagueId','');
    IF v_tipoff<=now()-interval '1 minute' THEN RAISE EXCEPTION 'Tipoff window has closed'; END IF;
    INSERT INTO public.lineup_tipoff_dispatches(tipoff_at,scope,game_date) VALUES(v_tipoff,v_scope,(v_tipoff AT TIME ZONE 'America/New_York')::date) ON CONFLICT DO NOTHING;
    UPDATE public.lineup_tipoff_dispatches SET status='queued',token=p_token,attempts=attempts+1,
      lease_until=v_item.lease_until,error=NULL,input_revision=input_revision+(input_fingerprint IS DISTINCT FROM v_payload->>'fingerprint')::int,
      input_fingerprint=v_payload->>'fingerprint' WHERE tipoff_at=v_tipoff AND scope=v_scope;
    v_payload:=(v_payload-'fingerprint')||jsonb_build_object('token',p_token);
  END IF;
  IF v_function IS NOT NULL THEN
    PERFORM set_config('pancake.work_id',p_id::text,true);
    PERFORM public.invoke_edge_function(v_function,v_payload);
    PERFORM set_config('pancake.work_id',v_previous,true);
    RETURN;
  END IF;
  CASE v_item.kind
    WHEN 'refresh-views' THEN
      FOR v_claim IN SELECT value FROM jsonb_array_elements(public.view_refresh_work(p_params:='{"operation":"claim"}')) LOOP
        PERFORM public.view_refresh_work(p_league_id:=(v_claim->>'leagueId')::uuid,
          p_params:=v_claim||jsonb_build_object('operation','complete'));
      END LOOP;
    WHEN 'refresh-live-matchups' THEN PERFORM private.refresh_live_matchup_totals();
    WHEN 'trade-publication' THEN PERFORM private.publish_trade_changes((v_payload->>'publicationId')::uuid);
    WHEN 'pick-source-completion' THEN PERFORM private.continue_pick_source_completion((v_payload->>'sourceVersion')::text,p_id);
    WHEN 'setup-season-rollover' THEN PERFORM private.roll_setup_league_seasons(now());
    WHEN 'daily-stat-corrections' THEN PERFORM public.queue_daily_stat_corrections();
    WHEN 'missing-final-stats' THEN PERFORM private.reconcile_missing_final_stats(now(),(v_payload->>'beforeDate')::date);
    WHEN 'edge-invocation-reconcile' THEN PERFORM private.reconcile_edge_invocations();
    WHEN 'player-stats-hints' THEN PERFORM private.flush_player_stats_hints();
    WHEN 'league-inventory-hint-drain' THEN PERFORM private.flush_league_inventory_hints(1000);
    WHEN 'cleanup-trade-estimates' THEN PERFORM public.cleanup_trade_estimate_quotes();
    WHEN 'mock-room-expiry' THEN PERFORM public.expire_mock_draft_rooms();
    WHEN 'public-read-retention' THEN PERFORM public.public_prune_read_log();
    WHEN 'retention-prune' THEN PERFORM private.run_retention();
    ELSE RAISE EXCEPTION 'Unknown SQL work kind: %',v_item.kind;
  END CASE;
  PERFORM private.work_finish(p_id,p_token);
END;
$$;


-- Canonical SQL source for private.work_finish.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION private.work_finish(p_id bigint, p_token uuid, p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item private.work_items%ROWTYPE;
BEGIN
  UPDATE private.work_items SET
    status=CASE WHEN p_error IS NULL THEN 'succeeded'
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN 'failed'
      WHEN attempts>=3 THEN 'dead' ELSE 'failed' END,
    due_at=CASE WHEN p_error IS NULL THEN due_at
      WHEN kind='pre-tipoff-policy' THEN now()+interval '5 seconds'
      ELSE now()+make_interval(secs=>least(900,60*power(2,greatest(attempts-1,0))::int)) END,
    completed_at=CASE WHEN p_error IS NULL THEN now()
      WHEN kind='pre-tipoff-policy' AND (payload->>'tipoffAt')::timestamptz > now() THEN NULL
      WHEN attempts>=3 THEN now() ELSE NULL END,
    last_error=left(p_error,4000),lease_until=NULL,lease_token=NULL
  WHERE id=p_id AND status='running' AND lease_token=p_token AND lease_until>now()
  RETURNING * INTO v_item;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_item.status='succeeded' AND v_item.league_id IS NOT NULL
    AND v_item.kind IN ('pick-slot-projections','pick-predictions') THEN
    UPDATE private.pick_refresh_runs run SET completed_at=now(),updated_at=now()
      WHERE run.path=CASE WHEN v_item.kind='pick-slot-projections' THEN 'daily' ELSE 'source' END
      AND run.revision=CASE WHEN v_item.kind='pick-slot-projections' THEN v_item.payload->>'day' ELSE v_item.payload->>'sourceVersion' END
      AND run.scan_complete AND run.completed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM private.work_items pending WHERE pending.kind=v_item.kind
        AND pending.league_id IS NOT NULL AND pending.id<>v_item.id AND pending.status<>'succeeded'
        AND pending.payload->>CASE WHEN v_item.kind='pick-slot-projections' THEN 'day' ELSE 'sourceVersion' END=run.revision);
  END IF;
  IF v_item.status IN ('succeeded','dead') THEN
    INSERT INTO public.league_events(league_id,kind,summary,detail)
    VALUES(v_item.league_id,'work.'||v_item.status,
      v_item.kind||CASE WHEN p_error IS NULL THEN ' completed' ELSE ' failed after three attempts' END,
      jsonb_build_object('work_id',v_item.id,'kind',v_item.kind,'key',v_item.key,'attempts',v_item.attempts,'error',p_error));
  END IF;
  RETURN true;
END;
$$;


-- Bounded operational totals and explicit coverage state; individual simulation draws are never stored.
CREATE OR REPLACE FUNCTION public.pick_refresh_dashboard()
RETURNS TABLE(path text,revision text,queued bigint,processed bigint,unchanged bigint,stale bigint,overdue bigint,failed bigint,
  unsupported bigint,picks_changed bigint,bytes bigint,duration_ms bigint,cpu_ms bigint,cpu_unavailable bigint,retries bigint,queue_age_seconds double precision,
  scan_complete boolean,completed_at timestamptz,rearmed_at timestamptz,alert text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- Future deferrals stay visible in queue age, but only ready past-due work is overdue.
  SELECT run.path,run.revision,run.queued,run.processed,run.unchanged,run.stale,
    (SELECT count(*) FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
      AND item.league_id IS NOT NULL AND item.status IN ('pending','failed') AND item.due_at<=now()
      AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision)),
    -- cpu_ms sums only known measurements; cpu_unavailable counts units without a supported reading.
    run.failed,run.unsupported,run.picks_changed,run.bytes,run.duration_ms,run.cpu_ms,run.cpu_unavailable,run.retries,
    COALESCE((SELECT max(extract(epoch FROM now()-item.created_at)) FROM private.work_items item
      WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
        AND item.league_id IS NOT NULL AND item.status IN ('pending','failed')
        AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision)),0),
    run.scan_complete,run.completed_at,run.rearmed_at,
    CASE WHEN run.completed_at IS NULL AND run.created_at<now()-interval '20 hours' THEN 'missed-coverage'
      WHEN run.completed_at IS NULL AND run.last_progress_at<now()-interval '30 minutes' AND NOT EXISTS(
        SELECT 1 FROM private.work_items item WHERE item.kind=CASE WHEN run.path='daily' THEN 'pick-slot-projections' ELSE 'pick-predictions' END
          AND item.status='running' AND item.lease_until>now()
          AND (run.path='daily' AND item.payload->>'day'=run.revision OR run.path='source' AND item.payload->>'sourceVersion'=run.revision))
        THEN 'stalled-coverage' END
  FROM private.pick_refresh_runs run ORDER BY run.completed_at IS NOT NULL,run.created_at DESC LIMIT 100;
$$;


-- Persist one failed monitoring record per newly stale run; the ordinary queue item itself has already succeeded safely.
CREATE OR REPLACE FUNCTION public.record_pick_coverage_alerts()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE line record; recorded integer:=0;
BEGIN
  FOR line IN SELECT path,revision,alert FROM public.pick_refresh_dashboard() WHERE alert IS NOT NULL LOOP
    UPDATE private.pick_refresh_runs SET alert_state=line.alert,alerted_at=now(),updated_at=now()
      WHERE path=line.path AND revision=line.revision AND alert_state IS DISTINCT FROM line.alert;
    IF FOUND THEN
      INSERT INTO public.sync_runs(function_name,status,started_at,finished_at,rows_affected,error)
        VALUES('pick-coverage-alert','failed',now(),now(),0,
          left(line.alert||': '||line.path||' pick refresh '||line.revision,4000));
      recorded:=recorded+1;
    END IF;
  END LOOP;
  RETURN recorded;
END;
$$;


CREATE OR REPLACE FUNCTION private.retain_pick_refresh_runs(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout='100ms' SET statement_timeout='3s' AS $$
DECLARE count bigint;
BEGIN
  WITH victims AS (
    SELECT run.path,run.revision FROM private.pick_refresh_runs run
      WHERE COALESCE(run.completed_at,run.created_at)<p_now-interval '90 days'
        AND NOT EXISTS(SELECT 1 FROM private.work_items item WHERE item.status IN ('pending','running','failed')
          AND ((run.path='daily' AND item.kind='pick-slot-projections' AND item.payload->>'day'=run.revision)
            OR (run.path='source' AND item.kind IN ('pick-predictions','pick-source-completion') AND item.payload->>'sourceVersion'=run.revision)))
      ORDER BY COALESCE(run.completed_at,run.created_at),run.path,run.revision
      LIMIT 1000 FOR UPDATE OF run SKIP LOCKED
  ) DELETE FROM private.pick_refresh_runs run USING victims WHERE run.path=victims.path AND run.revision=victims.revision;
  GET DIAGNOSTICS count=ROW_COUNT;
  RETURN jsonb_build_object('private.pick_refresh_runs',count);
END;
$$;



REVOKE ALL ON FUNCTION public.get_pick_prediction_page(uuid,uuid,integer),public.save_pick_price_page(uuid,jsonb,timestamptz,text,text,bigint),
  public.enqueue_pick_prediction_refresh(text),public.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text),
  public.claim_pick_work_batch(bigint),public.continue_pick_history(bigint,uuid),public.finish_pick_batch_item(bigint,bigint,integer,integer,integer,integer,text,text,text),
  public.pick_refresh_dashboard(),public.record_pick_coverage_alerts()
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_prediction_page(uuid,uuid,integer),public.save_pick_price_page(uuid,jsonb,timestamptz,text,text,bigint),
  public.enqueue_pick_prediction_refresh(text),public.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text),
  public.claim_pick_work_batch(bigint),public.continue_pick_history(bigint,uuid),public.finish_pick_batch_item(bigint,bigint,integer,integer,integer,integer,text,text,text),
  public.pick_refresh_dashboard(),public.record_pick_coverage_alerts() TO service_role;
REVOKE ALL ON FUNCTION public.get_pick_prediction_inputs(uuid,text),public.get_pick_slot_inputs(uuid,boolean),
  public.complete_pick_prediction_refresh(text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_pick_prediction_inputs(uuid,text),public.get_pick_slot_inputs(uuid,boolean),
  public.complete_pick_prediction_refresh(text,bigint) TO service_role;
REVOKE ALL ON FUNCTION private.pick_pricing_inputs(uuid,uuid,integer,text),private.ensure_pick_refresh_run(text,text),
  private.record_pick_work_outcome(bigint,integer,integer,integer,integer,text,text,text),private.continue_pick_source_completion(text,bigint),
  private.pick_work_lease_current(bigint,uuid,boolean),private.retain_pick_refresh_runs(timestamptz) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
