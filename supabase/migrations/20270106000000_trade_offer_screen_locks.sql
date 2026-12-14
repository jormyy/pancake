BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.league_version_flush()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pending record;
BEGIN
  FOR pending IN SELECT transaction_id,league_id,topics,sources FROM private.league_version_pending
    WHERE transaction_id=pg_current_xact_id() ORDER BY league_id LOOP
    BEGIN
      PERFORM private.publish_league_version(pending.league_id,pending.topics,pending.sources);
      DELETE FROM private.league_version_pending
        WHERE transaction_id=pending.transaction_id AND league_id=pending.league_id;
    EXCEPTION
      WHEN serialization_failure THEN
        IF NOT pending.sources <@ ARRAY['faab_balances']::text[] THEN RAISE; END IF;
      WHEN lock_not_available THEN
        -- The dispatcher holds the league's rows until its turn ends, so a trade leaves this row for its next turn to publish.
        IF NOT pending.sources <@ ARRAY['locked_assets']::text[] THEN RAISE; END IF;
    END;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.publish_league_version(p_league_id uuid,p_topics text[],p_sources text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE stored public.league_versions%ROWTYPE; readers uuid[]; change_topic text; change_scope jsonb; forecast_ids jsonb; hint_details jsonb;
BEGIN
    IF auth.role()='service_role'
      AND COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-public-checkpoint'='true'
      AND current_setting('pancake.official_broadcast',true) IS DISTINCT FROM 'true'
      AND cardinality(p_sources)>0 AND p_sources<@ARRAY['matchups','matchup_totals','nba_games','player_game_stats']::text[]
      AND EXISTS(SELECT 1 FROM public.live_poll_leases WHERE lock_key=779001
        AND holder_id::text=COALESCE(NULLIF(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb)->>'x-pancake-live-holder'
        AND expires_at>clock_timestamp()) THEN RETURN; END IF;
    -- A trade shares its league row with the dispatcher, so only the order of these two rows keeps them from a deadlock.
    IF 'locked_assets'=ANY(p_sources) THEN
      PERFORM 1 FROM private.screen_refresh_queue WHERE league_id=p_league_id ORDER BY league_season_id FOR NO KEY UPDATE;
    END IF;
    PERFORM 1 FROM public.league_versions WHERE league_id=p_league_id FOR UPDATE;
    SELECT CASE WHEN league.deleted_at IS NULL
      THEN ARRAY(SELECT member.user_id FROM public.league_members member WHERE member.league_id=league.id ORDER BY member.user_id)
      ELSE ARRAY[]::uuid[] END INTO readers FROM public.leagues league WHERE league.id=p_league_id;
    IF NOT FOUND THEN RETURN; END IF;
    INSERT INTO public.league_versions AS current(league_id,version,reader_ids)
      VALUES(p_league_id,1,readers)
    ON CONFLICT(league_id) DO UPDATE SET version=current.version+1,updated_at=clock_timestamp(),reader_ids=EXCLUDED.reader_ids
    RETURNING league_id,version,updated_at,reader_ids INTO stored;
    change_topic := CASE WHEN cardinality(p_topics)=1 THEN p_topics[1] ELSE 'batch' END;
    change_scope := jsonb_build_object('topics',p_topics,'tables',p_sources);
    IF 'matchup_forecasts'=ANY(p_sources) THEN
      SELECT COALESCE(jsonb_agg(DISTINCT requested.value ORDER BY requested.value),'[]') INTO forecast_ids
      FROM jsonb_array_elements_text(COALESCE(NULLIF(current_setting('pancake.forecast_changes',true),'')::jsonb,'[]')) requested(value)
      JOIN public.matchups matchup ON matchup.id=requested.value::uuid AND matchup.league_id=p_league_id;
      IF jsonb_array_length(forecast_ids) BETWEEN 1 AND 32 THEN
        change_scope:=change_scope||jsonb_build_object('forecastMatchupIds',forecast_ids);
      END IF;
    END IF;
    IF cardinality(p_sources)>0 AND p_sources<@ARRAY['standings_current','matchup_totals','player_season_averages']::text[]
      AND (NOT 'standings_current'=ANY(p_sources)
        OR COALESCE(NULLIF(current_setting('pancake.home_changes',true),'')::jsonb->>'standings_current','true')='false') THEN
      change_scope:=change_scope||jsonb_build_object('homeChanged',false);
    END IF;
    change_scope := change_scope || jsonb_build_object('hints',COALESCE((
      SELECT CASE WHEN count(*)<=32 THEN jsonb_agg(item ORDER BY item::text) ELSE '[]'::jsonb END FROM (
        SELECT DISTINCT jsonb_build_object('topic',hint->'row'->'topic','scopes',hint->'row'->'scopes',
          'details',hint->'row'->'details') AS item
        FROM private.live_hint_broadcasts pending CROSS JOIN LATERAL jsonb_array_elements(pending.changes) hint
        WHERE pending.transaction_id=pg_current_xact_id() AND pending.topic='l1:league:'||p_league_id::text
          AND hint->'row'->>'topic'<>'version') scoped),'[]'::jsonb));
    INSERT INTO public.league_changes(league_id,version,topic,scope,created_at)
      VALUES(stored.league_id,stored.version,change_topic,change_scope,stored.updated_at);
    DELETE FROM public.league_changes WHERE league_id=stored.league_id AND version<=stored.version-128;
    hint_details:=jsonb_build_array(jsonb_build_object(
      'version',stored.version::text,'topic',change_topic,'scope',change_scope,'created_at',stored.updated_at));
    IF octet_length(hint_details::text)>4096 THEN
      hint_details:=jsonb_set(hint_details,'{0,scope,hints}','[]'::jsonb);
    END IF;
    INSERT INTO public.league_change_hints AS hint(league_id,topic,revision,scopes,details,updated_at)
      VALUES(stored.league_id,'version',stored.version,NULL,hint_details,stored.updated_at)
    ON CONFLICT(league_id,topic) DO UPDATE SET revision=EXCLUDED.revision,scopes=NULL,details=EXCLUDED.details,updated_at=EXCLUDED.updated_at;
END;
$$;

COMMIT;
