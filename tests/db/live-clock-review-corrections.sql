-- Covers bounded same-source live clock review corrections (LAC@IND foul-reset-LAC clip)
-- while preserving strict rollback protection across sources, periods, timestamps, and unversioned calls.
BEGIN;
DO $$
DECLARE
  v_game uuid := gen_random_uuid();
  v_gordon uuid := gen_random_uuid();
  v_oubre uuid := gen_random_uuid();
  v_provider text := '002-synthetic-clock-review-' || v_game;
  v_t0 timestamptz := clock_timestamp() - interval '5 minutes';
  v_stats_r195 jsonb;
  v_stats_r197 jsonb;
  v_stats_bad jsonb;
  v_changed integer;
  v_audit_before integer;
  v_boundary_game uuid := gen_random_uuid();
  v_boundary_provider text := '002-synthetic-clock-boundary-' || v_boundary_game;
  v_boundary_stats jsonb;
  v_unversioned_game uuid := gen_random_uuid();
  v_unversioned_provider text := '002-synthetic-unversioned-' || v_unversioned_game;
BEGIN
  INSERT INTO public.players(id, first_name, last_name)
    VALUES (v_gordon, 'Aaron', 'Gordon'), (v_oubre, 'Kelly', 'Oubre');
  INSERT INTO public.nba_games(id, nba_game_id, season_year, week_number, game_date, home_team, away_team, status)
    VALUES (v_game, v_provider, 3997, 10, '3997-01-01', 'IND', 'LAC', 'InProgress'),
           (v_unversioned_game, v_unversioned_provider, 3997, 10, '3997-01-03', 'IND', 'LAC', 'InProgress');

  v_stats_r195 := jsonb_build_array(
    jsonb_build_object('player_id', v_gordon, 'game_id', v_game, 'is_home', false, 'points', 17, 'personal_fouls', 4, 'did_not_play', false),
    jsonb_build_object('player_id', v_oubre, 'game_id', v_game, 'is_home', true, 'points', 13, 'personal_fouls', 2, 'did_not_play', false)
  );
  v_stats_r197 := jsonb_build_array(
    jsonb_build_object('player_id', v_gordon, 'game_id', v_game, 'is_home', false, 'points', 17, 'personal_fouls', 3, 'did_not_play', false),
    jsonb_build_object('player_id', v_oubre, 'game_id', v_game, 'is_home', true, 'points', 13, 'personal_fouls', 3, 'did_not_play', false)
  );
  v_stats_bad := jsonb_build_array(
    jsonb_build_object('player_id', v_gordon, 'game_id', v_game, 'is_home', false, 'points', 9, 'personal_fouls', 1, 'did_not_play', false),
    jsonb_build_object('player_id', v_oubre, 'game_id', v_game, 'is_home', true, 'points', 8, 'personal_fouls', 1, 'did_not_play', false)
  );

  -- Fresh session with unset GUCs: direct unversioned calls must reject even a 1s rollback.
  PERFORM public.save_live_scoreboard_atomic(v_unversioned_game, v_unversioned_provider, 'InProgress', 68, 82, 'Q3 5:31', 1829);
  IF public.save_live_scoreboard_atomic(v_unversioned_game, v_unversioned_provider, 'InProgress', 60, 80, 'Q3 5:32', 1828) THEN
    RAISE EXCEPTION 'Fresh-session unversioned scoreboard allowed 1s rollback';
  END IF;
  PERFORM public.save_live_game_stats_atomic(v_unversioned_game, v_unversioned_provider,
    jsonb_build_array(jsonb_build_object('player_id', v_gordon, 'game_id', v_unversioned_game, 'is_home', false, 'points', 17, 'personal_fouls', 4, 'did_not_play', false)),
    1829);
  IF public.save_live_game_stats_atomic(v_unversioned_game, v_unversioned_provider,
    jsonb_build_array(jsonb_build_object('player_id', v_gordon, 'game_id', v_unversioned_game, 'is_home', false, 'points', 9, 'personal_fouls', 1, 'did_not_play', false)),
    1828) <> 0 THEN
    RAISE EXCEPTION 'Fresh-session unversioned live stats allowed 1s rollback';
  END IF;

  -- Round 195: NBA Q3 5:31 (elapsed 1829), Gordon 4 fouls / Oubre 2 fouls.
  v_changed := public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0, 'elapsed_seconds', 1829,
    'status', 'InProgress', 'home_score', 68, 'away_score', 82, 'status_text', 'Q3 5:31',
    'stats', v_stats_r195, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF v_changed <> 2 THEN
    RAISE EXCEPTION 'Round 195 did not save initial stats (changed=%)', v_changed;
  END IF;

  -- Round 196: strictly newer same-source NBA clock reset Q3 5:31 -> Q3 5:32 (1829 -> 1828).
  v_changed := public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '31 seconds', 'elapsed_seconds', 1828,
    'status', 'InProgress', 'home_score', 68, 'away_score', 82, 'status_text', 'Q3 5:32',
    'stats', v_stats_r195, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF v_changed <> 0
    OR (SELECT game_status_text <> 'Q3 5:32' OR live_scoreboard_elapsed_seconds <> 1829 OR live_stats_elapsed_seconds <> 1829
      FROM public.nba_games WHERE id = v_game)
    OR (SELECT scoreboard_updated_at <> v_t0 + interval '31 seconds' OR stats_updated_at <> v_t0 + interval '31 seconds'
      FROM private.live_feed_state WHERE game_id = v_game) THEN
    RAISE EXCEPTION 'Newer same-source 1s review clock reset did not update scoreboard while keeping high-water mark';
  END IF;

  -- Round 197: strictly newer same-source NBA foul correction at elapsed 1828 (Gordon 4->3, Oubre 2->3).
  SELECT count(*) INTO v_audit_before FROM private.live_feed_audit WHERE game_id = v_game;
  v_changed := public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '69 seconds', 'elapsed_seconds', 1828,
    'status', 'InProgress', 'home_score', 68, 'away_score', 82, 'status_text', 'Q3 5:32',
    'stats', v_stats_r197, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF v_changed <> 2
    OR (SELECT personal_fouls <> 3 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon)
    OR (SELECT personal_fouls <> 3 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_oubre)
    OR (SELECT live_scoreboard_elapsed_seconds <> 1829 OR live_stats_elapsed_seconds <> 1829 FROM public.nba_games WHERE id = v_game) THEN
    RAISE EXCEPTION 'Newer same-source foul correction at 1828s was rejected';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private.live_feed_audit
     WHERE game_id = v_game AND source_updated_at = v_t0 + interval '69 seconds'
       AND elapsed_seconds = 1828 AND stat_rows_changed = 2 AND scoreboard_changed = false
  ) OR (SELECT count(*) FROM private.live_feed_audit WHERE game_id = v_game) <> v_audit_before + 1 THEN
    RAISE EXCEPTION 'Round 197 audit row did not match stat-only correction';
  END IF;

  -- Identical newer rollback tick writes no audit row.
  SELECT count(*) INTO v_audit_before FROM private.live_feed_audit WHERE game_id = v_game;
  v_changed := public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '70 seconds', 'elapsed_seconds', 1828,
    'status', 'InProgress', 'home_score', 68, 'away_score', 82, 'status_text', 'Q3 5:32',
    'stats', v_stats_r197, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF v_changed <> 0 OR (SELECT count(*) FROM private.live_feed_audit WHERE game_id = v_game) <> v_audit_before THEN
    RAISE EXCEPTION 'No-op rollback snapshot added unexpected writes or audit rows';
  END IF;

  -- Older or equal timestamp rollback must still be rejected.
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '70 seconds', 'elapsed_seconds', 1827,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:33',
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '31 seconds', 'elapsed_seconds', 1828,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:32',
    'stats', v_stats_r195, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT home_score <> 68 OR game_status_text <> 'Q3 5:32' FROM public.nba_games WHERE id = v_game)
    OR (SELECT personal_fouls <> 3 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Same-timestamp or older snapshot bypassed rollback guard';
  END IF;

  -- Round 198: play resumes forward past high-water mark (1829 -> 1841).
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '92 seconds', 'elapsed_seconds', 1841,
    'status', 'InProgress', 'home_score', 68, 'away_score', 84, 'status_text', 'Q3 5:19',
    'stats', v_stats_r197, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT away_score <> 84 OR game_status_text <> 'Q3 5:19' OR live_scoreboard_elapsed_seconds <> 1841 OR live_stats_elapsed_seconds <> 1841
    FROM public.nba_games WHERE id = v_game) THEN
    RAISE EXCEPTION 'Round 198 did not advance high-water progress';
  END IF;

  -- Cross-source rollback (ESPN newer than NBA, only 1s behind 1841) must be rejected.
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'espn', 'source_updated_at', v_t0 + interval '95 seconds', 'elapsed_seconds', 1840,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:20',
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT away_score <> 84 OR game_status_text <> 'Q3 5:19' FROM public.nba_games WHERE id = v_game)
    OR (SELECT points <> 17 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Cross-source rollback overwrote newer same-period progress';
  END IF;

  -- Same-source rollback exceeding 15s (1841 -> 1825, delta 16s) must be rejected.
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '100 seconds', 'elapsed_seconds', 1825,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:35',
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT away_score <> 84 OR game_status_text <> 'Q3 5:19' FROM public.nba_games WHERE id = v_game)
    OR (SELECT points <> 17 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Same-source rollback beyond 15s bound was accepted';
  END IF;

  -- Exact 15s bound (1841 -> 1826) is accepted, and a second step to 1825 (16s below high-water 1841) cannot ratchet past 15s.
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '105 seconds', 'elapsed_seconds', 1826,
    'status', 'InProgress', 'home_score', 68, 'away_score', 83, 'status_text', 'Q3 5:34',
    'stats', jsonb_set(v_stats_r197, '{0,points}', '16'), 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT away_score <> 83 OR game_status_text <> 'Q3 5:34' OR live_scoreboard_elapsed_seconds <> 1841 OR live_stats_elapsed_seconds <> 1841
    FROM public.nba_games WHERE id = v_game)
    OR (SELECT points <> 16 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Exact 15s same-source review correction was rejected';
  END IF;
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '110 seconds', 'elapsed_seconds', 1825,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:35',
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT away_score <> 83 OR game_status_text <> 'Q3 5:34' FROM public.nba_games WHERE id = v_game)
    OR (SELECT points <> 16 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Repeated rollback ratcheted past 15s from high-water mark';
  END IF;

  -- Unversioned direct calls still reject even a 1s rollback, and a newer unversioned stats write blocks versioned rollback behind it.
  IF public.save_live_scoreboard_atomic(v_game, v_provider, 'InProgress', 60, 80, 'Q3 5:20', 1840) THEN
    RAISE EXCEPTION 'Unversioned scoreboard allowed 1s rollback';
  END IF;
  IF public.save_live_game_stats_atomic(v_game, v_provider, v_stats_bad, 1840) <> 0 THEN
    RAISE EXCEPTION 'Unversioned live stats allowed 1s rollback';
  END IF;
  PERFORM public.save_live_game_stats_atomic(v_game, v_provider, v_stats_r197, 1850);
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '115 seconds', 'elapsed_seconds', 1849,
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT points <> 17 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Versioned rollback overwrote a newer unversioned stats write';
  END IF;

  -- InProgress -> Scheduled rollback and Final rollback remain rejected.
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '120 seconds', 'elapsed_seconds', 1840,
    'status', 'Scheduled', 'home_score', 0, 'away_score', 0, 'status_text', 'Scheduled'
  ));
  IF (SELECT status <> 'InProgress' OR away_score <> 83 FROM public.nba_games WHERE id = v_game) THEN
    RAISE EXCEPTION 'Rollback regressed InProgress to Scheduled';
  END IF;
  PERFORM public.save_final_game_snapshot_atomic(v_game, v_provider, v_stats_r197, v_t0 + interval '125 seconds', 68, 84, 'Final');
  PERFORM public.save_live_feed_snapshot_atomic(v_game, v_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '130 seconds', 'elapsed_seconds', 1840,
    'status', 'InProgress', 'home_score', 60, 'away_score', 80, 'status_text', 'Q3 5:20',
    'stats', v_stats_bad, 'on_court_player_ids', jsonb_build_array(v_gordon, v_oubre)
  ));
  IF (SELECT status <> 'Final' OR away_score <> 84 FROM public.nba_games WHERE id = v_game)
    OR (SELECT points <> 17 FROM public.player_game_stats WHERE game_id = v_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Live rollback modified a Final game';
  END IF;

  -- Period boundary guards: allow buzzer reset (720 -> 719) and period-start reset (721 -> 720), reject crossing Q2 -> Q1 (721 -> 719) and OT1 -> Q4 (2881 -> 2879).
  INSERT INTO public.nba_games(id, nba_game_id, season_year, week_number, game_date, home_team, away_team, status)
    VALUES (v_boundary_game, v_boundary_provider, 3997, 10, '3997-01-02', 'IND', 'LAC', 'InProgress');
  v_boundary_stats := jsonb_build_array(
    jsonb_build_object('player_id', v_gordon, 'game_id', v_boundary_game, 'is_home', false, 'points', 10, 'personal_fouls', 2, 'did_not_play', false)
  );
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0, 'elapsed_seconds', 720,
    'status', 'InProgress', 'home_score', 25, 'away_score', 24, 'status_text', 'End Q1',
    'stats', v_boundary_stats, 'on_court_player_ids', '[]'::jsonb
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '5 seconds', 'elapsed_seconds', 719,
    'status', 'InProgress', 'home_score', 25, 'away_score', 24, 'status_text', 'Q1 0:01',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '11'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q1 0:01' FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 11 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'End-of-quarter review reset (720 -> 719) was rejected';
  END IF;
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '10 seconds', 'elapsed_seconds', 721,
    'status', 'InProgress', 'home_score', 25, 'away_score', 26, 'status_text', 'Q2 11:59',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '13'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '15 seconds', 'elapsed_seconds', 719,
    'status', 'InProgress', 'home_score', 25, 'away_score', 24, 'status_text', 'Q1 0:01',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '9'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q2 11:59' OR away_score <> 26 FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 13 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Cross-period rollback (Q2 721 -> Q1 719) was accepted';
  END IF;
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '20 seconds', 'elapsed_seconds', 720,
    'status', 'InProgress', 'home_score', 25, 'away_score', 24, 'status_text', 'Q2 12:00',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '11'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q2 12:00' OR away_score <> 24 FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 11 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Same-period start reset (Q2 721 -> Q2 720) was rejected';
  END IF;
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '25 seconds', 'elapsed_seconds', 2881,
    'status', 'InProgress', 'home_score', 100, 'away_score', 100, 'status_text', 'OT 4:59',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '25'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '30 seconds', 'elapsed_seconds', 2879,
    'status', 'InProgress', 'home_score', 98, 'away_score', 98, 'status_text', 'Q4 0:01',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '23'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'OT 4:59' OR home_score <> 100 FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 25 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Cross-period OT1 -> Q4 rollback (2881 -> 2879) was accepted';
  END IF;

  -- Fractional cross-period rollback (Q2 720.1 -> Q1 719.9) must also be rejected; scoreboard-only NBA reset,
  -- same-source ESPN reset, and mixed-source scoreboard/stats independence must hold.
  UPDATE public.nba_games SET live_scoreboard_elapsed_seconds = 720.1, live_stats_elapsed_seconds = 720.1,
    game_status_text = 'Q2 11:59.9', home_score = 30, away_score = 30 WHERE id = v_boundary_game;
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '35 seconds', 'elapsed_seconds', 719.9,
    'status', 'InProgress', 'home_score', 28, 'away_score', 28, 'status_text', 'Q1 0:00.1',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '9'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q2 11:59.9' OR home_score <> 30 FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 25 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Fractional cross-period rollback (720.1 -> 719.9) was accepted';
  END IF;

  -- Scoreboard-only newer same-source NBA reset (live-poll scoreboard path without stats).
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '40 seconds', 'elapsed_seconds', 1000,
    'status', 'InProgress', 'home_score', 40, 'away_score', 38, 'status_text', 'Q2 7:20',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '26'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '45 seconds', 'elapsed_seconds', 999,
    'status', 'InProgress', 'home_score', 40, 'away_score', 38, 'status_text', 'Q2 7:21'
  ));
  IF (SELECT game_status_text <> 'Q2 7:21' OR live_scoreboard_elapsed_seconds <> 1000 FROM public.nba_games WHERE id = v_boundary_game) THEN
    RAISE EXCEPTION 'Scoreboard-only same-source 1s review reset was rejected';
  END IF;

  -- Same-source ESPN bounded correction works, and mixed-source (scoreboard=espn, stats=nba) keeps scoreboard guarded.
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'espn', 'source_updated_at', v_t0 + interval '50 seconds', 'elapsed_seconds', 1020,
    'status', 'InProgress', 'home_score', 42, 'away_score', 40, 'status_text', 'Q2 7:00',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '28'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'espn', 'source_updated_at', v_t0 + interval '55 seconds', 'elapsed_seconds', 1019,
    'status', 'InProgress', 'home_score', 42, 'away_score', 40, 'status_text', 'Q2 7:01',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '27'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q2 7:01' OR live_scoreboard_elapsed_seconds <> 1020 FROM public.nba_games WHERE id = v_boundary_game)
    OR (SELECT points <> 27 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Same-source ESPN 1s review correction was rejected';
  END IF;
  -- Advance stats only with NBA at 1020 while scoreboard remains ESPN at 1020, then send newer NBA at 1019.
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '60 seconds', 'elapsed_seconds', 1020,
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '29'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  PERFORM public.save_live_feed_snapshot_atomic(v_boundary_game, v_boundary_provider, jsonb_build_object(
    'source', 'nba', 'source_updated_at', v_t0 + interval '65 seconds', 'elapsed_seconds', 1019,
    'status', 'InProgress', 'home_score', 40, 'away_score', 38, 'status_text', 'Q2 7:01 NBA',
    'stats', jsonb_set(v_boundary_stats, '{0,points}', '30'), 'on_court_player_ids', jsonb_build_array(v_gordon)
  ));
  IF (SELECT game_status_text <> 'Q2 7:01' OR home_score <> 42 FROM public.nba_games WHERE id = v_boundary_game) THEN
    RAISE EXCEPTION 'Mixed-source NBA rollback bypassed ESPN scoreboard guard';
  END IF;
  IF (SELECT points <> 30 FROM public.player_game_stats WHERE game_id = v_boundary_game AND player_id = v_gordon) THEN
    RAISE EXCEPTION 'Mixed-source same-source NBA stats rollback was rejected';
  END IF;
END;
$$;
ROLLBACK;
SELECT 'bounded newer same-source live clock review corrections and rollback guards: PASS';
