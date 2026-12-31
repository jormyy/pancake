-- Regression for Players 7-day and 15-day stats window scoring parity and speed:
-- 1) public.player_window_averages inlines 13-weight league scoring with per-game
--    ROUND(..., 2) parity against public.v_fantasy_points, preserves non-002%
--    regular-season game IDs, and returns NULL avg_fantasy_points when p_league_id
--    is NULL or hidden by RLS, without per-stat v_fantasy_points buffer amplification.
-- 2) public.view_player_search handles p_stats_days IS NOT NULL via a fast JSONB
--    window map + inline 5-tier projection loader across all 13 sort modes and
--    pagination without falling into the generic fallback or calling get_league_projection_rows.
\set ON_ERROR_STOP on
BEGIN;
\ir ../rules-support.sql

CREATE TEMP TABLE pws_fixture AS
  SELECT * FROM pg_temp.rules_fixture(2, public.current_season_year_et());
CREATE TEMP TABLE pws_hidden_fixture AS
  SELECT * FROM pg_temp.rules_fixture(2, public.current_season_year_et());

-- Exercise all 13 scoring weights, including 3-decimal weights, FG/FT, and DD/TD bonuses.
UPDATE public.leagues
SET scoring_settings = jsonb_build_object(
  'points', 1.005,
  'rebounds', 1.255,
  'assists', 1.505,
  'steals', 3.125,
  'blocks', 2.875,
  'turnovers', -1.375,
  'three_pointers_made', 0.625,
  'field_goals_made', 0.333,
  'field_goals_attempted', -0.111,
  'free_throws_made', 0.222,
  'free_throws_attempted', -0.055,
  'double_double', 1.777,
  'triple_double', 3.333
)
WHERE id = (SELECT league_id FROM pws_fixture);

-- Ensure a second league using only FantasyPros-supported weights exists for 5-tier projection parity.
CREATE TEMP TABLE pws_fp_fixture AS
  SELECT * FROM pg_temp.rules_fixture(2, public.current_season_year_et());
UPDATE public.leagues
SET scoring_settings = jsonb_build_object(
  'points', 1,
  'rebounds', 1.2,
  'assists', 1.5,
  'steals', 3,
  'blocks', 3,
  'turnovers', -1,
  'three_pointers_made', 0.5,
  'double_double', 2,
  'triple_double', 4
)
WHERE id = (SELECT league_id FROM pws_fp_fixture);
INSERT INTO public.league_members(league_id, user_id, role, team_name)
SELECT fp.league_id, f.user_ids[1], 'manager', 'Shared User'
FROM pws_fp_fixture fp CROSS JOIN pws_fixture f;

CREATE TEMP TABLE pws_players (
  idx int PRIMARY KEY,
  id uuid DEFAULT gen_random_uuid(),
  tag text NOT NULL
);

-- The pool makes per-stat lookups expensive even though only the spotlight players
-- need distinct projection and sorting cases.
INSERT INTO pws_players(idx, tag)
VALUES
  (1, 'sleeper'),
  (2, 'fp_daily'),
  (3, 'fp_weekly'),
  (4, 'internal'),
  (5, 'season_avg'),
  (6, 'zero_games'),
  (7, 'null_birthdate'),
  (8, 'legacy_id_only');
INSERT INTO pws_players(idx, tag)
SELECT n, 'pool_' || n FROM generate_series(9, 60) n;

INSERT INTO public.players(
  id, first_name, last_name, position, eligible_positions, nba_team,
  status, years_exp, dynasty_rank, dynasty_rank_source, birthdate
)
SELECT
  id,
  'WinSpeed',
  lpad(idx::text, 2, '0') || '_' || tag,
  (ARRAY['PG','SG','SF','PF','C'])[1 + (idx % 5)]::public.nba_position,
  ARRAY[(ARRAY['PG','SG','SF','PF','C'])[1 + (idx % 5)]],
  CASE WHEN idx % 2 = 0 THEN 'BOS' ELSE 'NYK' END,
  'Active',
  idx % 5,
  CASE WHEN idx <= 5 THEN idx * 10 WHEN idx = 6 THEN NULL ELSE 100 + idx END,
  CASE WHEN idx = 6 THEN NULL ELSE 'hashtagbasketball.com' END,
  CASE WHEN tag = 'null_birthdate' THEN NULL ELSE DATE '1990-01-01' + (idx * 90) END
FROM pws_players;

-- Ensure a season week covers today (Eastern) for weekly/internal projection tiers.
DO $$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/New_York')::date;
  v_season int := public.current_season_year_et();
  v_week int;
