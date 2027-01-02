BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.overnight_forecast_starts(p_matchup_id uuid)
RETURNS TABLE(game_id uuid,member_id uuid,player_id uuid)
LANGUAGE sql STABLE SET search_path='' AS $$
  -- Bound the schedule first. Most checks have no overnight game and need no lineup lookup.
  WITH live AS MATERIALIZED (
    SELECT m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,g.id,g.game_date,g.home_team,g.away_team
    FROM public.matchups m
    JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
    JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
    JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
    JOIN public.nba_games g ON g.season_year=s.season_year AND g.game_date BETWEEN w.week_start AND e.week_end
      AND g.game_date=(now() AT TIME ZONE 'America/New_York')::date-1
    WHERE m.id=p_matchup_id AND NOT m.is_finalized AND NOT m.is_voided
      AND g.status='InProgress' AND private.lineup_game_available(g.status,g.game_status_text)
      AND public.is_regular_season_game_id(g.nba_game_id)
  )
  SELECT g.id,l.member_id,l.player_id
  FROM live g
  JOIN public.weekly_lineups l ON l.league_id=g.league_id AND l.league_season_id=g.league_season_id AND l.game_date=g.game_date
    -- ANY keeps the date in the index condition instead of filtering both members' lineup histories.
    AND l.member_id=ANY(ARRAY[g.home_member_id,g.away_member_id]) AND l.slot_type NOT IN('BE','IR')
  JOIN public.roster_players r ON r.league_id=g.league_id AND r.league_season_id=g.league_season_id
    AND r.member_id=l.member_id AND r.player_id=l.player_id
  JOIN public.players p ON p.id=l.player_id AND p.nba_team IN(g.home_team,g.away_team);
$$;
REVOKE ALL ON FUNCTION private.overnight_forecast_starts(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.compute_matchup_forecast_context(p_matchup_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH context AS MATERIALIZED (
  SELECT m.*,s.season_year,w.week_start,e.week_end,l.scoring_settings,now() AS observed_at,
    (now() AT TIME ZONE 'America/New_York')::date AS today
  FROM public.matchups m
  JOIN public.leagues l ON l.id=m.league_id
  JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided
), roster AS MATERIALIZED (
  SELECT r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi,p.nba_team,p.eligible_positions,p.injury_status
  FROM context c JOIN public.roster_players r ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id
    AND r.member_id IN(c.home_member_id,c.away_member_id)
  JOIN public.players p ON p.id=r.player_id
), overnight AS MATERIALIZED (
  SELECT * FROM private.overnight_forecast_starts(p_matchup_id)
), games AS MATERIALIZED (
  SELECT g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
    g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds
  FROM context c JOIN public.nba_games g ON g.season_year=c.season_year
    AND g.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
    AND (g.game_date>=c.today OR g.id IN (SELECT game_id FROM overnight))
  WHERE public.is_regular_season_game_id(g.nba_game_id) AND private.lineup_game_available(g.status,g.game_status_text)
), projections AS (
  SELECT d.game_date AS requested_date,p.player_id,p.projection_fantasy_points,p.projection_source_label,
    p.projection_fetched_at,p.projection_date,p.projection_is_fresh
  FROM context c CROSS JOIN (SELECT DISTINCT game_date FROM games WHERE status<>'Final') d
  CROSS JOIN LATERAL public.get_league_projection_rows(c.league_id,c.season_year,d.game_date,'today',
    ARRAY(SELECT player_id FROM roster),100,0) p
  WHERE d.game_date>=c.today OR p.player_id IN (SELECT player_id FROM overnight)
)
SELECT jsonb_build_object(
  'matchupId',c.id,'observedAt',c.observed_at,'today',c.today,'weekEnd',c.week_end,'isFinalized',c.is_finalized,
  'teams',jsonb_build_array(jsonb_build_object('memberId',c.home_member_id,'currentPoints',COALESCE(c.home_points,0)),
    jsonb_build_object('memberId',c.away_member_id,'currentPoints',COALESCE(c.away_points,0))),
  'roster',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.member_id,r.player_id) FROM roster r),'[]'::jsonb),
  'games',COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.game_date,g.id) FROM games g),'[]'::jsonb),
  'projections',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.requested_date,p.player_id) FROM projections p),'[]'::jsonb),
  'lineups',COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',l.member_id,'player_id',l.player_id,
    'game_date',l.game_date,'slot_type',l.slot_type,'is_auto_set',l.is_auto_set) ORDER BY l.game_date,l.member_id,l.player_id)
    FROM public.weekly_lineups l WHERE l.league_season_id=c.league_season_id
      AND l.member_id IN(c.home_member_id,c.away_member_id) AND l.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
      AND (l.game_date>=c.today OR (l.member_id,l.player_id) IN (SELECT member_id,player_id FROM overnight))),'[]'::jsonb),
  'templates',COALESCE((SELECT jsonb_agg(jsonb_build_object('slot_type',t.slot_type,'slot_count',t.slot_count) ORDER BY t.slot_type)
    FROM public.lineup_slot_templates t WHERE t.league_id=c.league_id AND t.slot_type NOT IN('BE','IR')),'[]'::jsonb),
  'automaticMembers',COALESCE((SELECT jsonb_agg(s.member_id ORDER BY s.member_id)
    FROM public.lineup_optimizer_settings s WHERE s.league_season_id=c.league_season_id
      AND s.member_id IN(c.home_member_id,c.away_member_id) AND s.enabled),'[]'::jsonb),
  'previous',COALESCE((SELECT f.forecast FROM public.matchup_forecasts f WHERE f.matchup_id=c.id),'null'::jsonb)
) FROM context c;
$$;

