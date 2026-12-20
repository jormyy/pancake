-- Pageable trade input fingerprints. The four-argument form bounds calculation to one ordered season page; the
-- one-argument released form reads every open trade of the league through the same definition.
CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid,p_season_id uuid,
  p_after uuid,p_limit integer)
RETURNS TABLE(trade_id uuid,input_version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH context AS MATERIALIZED (
    SELECT league.id AS league_id,season.id AS season_id,season.season_year,league.roster_size,league.scoring_settings,
      league.faab_starting_budget,league.future_pick_years,(SELECT count(*) FROM public.league_members member WHERE member.league_id=league.id) AS teams,
      queued.averages_initialized
    FROM public.leagues league JOIN public.league_seasons season ON season.league_id=league.id AND season.is_current
    LEFT JOIN private.screen_refresh_queue queued ON queued.league_season_id=season.id
    WHERE league.id=p_league_id AND league.deleted_at IS NULL
  ), versions AS MATERIALIZED (
    SELECT jsonb_agg(jsonb_build_array(source,scope,revision) ORDER BY source,scope) AS value FROM (
      SELECT source,scope,sum(revision)+CASE WHEN source='public.players' AND scope=''
        THEN GREATEST(COALESCE(NULLIF(current_setting('pancake.trade_player_revision',true),'')::bigint,0)-1,0) ELSE 0 END AS revision
      FROM private.trade_input_revisions,context
      WHERE scope IN ('',context.league_id::text,context.season_id::text) GROUP BY source,scope) source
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
  ), open_trades AS MATERIALIZED (
    SELECT trade.id FROM public.trades trade WHERE trade.league_id=p_league_id AND trade.status IN ('pending','accepted')
      AND (p_season_id IS NULL OR trade.league_season_id=p_season_id)
      AND (p_after IS NULL OR trade.id>p_after)
    ORDER BY trade.id LIMIT p_limit
  ), assets AS MATERIALIZED (
    SELECT item.* FROM public.trade_items item JOIN open_trades trade ON trade.id=item.trade_id
  ), asset_values AS (
    SELECT trade_id,jsonb_agg(jsonb_build_array(from_member_id,to_member_id,player_id,pick_id,faab_amount) ORDER BY id) AS value
    FROM assets GROUP BY trade_id
  ), pick_values AS (
    SELECT asset.trade_id,jsonb_agg(jsonb_build_array(pick.id,pick.season_year,pick.round,pick.current_owner_id,pick.original_owner_id,
      member.team_name,slot.pick_in_round,pick.predicted_trade_value,pick.predicted_value_bands,
      pick.prediction_version,pick.prediction_source_sha256) ORDER BY pick.id) AS value
    FROM (SELECT DISTINCT trade_id,pick_id FROM assets WHERE pick_id IS NOT NULL) asset
    JOIN public.draft_picks pick ON pick.id=asset.pick_id JOIN public.league_members member ON member.id=pick.original_owner_id
    LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id=pick.id GROUP BY asset.trade_id
  ), balance_values AS (
    SELECT asset.trade_id,jsonb_agg(jsonb_build_array(member.id,COALESCE(balance.balance,context.faab_starting_budget)) ORDER BY member.id) AS value
    FROM (SELECT DISTINCT trade_id,from_member_id FROM assets) asset CROSS JOIN context
    JOIN public.league_members member ON member.id=asset.from_member_id AND member.league_id=context.league_id
    LEFT JOIN public.faab_balances balance ON balance.member_id=member.id AND balance.league_season_id=context.season_id
    GROUP BY asset.trade_id
  )
  SELECT trade.id,md5((jsonb_build_array('trade-inputs-v2',to_jsonb(context)||jsonb_build_object('id',trade.id),
    versions.value,asset.value,pick.value,balance.value)||temporal.value)::text)
  FROM open_trades trade CROSS JOIN context CROSS JOIN versions CROSS JOIN temporal
  LEFT JOIN asset_values asset ON asset.trade_id=trade.id LEFT JOIN pick_values pick ON pick.trade_id=trade.id
  LEFT JOIN balance_values balance ON balance.trade_id=trade.id
  ORDER BY trade.id;
$$;
CREATE OR REPLACE FUNCTION private.trade_revaluation_input_versions(p_league_id uuid)
RETURNS TABLE(trade_id uuid,input_version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT input.trade_id,input.input_version FROM private.trade_revaluation_input_versions(p_league_id,NULL::uuid,NULL::uuid,NULL::integer) input;
$$;