BEGIN
  SELECT week_number INTO v_week
  FROM public.season_weeks
  WHERE season_year = v_season AND week_start <= v_today AND week_end >= v_today
  LIMIT 1;
  IF v_week IS NULL THEN
    SELECT COALESCE(max(week_number), 0) + 1 INTO v_week
    FROM public.season_weeks WHERE season_year = v_season;
    INSERT INTO public.season_weeks(season_year, week_number, week_start, week_end)
    VALUES (v_season, v_week, v_today - 3, v_today + 3);
  END IF;
  PERFORM set_config('pws.week_number', v_week::text, true);
END $$;

-- Create 6 regular-season games in the 7-day window (including one non-002% historical-format ID),
-- 1 game in the 15-day-only range (d10), 1 preseason 001 game (must be excluded), and 1 upcoming game tomorrow (delta = +1).
CREATE TEMP TABLE pws_games (
  tag text PRIMARY KEY,
  id uuid DEFAULT gen_random_uuid(),
  delta int NOT NULL,
  game_code text NOT NULL,
  status text NOT NULL
);

INSERT INTO pws_games(tag, delta, game_code, status) VALUES
  ('d0', 0, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d1', -1, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d2', -2, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d3', -3, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d4', -4, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d5_legacy', -5, '202603010BOS_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8), 'Final'),
  ('d10', -10, '002' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('d2_pre', -2, '001' || replace(gen_random_uuid()::text, '-', ''), 'Final'),
  ('upcoming', 1, '002' || replace(gen_random_uuid()::text, '-', ''), 'Scheduled');

INSERT INTO public.nba_games(
  id, nba_game_id, season_year, week_number, game_date, game_time, home_team, away_team, status
)
SELECT
  g.id,
  g.game_code,
  public.current_season_year_et(),
  current_setting('pws.week_number')::int,
  (now() AT TIME ZONE 'America/New_York')::date + g.delta,
  CASE WHEN g.tag = 'upcoming' THEN now() + interval '24 hours' ELSE now() - interval '2 hours' END,
  'BOS',
  'NYK',
  g.status
FROM pws_games g;

-- Populate box scores for players 1..5, 7, 9..60 across the 6 recent regular-season games + d10 + preseason,
-- and player 8 ONLY in the non-002% regular-season game (d5_legacy). Player 6 stays at 0 games.
INSERT INTO public.player_game_stats(
  player_id, game_id, season_year, week_number,
  minutes_played, points, rebounds, assists, steals, blocks, turnovers,
  three_pointers_made, field_goals_made, field_goals_attempted,
  free_throws_made, free_throws_attempted,
  double_double, triple_double, did_not_play
)
SELECT
  p.id,
  g.id,
  public.current_season_year_et(),
  current_setting('pws.week_number')::int,
  18 + (p.idx % 20),
  10 + ((p.idx * 7 + abs(g.delta) * 3) % 30),
  2 + ((p.idx * 3 + abs(g.delta)) % 12),
  1 + ((p.idx * 5 + abs(g.delta)) % 11),
  (p.idx + abs(g.delta)) % 4,
  (p.idx + abs(g.delta) * 2) % 3,
  1 + ((p.idx + abs(g.delta)) % 5),
  (p.idx + abs(g.delta)) % 6,
  5 + (p.idx % 8),
  12 + (p.idx % 10),
  3 + (p.idx % 6),
  4 + (p.idx % 7),
  (p.idx % 3 = 0),
  (p.idx % 7 = 0),
  false
FROM pws_players p
CROSS JOIN pws_games g
WHERE g.tag <> 'upcoming'
  AND (
    (p.tag NOT IN ('zero_games', 'legacy_id_only'))
    OR (p.tag = 'legacy_id_only' AND g.tag = 'd5_legacy')
  );

-- Seed all 5 projection tiers for players 1..5 (next upcoming game).
INSERT INTO public.sleeper_projection_rows(
  player_id, source_game_id, sleeper_id, season_year, week_number, game_date,
  team, opponent, points, rebounds, assists, steals, blocks, three_pointers_made,
  turnovers, field_goals_made, field_goals_attempted, free_throws_made,
  free_throws_attempted, three_pointers_attempted, minutes,
  double_doubles, triple_doubles, last_modified, fetched_at
)
SELECT
  p.id, 'pws-sleeper-1', 'slp-1', public.current_season_year_et(),
  current_setting('pws.week_number')::int,
  (now() AT TIME ZONE 'America/New_York')::date + 1,
  'NYK', 'BOS', 28.5, 7.2, 6.4, 1.8, 0.9, 3.1, 2.4, 10, 20, 5, 6, 8, 36.0, 0.4, 0.1, 1, now()
FROM pws_players p WHERE p.tag = 'sleeper';

CREATE TEMP TABLE pws_runs (kind text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO pws_runs(kind) VALUES ('daily'), ('weekly_avg');

INSERT INTO public.projection_sync_runs(
  id, source, projection_type, source_url, season_year, week_number,
  projection_date, started_at, completed_at, status, row_count, matched_count
)
SELECT
  r.id, 'fantasypros', r.kind,
  CASE r.kind WHEN 'daily' THEN 'https://www.fantasypros.com/nba/projections/daily-overall.php'
              ELSE 'https://www.fantasypros.com/nba/projections/avg-overall.php' END,
  public.current_season_year_et(),
  current_setting('pws.week_number')::int,
  CASE r.kind WHEN 'daily' THEN (now() AT TIME ZONE 'America/New_York')::date ELSE NULL END,
  now() - interval '5 minutes', now() - interval '4 minutes', 'success', 1, 1
FROM pws_runs r;

INSERT INTO public.fantasypros_projection_rows(
  run_id, projection_type, source_url, source_row_number, season_year, week_number,
  projection_date, fetched_at, source_player_name, normalized_player_name,
  source_team, player_id, match_status, points, rebounds, assists, steals, blocks,
  three_pointers_made, turnovers, minutes, source_status
)
SELECT
  r.id, r.kind,
  CASE r.kind WHEN 'daily' THEN 'https://www.fantasypros.com/nba/projections/daily-overall.php'
              ELSE 'https://www.fantasypros.com/nba/projections/avg-overall.php' END,
  1, public.current_season_year_et(), current_setting('pws.week_number')::int,
  CASE r.kind WHEN 'daily' THEN (now() AT TIME ZONE 'America/New_York')::date ELSE NULL END,
  now() - interval '4 minutes', 'WinSpeed', 'winspeed',
  CASE r.kind WHEN 'daily' THEN 'BOS' ELSE 'NYK' END,
  p.id, 'matched',
  CASE r.kind WHEN 'daily' THEN 24.0 ELSE 19.5 END,
  10.5, 4.2, 1.5, 1.1, 2.3, 2.1, 33.5, 'Healthy'
FROM pws_runs r
JOIN pws_players p ON (r.kind = 'daily' AND p.tag = 'fp_daily')
                   OR (r.kind = 'weekly_avg' AND p.tag = 'fp_weekly');

INSERT INTO public.player_projections(
  player_id, season_year, week_number, projected_minutes, projected_stat_points,
  projected_rebounds, projected_assists, projected_steals, projected_blocks,
  projected_three_pointers_made, projected_turnovers,
  projected_field_goals_made, projected_field_goals_attempted,
  projected_free_throws_made, projected_free_throws_attempted, fetched_at
)
SELECT
  p.id, public.current_season_year_et(), current_setting('pws.week_number')::int,
  29.0, 17.5, 8.0, 3.5, 1.2, 1.4, 1.5, 1.8, 7, 14, 2, 3, now()
FROM pws_players p WHERE p.tag = 'internal';

-- Earlier recipes can leave thousands of pages with zero estimated rows after rollback.
-- Autovacuum cannot see this uncommitted fixture, so give both window queries its counts.
ANALYZE public.players, public.nba_games, public.player_game_stats;

GRANT SELECT ON pws_fixture, pws_hidden_fixture, pws_fp_fixture, pws_players TO authenticated;

SET LOCAL ROLE authenticated;

DO $$
DECLARE
  f record;
  hf record;
  fpf record;
  all_ids uuid[];
  spot_ids uuid[];
  legacy_id uuid;
  zero_id uuid;
  sleeper_id uuid;
  win_days int;
  diff_count int;
  stat_diffs int;
  sort_col text;
  sort_dir text;
  ref_order uuid[];
  got_order uuid[];
  paged_order uuid[];
  proj_diffs int;
  plan_json jsonb;
  pwa_buffers bigint;
  vps_buffers bigint;
BEGIN
  SELECT * INTO f FROM pws_fixture;
  SELECT * INTO hf FROM pws_hidden_fixture;
  SELECT * INTO fpf FROM pws_fp_fixture;
  SELECT array_agg(id ORDER BY idx) INTO all_ids FROM pws_players;
  SELECT array_agg(id ORDER BY idx) INTO spot_ids FROM pws_players WHERE idx <= 8;
  SELECT id INTO legacy_id FROM pws_players WHERE tag = 'legacy_id_only';
  SELECT id INTO zero_id FROM pws_players WHERE tag = 'zero_games';
  SELECT id INTO sleeper_id FROM pws_players WHERE tag = 'sleeper';

  PERFORM set_config('request.jwt.claim.sub', f.user_ids[1]::text, true);

  -- 1. Exact 13-weight per-game ROUND(..., 2) parity against v_fantasy_points for 7d and 15d.
  FOREACH win_days IN ARRAY ARRAY[7, 15] LOOP
    SELECT count(*) INTO diff_count FROM (
      (
        SELECT * FROM public.player_window_averages(f.league_id, win_days, all_ids)
        EXCEPT
        SELECT s.player_id, public.current_season_year_et(), round(avg(fp.fantasy_points), 2),
          round(avg(s.points), 1), round(avg(s.rebounds), 1), round(avg(s.assists), 1),
          round(avg(s.steals), 2), round(avg(s.blocks), 2), round(avg(s.turnovers), 2),
          round(avg(s.three_pointers_made), 2), round(avg(s.minutes_played), 1), count(*)::integer
        FROM (SELECT public.stats_window(win_days) AS dates) w
        JOIN public.nba_games g ON g.game_date BETWEEN (w.dates->>'startDate')::date AND (w.dates->>'endDate')::date
          AND public.is_regular_season_game_id(g.nba_game_id)
        JOIN public.player_game_stats s ON s.game_id = g.id AND NOT s.did_not_play
        LEFT JOIN public.v_fantasy_points fp ON fp.stat_id = s.id AND fp.league_id = f.league_id
        WHERE s.player_id = ANY(all_ids)
        GROUP BY s.player_id
      )
      UNION ALL
      (
        SELECT s.player_id, public.current_season_year_et(), round(avg(fp.fantasy_points), 2),
          round(avg(s.points), 1), round(avg(s.rebounds), 1), round(avg(s.assists), 1),
          round(avg(s.steals), 2), round(avg(s.blocks), 2), round(avg(s.turnovers), 2),
          round(avg(s.three_pointers_made), 2), round(avg(s.minutes_played), 1), count(*)::integer
        FROM (SELECT public.stats_window(win_days) AS dates) w
        JOIN public.nba_games g ON g.game_date BETWEEN (w.dates->>'startDate')::date AND (w.dates->>'endDate')::date
          AND public.is_regular_season_game_id(g.nba_game_id)
        JOIN public.player_game_stats s ON s.game_id = g.id AND NOT s.did_not_play
        LEFT JOIN public.v_fantasy_points fp ON fp.stat_id = s.id AND fp.league_id = f.league_id
        WHERE s.player_id = ANY(all_ids)
        GROUP BY s.player_id
        EXCEPT
        SELECT * FROM public.player_window_averages(f.league_id, win_days, all_ids)
      )
    ) diffs;
    PERFORM pg_temp.check_rules(diff_count = 0, format('%sd player_window_averages matches v_fantasy_points across all 13 weights', win_days));
  END LOOP;

  PERFORM pg_temp.check_rules(
    (SELECT games_played = 6 FROM public.player_window_averages(f.league_id, 7, ARRAY[sleeper_id]))
    AND (SELECT games_played = 7 FROM public.player_window_averages(f.league_id, 15, ARRAY[sleeper_id])),
    '15d includes d10 game (7 GP) while 7d excludes d10 (6 GP)'
  );

  -- 2. Non-002% regular-season game ID is preserved in player_window_averages.
  PERFORM pg_temp.check_rules(
    (SELECT games_played = 1 AND avg_fantasy_points IS NOT NULL
     FROM public.player_window_averages(f.league_id, 7, ARRAY[legacy_id])),
    'non-002% regular-season game ID remains included via is_regular_season_game_id'
  );

  -- 3. NULL league_id and RLS-hidden league return stat averages with NULL avg_fantasy_points.
  PERFORM pg_temp.check_rules(
    (SELECT count(*) = 59 AND bool_and(avg_fantasy_points IS NULL AND avg_points IS NOT NULL)
     FROM public.player_window_averages(NULL, 7, all_ids)),
    'NULL league_id returns stat rows with NULL avg_fantasy_points'
  );
  PERFORM pg_temp.check_rules(
    (SELECT count(*) = 59 AND bool_and(avg_fantasy_points IS NULL AND avg_points IS NOT NULL)
     FROM public.player_window_averages(hf.league_id, 7, all_ids)),
    'RLS-hidden league returns stat rows with NULL avg_fantasy_points'
  );

  -- 4. Windowed view_player_search matches reference ordering for all 13 sort modes and directions.
  FOREACH sort_col IN ARRAY ARRAY['fpts','min','pts','reb','ast','stl','blk','tpm','to','gp','dynasty','age','draft_age'] LOOP
    FOREACH sort_dir IN ARRAY ARRAY['asc','desc'] LOOP
      SELECT array_agg(r.id ORDER BY r.ord) INTO got_order
      FROM public.view_player_search(
        p_league_id := f.league_id,
        p_include_player_ids := spot_ids,
        p_sort_by := sort_col,
        p_sort_dir := sort_dir,
        p_limit := 20,
        p_offset := 0,
        p_stats_days := 7
      ) WITH ORDINALITY AS r(
        id, display_name, nba_team, "position", eligible_positions, status, injury_status,
        headshot_url, nba_id, years_exp, avg_fantasy_points, avg_points, avg_rebounds,
        avg_assists, avg_steals, avg_blocks, avg_turnovers, avg_three_pointers_made,
        avg_minutes_played, games_played, projection_fantasy_points, projection_source,
        projection_source_label, projection_view, projection_fetched_at, projection_date,
        projection_opponent, projection_minutes, projection_points, projection_rebounds,
        projection_assists, projection_steals, projection_blocks,
        projection_three_pointers_made, projection_turnovers, projection_status,
        stats_season_year, career_regular_season_games, birthdate, age,
        injury_reason, injury_expected_return, ord
      );

      SELECT array_agg(id ORDER BY rn) INTO ref_order
      FROM (
        SELECT p.id, row_number() OVER (
          ORDER BY
            CASE WHEN sort_col = 'dynasty' THEN p.dynasty_rank END ASC NULLS LAST,
            CASE WHEN sort_col = 'dynasty' AND p.dynasty_rank IS NULL THEN w.avg_fantasy_points END DESC NULLS LAST,
            CASE WHEN sort_col = 'fpts' AND sort_dir = 'asc' THEN w.avg_fantasy_points END ASC NULLS LAST,
            CASE WHEN sort_col = 'fpts' AND sort_dir <> 'asc' THEN w.avg_fantasy_points END DESC NULLS LAST,
            CASE WHEN sort_col = 'min' AND sort_dir = 'asc' THEN COALESCE(w.avg_minutes_played, 0) END ASC,
            CASE WHEN sort_col = 'min' AND sort_dir <> 'asc' THEN COALESCE(w.avg_minutes_played, 0) END DESC,
            CASE WHEN sort_col = 'pts' AND sort_dir = 'asc' THEN COALESCE(w.avg_points, 0) END ASC,
            CASE WHEN sort_col = 'pts' AND sort_dir <> 'asc' THEN COALESCE(w.avg_points, 0) END DESC,
            CASE WHEN sort_col = 'reb' AND sort_dir = 'asc' THEN COALESCE(w.avg_rebounds, 0) END ASC,
            CASE WHEN sort_col = 'reb' AND sort_dir <> 'asc' THEN COALESCE(w.avg_rebounds, 0) END DESC,
            CASE WHEN sort_col = 'ast' AND sort_dir = 'asc' THEN COALESCE(w.avg_assists, 0) END ASC,
            CASE WHEN sort_col = 'ast' AND sort_dir <> 'asc' THEN COALESCE(w.avg_assists, 0) END DESC,
            CASE WHEN sort_col = 'stl' AND sort_dir = 'asc' THEN COALESCE(w.avg_steals, 0) END ASC,
            CASE WHEN sort_col = 'stl' AND sort_dir <> 'asc' THEN COALESCE(w.avg_steals, 0) END DESC,
            CASE WHEN sort_col = 'blk' AND sort_dir = 'asc' THEN COALESCE(w.avg_blocks, 0) END ASC,
            CASE WHEN sort_col = 'blk' AND sort_dir <> 'asc' THEN COALESCE(w.avg_blocks, 0) END DESC,
            CASE WHEN sort_col = 'tpm' AND sort_dir = 'asc' THEN COALESCE(w.avg_three_pointers_made, 0) END ASC,
            CASE WHEN sort_col = 'tpm' AND sort_dir <> 'asc' THEN COALESCE(w.avg_three_pointers_made, 0) END DESC,
            CASE WHEN sort_col = 'to' AND sort_dir = 'asc' THEN COALESCE(w.avg_turnovers, 0) END ASC,
            CASE WHEN sort_col = 'to' AND sort_dir <> 'asc' THEN COALESCE(w.avg_turnovers, 0) END DESC,
            CASE WHEN sort_col = 'gp' AND sort_dir = 'asc' THEN COALESCE(w.games_played, 0) END ASC,
            CASE WHEN sort_col = 'gp' AND sort_dir <> 'asc' THEN COALESCE(w.games_played, 0) END DESC,
            CASE WHEN sort_col = 'draft_age' THEN array_position(spot_ids, p.id) END,
            CASE WHEN sort_col = 'age' AND sort_dir = 'asc' THEN p.birthdate END DESC NULLS LAST,
            CASE WHEN sort_col = 'age' AND sort_dir <> 'asc' THEN p.birthdate END ASC NULLS LAST,
            COALESCE(p.display_name, concat_ws(' ', p.first_name, p.last_name)) ASC,
            p.id ASC
        ) AS rn
        FROM public.players p
        LEFT JOIN public.player_window_averages(f.league_id, 7, spot_ids) w ON w.player_id = p.id
        WHERE p.id = ANY(spot_ids)
      ) ordered;

      PERFORM pg_temp.check_rules(got_order = ref_order, format('windowed sort matches reference: %s %s', sort_col, sort_dir));
    END LOOP;
  END LOOP;

  -- 4b. Windowed view_player_search returns all 10 stat columns matching player_window_averages
  --     and preserves order across p_offset > 0 pagination for both 7d and 15d.
  FOREACH win_days IN ARRAY ARRAY[7, 15] LOOP
    SELECT count(*) INTO stat_diffs
    FROM (
      SELECT
        v.id, v.avg_fantasy_points, v.avg_points, v.avg_rebounds, v.avg_assists,
        v.avg_steals, v.avg_blocks, v.avg_turnovers, v.avg_three_pointers_made,
        v.avg_minutes_played, v.games_played
      FROM public.view_player_search(
        p_league_id := f.league_id,
        p_include_player_ids := spot_ids,
        p_limit := 20,
        p_stats_days := win_days
      ) v
      FULL OUTER JOIN (
        SELECT
          p.id, w.avg_fantasy_points, w.avg_points, w.avg_rebounds, w.avg_assists,
          w.avg_steals, w.avg_blocks, w.avg_turnovers, w.avg_three_pointers_made,
          w.avg_minutes_played, COALESCE(w.games_played, 0) AS games_played
        FROM public.players p
        LEFT JOIN public.player_window_averages(f.league_id, win_days, spot_ids) w ON w.player_id = p.id
        WHERE p.id = ANY(spot_ids)
      ) ref ON ref.id = v.id
      WHERE (
        v.avg_fantasy_points, v.avg_points, v.avg_rebounds, v.avg_assists,
        v.avg_steals, v.avg_blocks, v.avg_turnovers, v.avg_three_pointers_made,
        v.avg_minutes_played, v.games_played
      ) IS DISTINCT FROM (
        ref.avg_fantasy_points, ref.avg_points, ref.avg_rebounds, ref.avg_assists,
        ref.avg_steals, ref.avg_blocks, ref.avg_turnovers, ref.avg_three_pointers_made,
        ref.avg_minutes_played, ref.games_played
      )
    ) mismatches;
    PERFORM pg_temp.check_rules(stat_diffs = 0, format('%sd view_player_search returns exact 10 windowed stat columns', win_days));

    SELECT array_agg(r.id ORDER BY r.ord) INTO ref_order
    FROM public.view_player_search(
      p_league_id := f.league_id, p_include_player_ids := spot_ids,
      p_sort_by := 'fpts', p_sort_dir := 'desc', p_limit := 20, p_offset := 0, p_stats_days := win_days
    ) WITH ORDINALITY AS r(
      id, display_name, nba_team, "position", eligible_positions, status, injury_status,
      headshot_url, nba_id, years_exp, avg_fantasy_points, avg_points, avg_rebounds,
      avg_assists, avg_steals, avg_blocks, avg_turnovers, avg_three_pointers_made,
      avg_minutes_played, games_played, projection_fantasy_points, projection_source,
      projection_source_label, projection_view, projection_fetched_at, projection_date,
      projection_opponent, projection_minutes, projection_points, projection_rebounds,
      projection_assists, projection_steals, projection_blocks,
      projection_three_pointers_made, projection_turnovers, projection_status,
      stats_season_year, career_regular_season_games, birthdate, age,
      injury_reason, injury_expected_return, ord
    );

    SELECT array_agg(id ORDER BY page, ord) INTO paged_order
    FROM (
      SELECT 1 AS page, r.ord, r.id FROM public.view_player_search(
        p_league_id := f.league_id, p_include_player_ids := spot_ids,
        p_sort_by := 'fpts', p_sort_dir := 'desc', p_limit := 3, p_offset := 0, p_stats_days := win_days
      ) WITH ORDINALITY AS r(
        id, display_name, nba_team, "position", eligible_positions, status, injury_status,
        headshot_url, nba_id, years_exp, avg_fantasy_points, avg_points, avg_rebounds,
        avg_assists, avg_steals, avg_blocks, avg_turnovers, avg_three_pointers_made,
        avg_minutes_played, games_played, projection_fantasy_points, projection_source,
        projection_source_label, projection_view, projection_fetched_at, projection_date,
        projection_opponent, projection_minutes, projection_points, projection_rebounds,
        projection_assists, projection_steals, projection_blocks,
        projection_three_pointers_made, projection_turnovers, projection_status,
        stats_season_year, career_regular_season_games, birthdate, age,
        injury_reason, injury_expected_return, ord
      )
      UNION ALL
      SELECT 2, r.ord, r.id FROM public.view_player_search(
        p_league_id := f.league_id, p_include_player_ids := spot_ids,
        p_sort_by := 'fpts', p_sort_dir := 'desc', p_limit := 3, p_offset := 3, p_stats_days := win_days
      ) WITH ORDINALITY AS r(
        id, display_name, nba_team, "position", eligible_positions, status, injury_status,
        headshot_url, nba_id, years_exp, avg_fantasy_points, avg_points, avg_rebounds,
        avg_assists, avg_steals, avg_blocks, avg_turnovers, avg_three_pointers_made,
        avg_minutes_played, games_played, projection_fantasy_points, projection_source,
        projection_source_label, projection_view, projection_fetched_at, projection_date,
        projection_opponent, projection_minutes, projection_points, projection_rebounds,
        projection_assists, projection_steals, projection_blocks,
        projection_three_pointers_made, projection_turnovers, projection_status,
        stats_season_year, career_regular_season_games, birthdate, age,
        injury_reason, injury_expected_return, ord
      )
      UNION ALL
      SELECT 3, r.ord, r.id FROM public.view_player_search(
        p_league_id := f.league_id, p_include_player_ids := spot_ids,
        p_sort_by := 'fpts', p_sort_dir := 'desc', p_limit := 3, p_offset := 6, p_stats_days := win_days
      ) WITH ORDINALITY AS r(
        id, display_name, nba_team, "position", eligible_positions, status, injury_status,
        headshot_url, nba_id, years_exp, avg_fantasy_points, avg_points, avg_rebounds,
        avg_assists, avg_steals, avg_blocks, avg_turnovers, avg_three_pointers_made,
        avg_minutes_played, games_played, projection_fantasy_points, projection_source,
        projection_source_label, projection_view, projection_fetched_at, projection_date,
        projection_opponent, projection_minutes, projection_points, projection_rebounds,
        projection_assists, projection_steals, projection_blocks,
        projection_three_pointers_made, projection_turnovers, projection_status,
        stats_season_year, career_regular_season_games, birthdate, age,
        injury_reason, injury_expected_return, ord
      )
    ) pages;
    PERFORM pg_temp.check_rules(paged_order = ref_order, format('%sd view_player_search pagination (p_offset > 0) matches full order', win_days));
  END LOOP;

  -- 5. Zero-game player has games_played = 0 and NULL averages; NULL league_id and
  --    RLS-hidden league yield NULL fantasy points and NULL projections in 7d and 15d.
  PERFORM pg_temp.check_rules(
    (SELECT games_played = 0 AND avg_fantasy_points IS NULL AND avg_points IS NULL
     FROM public.view_player_search(p_league_id := f.league_id, p_include_player_ids := ARRAY[zero_id], p_stats_days := 7)),
    '0-game windowed player has games_played = 0 and NULL averages'
  );
  PERFORM pg_temp.check_rules(
    (SELECT count(*) = 8 AND bool_and(avg_fantasy_points IS NULL AND projection_source IS NULL)
     FROM public.view_player_search(p_league_id := NULL, p_include_player_ids := spot_ids, p_stats_days := 7)),
    'windowed search with NULL league_id returns NULL fantasy points and NULL projections'
  );
  FOREACH win_days IN ARRAY ARRAY[7, 15] LOOP
    PERFORM pg_temp.check_rules(
      (SELECT
         count(*) = 8
         AND count(*) FILTER (WHERE id <> zero_id AND avg_points IS NOT NULL AND games_played > 0) = 7
         AND count(*) FILTER (WHERE id = zero_id AND avg_points IS NULL AND games_played = 0) = 1
         AND bool_and(
           avg_fantasy_points IS NULL
           AND projection_fantasy_points IS NULL
           AND projection_source IS NULL
           AND projection_source_label IS NULL
           AND projection_view IS NULL
           AND projection_fetched_at IS NULL
           AND projection_date IS NULL
           AND projection_opponent IS NULL
           AND projection_minutes IS NULL
           AND projection_points IS NULL
           AND projection_rebounds IS NULL
           AND projection_assists IS NULL
           AND projection_steals IS NULL
           AND projection_blocks IS NULL
           AND projection_three_pointers_made IS NULL
           AND projection_turnovers IS NULL
           AND projection_status IS NULL
         )
       FROM public.view_player_search(p_league_id := hf.league_id, p_include_player_ids := spot_ids, p_stats_days := win_days)),
      format('%sd view_player_search with RLS-hidden league hides fantasy points and all projections', win_days)
    );
  END LOOP;

  -- 6. Inline 5-tier projection loader in windowed branch matches get_league_projection_rows(today)
  --    across sleeper, fantasypros_daily, fantasypros_weekly_avg, internal, and season_avg.
  SELECT count(*) INTO proj_diffs
  FROM (
    SELECT
      v.id, v.projection_source, v.projection_source_label, v.projection_view,
      v.projection_fantasy_points, v.projection_date, v.projection_opponent,
      v.projection_minutes, v.projection_points, v.projection_rebounds,
      v.projection_assists, v.projection_steals, v.projection_blocks,
      v.projection_three_pointers_made, v.projection_turnovers, v.projection_status
    FROM public.view_player_search(
      p_league_id := fpf.league_id,
      p_include_player_ids := spot_ids,
      p_limit := 20,
      p_stats_days := 7
    ) v
    FULL OUTER JOIN public.get_league_projection_rows(
      fpf.league_id,
      public.current_season_year_et(),
      (timezone('America/New_York', now()))::date,
      'today',
      spot_ids,
      20,
      0
    ) p ON p.player_id = v.id
    WHERE (
      v.projection_source, v.projection_source_label, v.projection_view,
      v.projection_fantasy_points, v.projection_date, v.projection_opponent,
      v.projection_minutes, v.projection_points, v.projection_rebounds,
      v.projection_assists, v.projection_steals, v.projection_blocks,
      v.projection_three_pointers_made, v.projection_turnovers, v.projection_status
    ) IS DISTINCT FROM (
      p.projection_source, p.projection_source_label, p.projection_view,
      p.projection_fantasy_points, p.projection_date, p.next_game_opponent,
      p.projection_minutes, p.projection_points, p.projection_rebounds,
      p.projection_assists, p.projection_steals, p.projection_blocks,
      p.projection_three_pointers_made, p.projection_turnovers, p.projection_status
    )
  ) mismatches;
  PERFORM pg_temp.check_rules(proj_diffs = 0, 'windowed 5-tier inline projections match get_league_projection_rows across all 5 tiers');
  PERFORM pg_temp.check_rules(
    (SELECT array_agg(DISTINCT projection_source ORDER BY projection_source)
     FROM public.view_player_search(p_league_id := fpf.league_id, p_include_player_ids := spot_ids, p_limit := 20, p_stats_days := 7)
     WHERE projection_source IS NOT NULL)
    = ARRAY['fantasypros_daily','fantasypros_weekly_avg','internal','season_avg','sleeper'],
    'all 5 projection tiers exercised in windowed search'
  );

  -- 7. Warm catalog and plan caches with the real default (NULL ids). Count both
  --    hits and reads so cached pages still cost a buffer.
  PERFORM count(*) FROM public.player_window_averages(f.league_id, 7, NULL);
  EXECUTE format('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM public.player_window_averages(%L::uuid, 7, NULL)', f.league_id)
    INTO plan_json;
  pwa_buffers := (plan_json->0->'Plan'->>'Shared Hit Blocks')::bigint
               + (plan_json->0->'Plan'->>'Shared Read Blocks')::bigint;
  PERFORM pg_temp.check_rules(
    pwa_buffers < 500,
    format('player_window_averages avoids v_fantasy_points buffer amplification (%s < 500)', pwa_buffers)
  );

  PERFORM count(*) FROM public.view_player_search(p_league_id := f.league_id, p_limit := 20, p_stats_days := 7);
  EXECUTE format('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM public.view_player_search(p_league_id := %L::uuid, p_limit := 20, p_stats_days := 7)', f.league_id)
    INTO plan_json;
  vps_buffers := (plan_json->0->'Plan'->>'Shared Hit Blocks')::bigint
               + (plan_json->0->'Plan'->>'Shared Read Blocks')::bigint;
  PERFORM pg_temp.check_rules(
    vps_buffers < 800,
    format('windowed view_player_search stays within buffer budget (%s < 800 buffers)', vps_buffers)
  );
END $$;

-- 8. On compact tables even the old scoring self-join can fit under the budget.
-- Remove both fallbacks only after measuring the real authenticated queries.
RESET ROLE;
REVOKE SELECT ON public.v_fantasy_points FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.get_league_projection_rows(uuid, int, date, text, uuid[], int, int) FROM authenticated;
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  fpf record;
  spot_ids uuid[];
  win_days int;
  tiers text[];
BEGIN
  SELECT * INTO fpf FROM pws_fp_fixture;
  SELECT array_agg(id ORDER BY idx) INTO spot_ids FROM pws_players WHERE idx <= 8;
  PERFORM set_config('request.jwt.claim.sub', (SELECT user_ids[1]::text FROM pws_fixture), true);

  PERFORM pg_temp.check_rules(
    (SELECT count(w.avg_fantasy_points) = 59
     FROM public.player_window_averages((SELECT league_id FROM pws_fixture), 7, NULL) w
     JOIN pws_players p ON p.id = w.player_id),
    'unfiltered player_window_averages scores the fixture without v_fantasy_points'
  );

  FOREACH win_days IN ARRAY ARRAY[7, 15] LOOP
    SELECT array_agg(DISTINCT projection_source ORDER BY projection_source) INTO tiers
    FROM public.view_player_search(
      p_league_id := fpf.league_id,
      p_include_player_ids := spot_ids,
      p_limit := 20,
      p_stats_days := win_days
    )
    WHERE projection_source IS NOT NULL;

    PERFORM pg_temp.check_rules(
      tiers = ARRAY['fantasypros_daily','fantasypros_weekly_avg','internal','season_avg','sleeper'],
      format('%sd view_player_search bypasses get_league_projection_rows and resolves all 5 tiers inline', win_days)
    );
  END LOOP;
END $$;

RESET ROLE;
SELECT count(*) AS passed_checks FROM rules_checks;
SELECT label AS passed FROM rules_checks WHERE label LIKE '%buffer%' ORDER BY label;
ROLLBACK;