CREATE OR REPLACE FUNCTION private.read_matchup_forecast_context(p_matchup_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH context AS MATERIALIZED (
  SELECT m.id,m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,m.home_points,m.away_points,m.is_finalized,
    s.season_year,w.week_start,e.week_end,now() AS observed_at,
    (now() AT TIME ZONE 'America/New_York')::date AS today
  FROM public.matchups m
  JOIN public.leagues l ON l.id=m.league_id
  JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided
), roster AS MATERIALIZED (
  SELECT r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi,p.nba_team,p.eligible_positions,p.injury_status
  FROM context c JOIN public.roster_players r ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id
    AND r.member_id IN(c.home_member_id,c.away_member_id)
  JOIN public.players p ON p.id=r.player_id
), overnight AS MATERIALIZED (
  SELECT * FROM private.overnight_forecast_starts(p_matchup_id)
), games AS MATERIALIZED (
  SELECT g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
    g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds
  FROM context c JOIN public.nba_games g ON g.season_year=c.season_year
    AND g.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
    AND (g.game_date>=c.today OR g.id IN (SELECT game_id FROM overnight))
  WHERE public.is_regular_season_game_id(g.nba_game_id) AND private.lineup_game_available(g.status,g.game_status_text)
), projections AS (
  SELECT p.game_date,item.ordinality,
    CASE WHEN item.value->>'projection_source_label'='Season Avg'
      THEN jsonb_set(item.value,'{projection_fantasy_points}',COALESCE(to_jsonb(a.fantasy_points),'null'::jsonb))
      ELSE item.value END AS projection
  FROM context c JOIN private.forecast_projection_inputs p ON p.matchup_id=c.id
  CROSS JOIN LATERAL jsonb_array_elements(p.rows) WITH ORDINALITY item(value,ordinality)
  LEFT JOIN private.forecast_season_points a ON a.league_id=c.league_id AND a.season_year=c.season_year
    AND a.player_id=(item.value->>'player_id')::uuid
  WHERE p.game_date IN (SELECT DISTINCT game_date FROM games WHERE status<>'Final')
    AND (p.game_date>=c.today OR (item.value->>'player_id')::uuid IN (SELECT player_id FROM overnight))
)
SELECT jsonb_build_object(
  'matchupId',c.id,'observedAt',c.observed_at,'today',c.today,'weekEnd',c.week_end,'isFinalized',c.is_finalized,
  'teams',jsonb_build_array(jsonb_build_object('memberId',c.home_member_id,'currentPoints',COALESCE(c.home_points,0)),
    jsonb_build_object('memberId',c.away_member_id,'currentPoints',COALESCE(c.away_points,0))),
  'roster',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.member_id,r.player_id) FROM roster r),'[]'::jsonb),
  'games',COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY g.game_date,g.id) FROM games g),'[]'::jsonb),
  'projections',COALESCE((SELECT jsonb_agg(p.projection ORDER BY p.game_date,p.ordinality) FROM projections p),'[]'::jsonb),
  'lineups',COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',l.member_id,'player_id',l.player_id,
    'game_date',l.game_date,'slot_type',l.slot_type,'is_auto_set',l.is_auto_set) ORDER BY l.game_date,l.member_id,l.player_id)
    FROM public.weekly_lineups l WHERE l.league_season_id=c.league_season_id
      AND l.member_id IN(c.home_member_id,c.away_member_id) AND l.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
      AND (l.game_date>=c.today OR (l.member_id,l.player_id) IN (SELECT member_id,player_id FROM overnight))),'[]'::jsonb),
  'templates',COALESCE((SELECT jsonb_agg(jsonb_build_object('slot_type',t.slot_type,'slot_count',t.slot_count) ORDER BY t.slot_type)
    FROM public.lineup_slot_templates t WHERE t.league_id=c.league_id AND t.slot_type NOT IN('BE','IR')),'[]'::jsonb),
  'automaticMembers',COALESCE((SELECT jsonb_agg(s.member_id ORDER BY s.member_id)
    FROM public.lineup_optimizer_settings s WHERE s.league_season_id=c.league_season_id
      AND s.member_id IN(c.home_member_id,c.away_member_id) AND s.enabled),'[]'::jsonb),
  'previous',COALESCE((SELECT f.forecast FROM public.matchup_forecasts f WHERE f.matchup_id=c.id),'null'::jsonb)
) FROM context c;
$$;

