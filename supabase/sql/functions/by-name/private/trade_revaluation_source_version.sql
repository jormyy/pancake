-- Compact pricing epoch for one season scan. Context, intraday temporal boundaries and recorded input revisions
-- replace the unbounded open-trade/asset aggregation; triggers on trade, pick, member, balance, league and

-- screen inputs advance trade_input_revisions so every page and consumption joins one bounded epoch.
CREATE OR REPLACE FUNCTION private.trade_revaluation_source_version(p_season_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH context AS MATERIALIZED (
    SELECT current_season.id,season.league_id,current_season.season_year,league.roster_size,league.scoring_settings,
      league.faab_starting_budget,league.future_pick_years,queued.averages_initialized,
      (SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id) AS teams
    FROM public.league_seasons season JOIN public.leagues league ON league.id=season.league_id AND league.deleted_at IS NULL
    JOIN public.league_seasons current_season ON current_season.league_id=league.id AND current_season.is_current
    LEFT JOIN private.screen_refresh_queue queued ON queued.league_season_id=current_season.id
    WHERE season.id=p_season_id
  ), temporal AS MATERIALIZED (
    SELECT jsonb_build_array((now() AT TIME ZONE 'America/New_York')::date,
      (SELECT max(fetched_at) FROM public.dynasty_rankings WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.dynasty_rankings WHERE fetched_at<now()-interval '90 days'),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<now()-interval '36 hours'),
      (SELECT max(fetched_at) FROM public.fantasypros_projection_rows WHERE fetched_at<now()-interval '8 days'),
      (SELECT max(fetched_at) FROM public.sleeper_projection_rows WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.sleeper_projection_rows WHERE fetched_at<now()-interval '36 hours'),
      (SELECT max(fetched_at) FROM public.player_projections WHERE fetched_at<=now()),
      (SELECT max(fetched_at) FROM public.player_projections WHERE fetched_at<now()-interval '8 days'),
      (SELECT max(game_time) FROM public.nba_games WHERE game_time<=now()),
      (SELECT max(started_at) FROM public.nba_games WHERE started_at<=now())) AS value
  ), versions AS MATERIALIZED (
    SELECT jsonb_agg(jsonb_build_array(source,scope,revision) ORDER BY source,scope) AS value FROM (
      SELECT source,scope,sum(revision)+CASE WHEN source='public.players' AND scope=''
        THEN GREATEST(COALESCE(NULLIF(current_setting('pancake.trade_player_revision',true),'')::bigint,0)-1,0) ELSE 0 END AS revision
      FROM (
        SELECT source,scope,revision FROM private.trade_input_revisions,context
          WHERE scope IN ('',context.league_id::text,context.id::text)
        UNION ALL
        SELECT source,scope,revision FROM private.trade_scan_revisions,context
          WHERE scope IN ('',context.league_id::text,context.id::text)
      ) revisions
      GROUP BY source,scope) source
  )
  SELECT md5(jsonb_build_array('trade-scan-v3',to_jsonb(context),temporal.value,
    (now() AT TIME ZONE 'America/New_York')::date,versions.value)::text)::text
  FROM context CROSS JOIN temporal CROSS JOIN versions
  WHERE EXISTS(SELECT 1 FROM public.trades trade WHERE trade.league_id=context.league_id
    AND trade.status IN ('pending','accepted'));
$$;