CREATE OR REPLACE FUNCTION private.matchup_forecast_inputs_ready(p_matchup_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH context AS MATERIALIZED (
  SELECT m.id,m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,s.season_year,
    w.week_start,e.week_end,md5(l.scoring_settings::text) AS scoring_hash,
    (now() AT TIME ZONE 'America/New_York')::date AS today,
    (SELECT revision FROM private.forecast_input_revisions WHERE kind='projection') AS projection_revision
  FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.leagues l ON l.id=m.league_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided
), players AS MATERIALIZED (
  SELECT r.player_id FROM context c JOIN public.roster_players r
    ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id
    AND r.member_id IN(c.home_member_id,c.away_member_id)
), roster AS (
  SELECT md5(COALESCE(string_agg(player_id::text,',' ORDER BY player_id),'')) AS fingerprint FROM players
)
SELECT EXISTS(SELECT 1 FROM context) AND NOT EXISTS (
  SELECT 1 FROM context c CROSS JOIN players r JOIN analytics.player_season_totals t
    ON t.player_id=r.player_id AND t.season_year=c.season_year
  LEFT JOIN private.forecast_season_points p ON p.league_id=c.league_id AND p.season_year=c.season_year AND p.player_id=r.player_id
  WHERE p.player_id IS NULL OR p.scoring_hash<>c.scoring_hash OR p.source_revision<>t.xmin::text
) AND NOT EXISTS (
  SELECT 1 FROM context c CROSS JOIN roster r JOIN public.nba_games g ON g.season_year=c.season_year
    AND g.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
    AND (g.game_date>=c.today OR g.id IN (SELECT game_id FROM private.overnight_forecast_starts(p_matchup_id)))
  LEFT JOIN private.forecast_projection_inputs p ON p.matchup_id=c.id AND p.game_date=g.game_date
  WHERE public.is_regular_season_game_id(g.nba_game_id) AND g.status<>'Final' AND private.lineup_game_available(g.status,g.game_status_text)
    AND (p.matchup_id IS NULL OR p.observed_date<>c.today OR p.revision<>c.projection_revision
      OR p.scoring_hash<>c.scoring_hash OR p.roster_hash<>r.fingerprint OR p.valid_until<=now())
);
$$;

CREATE OR REPLACE FUNCTION public.prepare_matchup_forecast_inputs(p_matchup_id uuid,p_game_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_ids uuid[]; v_roster_hash text;
  v_projection_revision bigint; v_dates date[]; v_game_date date; v_rows jsonb; v_expires timestamptz;
  v_today date:=(now() AT TIME ZONE 'America/New_York')::date;
BEGIN
  SELECT m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,s.season_year,
    w.week_start,e.week_end,l.scoring_settings,md5(l.scoring_settings::text) AS scoring_hash INTO c
  FROM public.matchups m JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.leagues l ON l.id=m.league_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  SELECT COALESCE(array_agg(player_id ORDER BY player_id),'{}'::uuid[]),
    md5(COALESCE(string_agg(player_id::text,',' ORDER BY player_id),'')) INTO v_ids,v_roster_hash
  FROM public.roster_players WHERE league_id=c.league_id AND league_season_id=c.league_season_id
    AND member_id IN(c.home_member_id,c.away_member_id);
  SELECT revision INTO STRICT v_projection_revision FROM private.forecast_input_revisions WHERE kind='projection';
  SELECT COALESCE(array_agg(DISTINCT g.game_date ORDER BY g.game_date),'{}'::date[]) INTO v_dates
  FROM public.nba_games g WHERE g.season_year=c.season_year
    AND g.game_date BETWEEN GREATEST(c.week_start,v_today-1) AND c.week_end
    AND (g.game_date>=v_today OR g.id IN (SELECT game_id FROM private.overnight_forecast_starts(p_matchup_id)))
    AND public.is_regular_season_game_id(g.nba_game_id) AND g.status<>'Final' AND private.lineup_game_available(g.status,g.game_status_text);
  IF p_game_date IS NULL THEN
    INSERT INTO private.forecast_season_points AS stored(league_id,season_year,player_id,scoring_hash,source_revision,fantasy_points)
    SELECT c.league_id,c.season_year,a.player_id,c.scoring_hash,t.xmin::text,
      public.projection_stat_fantasy_points(a.avg_points,a.avg_rebounds,a.avg_assists,a.avg_steals,a.avg_blocks,
        a.avg_three_pointers_made,a.avg_turnovers,a.avg_field_goals_made,a.avg_field_goals_attempted,
        a.avg_free_throws_made,a.avg_free_throws_attempted,
        CASE WHEN a.games_played>0 THEN a.double_doubles::numeric/a.games_played ELSE 0 END,
        CASE WHEN a.games_played>0 THEN a.triple_doubles::numeric/a.games_played ELSE 0 END,c.scoring_settings)
    FROM public.mv_player_season_averages a JOIN analytics.player_season_totals t USING(player_id,season_year)
    LEFT JOIN private.forecast_season_points existing ON existing.league_id=c.league_id
      AND existing.season_year=a.season_year AND existing.player_id=a.player_id
    WHERE a.player_id=ANY(v_ids) AND a.season_year=c.season_year
      AND (existing.player_id IS NULL OR existing.scoring_hash IS DISTINCT FROM c.scoring_hash OR existing.source_revision IS DISTINCT FROM t.xmin::text)
    ORDER BY a.player_id
    ON CONFLICT(league_id,season_year,player_id) DO UPDATE SET scoring_hash=EXCLUDED.scoring_hash,
      source_revision=EXCLUDED.source_revision,fantasy_points=EXCLUDED.fantasy_points;
    DELETE FROM private.forecast_projection_inputs p WHERE p.matchup_id=p_matchup_id AND p.game_date<v_today AND p.game_date<>ALL(v_dates);
  END IF;
  SELECT COALESCE(array_agg(d.game_date ORDER BY d.game_date),'{}'::date[]) INTO v_dates
  FROM unnest(v_dates) d(game_date)
  LEFT JOIN private.forecast_projection_inputs p ON p.matchup_id=p_matchup_id AND p.game_date=d.game_date
  WHERE (p_game_date IS NULL OR d.game_date=p_game_date)
    AND (p.matchup_id IS NULL OR p.observed_date<>v_today OR p.revision<>v_projection_revision
      OR p.scoring_hash<>c.scoring_hash OR p.roster_hash<>v_roster_hash OR p.valid_until<=now());
  IF cardinality(v_dates)=0 THEN RETURN '[]'::jsonb; END IF;
  SELECT LEAST((v_today+1)::timestamp AT TIME ZONE 'America/New_York',
    (SELECT min(g.game_time) FROM public.nba_games g WHERE g.season_year=c.season_year AND g.game_time>now()),
    (SELECT min(g.started_at) FROM public.nba_games g WHERE g.season_year=c.season_year AND g.started_at>now()),
    (SELECT min(r.fetched_at+interval '36 hours') FROM public.sleeper_projection_rows r WHERE r.player_id=ANY(v_ids) AND r.fetched_at+interval '36 hours'>now()),
    (SELECT min(r.fetched_at+CASE WHEN r.projection_type='daily' THEN interval '36 hours' ELSE interval '8 days' END)
      FROM public.fantasypros_projection_rows r WHERE r.player_id=ANY(v_ids)
        AND r.fetched_at+CASE WHEN r.projection_type='daily' THEN interval '36 hours' ELSE interval '8 days' END>now())) INTO v_expires;
  FOREACH v_game_date IN ARRAY v_dates LOOP
    SELECT COALESCE(jsonb_agg(jsonb_build_object('requested_date',v_game_date,'player_id',p.player_id,
      'projection_fantasy_points',p.projection_fantasy_points,'projection_source_label',p.projection_source_label,
      'projection_fetched_at',p.projection_fetched_at,'projection_date',p.projection_date,
      'projection_is_fresh',p.projection_is_fresh) ORDER BY p.player_id),'[]'::jsonb) INTO v_rows
    FROM public.get_league_projection_rows(c.league_id,c.season_year,v_game_date,'today',v_ids,100,0) p;
    INSERT INTO private.forecast_projection_inputs AS stored(matchup_id,game_date,observed_date,revision,scoring_hash,roster_hash,valid_until,rows)
      VALUES(p_matchup_id,v_game_date,v_today,v_projection_revision,c.scoring_hash,v_roster_hash,v_expires,v_rows)
    ON CONFLICT(matchup_id,game_date) DO UPDATE SET observed_date=EXCLUDED.observed_date,revision=EXCLUDED.revision,
      scoring_hash=EXCLUDED.scoring_hash,roster_hash=EXCLUDED.roster_hash,valid_until=EXCLUDED.valid_until,rows=EXCLUDED.rows
      WHERE ROW(stored.observed_date,stored.revision,stored.scoring_hash,stored.roster_hash,stored.valid_until,stored.rows)
        IS DISTINCT FROM ROW(EXCLUDED.observed_date,EXCLUDED.revision,EXCLUDED.scoring_hash,EXCLUDED.roster_hash,EXCLUDED.valid_until,EXCLUDED.rows);
  END LOOP;
  RETURN '[]'::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION private.matchup_forecast_input_fingerprint(p_matchup_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
WITH context AS MATERIALIZED (
  SELECT m.id,m.league_id,m.league_season_id,m.home_member_id,m.away_member_id,m.home_points,m.away_points,m.is_finalized,
    s.season_year,m.week_number,COALESCE(m.end_week_number,m.week_number) AS end_week_number,w.week_start,e.week_end,l.scoring_settings,
    (now() AT TIME ZONE 'America/New_York')::date AS today
  FROM public.matchups m JOIN public.leagues l ON l.id=m.league_id
  JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=m.week_number
  JOIN public.season_weeks e ON e.season_year=s.season_year AND e.week_number=COALESCE(m.end_week_number,m.week_number)
  WHERE m.id=p_matchup_id AND NOT m.is_voided
), roster AS MATERIALIZED (
  SELECT r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi,p.nba_team,p.eligible_positions,p.injury_status
  FROM context c JOIN public.roster_players r ON r.league_id=c.league_id AND r.league_season_id=c.league_season_id
    AND r.member_id IN(c.home_member_id,c.away_member_id)
  JOIN public.players p ON p.id=r.player_id
), overnight AS MATERIALIZED (
  SELECT * FROM private.overnight_forecast_starts(p_matchup_id)
), games AS MATERIALIZED (
  SELECT g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
    g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds,
    (g.game_date>=c.today OR g.id IN (SELECT game_id FROM overnight)) AS in_window,
    private.lineup_game_available(g.status,g.game_status_text) AS available,
    EXISTS(SELECT 1 FROM roster r WHERE r.nba_team IN(g.home_team,g.away_team)) AS rostered
  FROM context c JOIN public.nba_games g ON g.season_year=c.season_year
    AND g.game_date BETWEEN c.week_start AND c.week_end
  WHERE public.is_regular_season_game_id(g.nba_game_id)
), freshness AS MATERIALIZED (
  SELECT 'sleeper' AS source,r.id::text AS id,r.fetched_at+interval '36 hours' AS expires
  FROM context c JOIN public.sleeper_projection_rows r ON r.season_year=c.season_year
    AND r.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
    AND (r.game_date>=c.today OR r.player_id IN (SELECT player_id FROM overnight))
  WHERE r.player_id IN(SELECT player_id FROM roster)
  UNION ALL
  SELECT 'fantasypros',r.id::text,r.fetched_at+CASE WHEN r.projection_type='daily' THEN interval '36 hours' ELSE interval '8 days' END
  FROM context c JOIN public.fantasypros_projection_rows r
    ON r.projection_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
      AND (r.projection_date>=c.today OR r.player_id IN (SELECT player_id FROM overnight))
      OR r.season_year=c.season_year AND r.projection_type<>'daily'
        AND (r.week_number IS NULL OR r.week_number BETWEEN c.week_number AND c.end_week_number)
  JOIN public.projection_sync_runs run ON run.id=r.run_id AND run.source='fantasypros'
    AND run.status='success' AND run.completed_at IS NOT NULL
  WHERE r.match_status='matched' AND r.player_id IN(SELECT player_id FROM roster)
)
SELECT jsonb_build_object(
  'inputs',md5(jsonb_build_object(
    'context',to_jsonb(c),
    'revisions',(SELECT jsonb_object_agg(kind,revision) FROM private.forecast_input_revisions WHERE kind IN('source','history')),
    'roster',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.member_id,r.player_id) FROM roster r),
    -- An empty schedule is itself a missing input, even if neither roster has a game today.
    'hasSchedule',EXISTS(SELECT 1 FROM games WHERE available AND in_window),
    'games',(SELECT jsonb_agg(jsonb_build_array(g.id,g.game_date,g.home_team,g.away_team,g.status,g.game_time,g.started_at,
      COALESCE(g.game_time<=now(),false) OR COALESCE(g.started_at<=now(),false)) ORDER BY g.game_date,g.id)
      FROM games g WHERE g.rostered AND g.available AND g.in_window),
    -- Only scoring columns, not minutes, on-court indicators or feed bookkeeping, affect fantasy points.
    'stats',(SELECT jsonb_agg(jsonb_build_array(s.game_id,s.player_id,s.did_not_play,s.points,s.rebounds,s.assists,
      s.steals,s.blocks,s.turnovers,s.three_pointers_made,s.field_goals_made,s.field_goals_attempted,
      s.free_throws_made,s.free_throws_attempted,s.double_double,s.triple_double) ORDER BY s.game_id,s.player_id)
      FROM public.player_game_stats s JOIN games g ON g.id=s.game_id WHERE s.player_id IN(SELECT player_id FROM roster)),
    'lineups',(SELECT jsonb_agg(jsonb_build_array(l.member_id,l.player_id,l.game_date,l.slot_type,l.is_auto_set)
      ORDER BY l.game_date,l.member_id,l.player_id) FROM public.weekly_lineups l
      WHERE l.league_season_id=c.league_season_id AND l.member_id IN(c.home_member_id,c.away_member_id)
        AND l.game_date BETWEEN GREATEST(c.week_start,c.today-1) AND c.week_end
        AND (l.game_date>=c.today OR (l.member_id,l.player_id) IN (SELECT member_id,player_id FROM overnight))),
    'templates',(SELECT jsonb_agg(jsonb_build_array(t.slot_type,t.slot_count) ORDER BY t.slot_type)
      FROM public.lineup_slot_templates t WHERE t.league_id=c.league_id AND t.slot_type NOT IN('BE','IR')),
    'automaticMembers',(SELECT jsonb_agg(s.member_id ORDER BY s.member_id) FROM public.lineup_optimizer_settings s
      WHERE s.league_season_id=c.league_season_id AND s.member_id IN(c.home_member_id,c.away_member_id) AND s.enabled),
    'freshness',(SELECT jsonb_agg(jsonb_build_array(f.source,f.id,f.expires>=now()) ORDER BY f.source,f.id) FROM freshness f)
  )::text),
  'clock',md5(COALESCE((SELECT jsonb_agg(jsonb_build_array(g.id,
    private.forecast_clock_phase(GREATEST(g.live_scoreboard_elapsed_seconds,g.live_stats_elapsed_seconds)))
    ORDER BY g.id) FROM games g WHERE g.status='InProgress' AND g.rostered AND g.available AND g.in_window)::text,'')),
  -- Match the worker's maximum validity, but never cross a tipoff, day change or source expiry.
  'validUntil',LEAST(now()+interval '6 hours',(c.today+1)::timestamp AT TIME ZONE 'America/New_York',
    (SELECT min(g.game_time) FROM games g WHERE g.rostered AND g.available AND g.in_window AND g.game_time>now()),
    (SELECT min(g.started_at) FROM games g WHERE g.rostered AND g.available AND g.in_window AND g.started_at>now()),
    (SELECT min(f.expires) FROM freshness f WHERE f.expires>=now()))
) FROM context c;
$$;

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

  INSERT INTO private.forecast_refresh_requests AS request(scope,league_id,matchup_id,available_at)
  SELECT 'matchup:'||m.id,m.league_id,m.id,now()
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

COMMIT;
