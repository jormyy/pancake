BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.enqueue_screen_views(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.screen_refresh_queue(league_id, league_season_id)
  SELECT season.league_id, season.id FROM public.league_seasons season
  JOIN public.leagues league ON league.id = season.league_id AND league.deleted_at IS NULL
  WHERE NOT EXISTS(SELECT 1 FROM private.screen_refresh_queue queued WHERE queued.league_season_id=season.id)
  ORDER BY season.id FOR KEY SHARE OF league SKIP LOCKED FOR KEY SHARE OF season SKIP LOCKED ON CONFLICT DO NOTHING;
  IF EXISTS (SELECT 1 FROM private.screen_refresh_queue WHERE dirty AND available_at <= p_now
    AND (claimed_at IS NULL OR claimed_at < p_now - interval '3 minutes')) THEN
    PERFORM private.work_enqueue('refresh-views',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.flush_player_stats_hints()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_count integer;
BEGIN
  IF coalesce(current_setting('request.headers',true),'')=''
    AND NOT EXISTS(SELECT 1 FROM private.player_stats_hint_pending) THEN RETURN 0; END IF;
  -- The hint updates the screen refresh row, which a roster write locks after its league.
  WITH ready AS MATERIALIZED (
    SELECT pending.league_id FROM private.player_stats_hint_pending pending
    JOIN public.leagues league ON league.id=pending.league_id
    WHERE NOT EXISTS(SELECT 1 FROM public.league_change_hints hint
      WHERE hint.league_id=pending.league_id AND hint.topic='score'
        AND hint.updated_at>clock_timestamp()-interval '1 minute')
    ORDER BY pending.league_id LIMIT 1000 FOR KEY SHARE OF league SKIP LOCKED FOR UPDATE OF pending SKIP LOCKED
  ), emitted AS (
    INSERT INTO public.league_change_hints AS stored(league_id,topic,revision,scopes,details,updated_at)
    SELECT ready.league_id,'score',1,NULL,(SELECT jsonb_agg(jsonb_build_object('resource','averages','season_id',season.id))
      FROM public.league_seasons season WHERE season.league_id=ready.league_id AND season.is_current),clock_timestamp() FROM ready
    ON CONFLICT(league_id,topic) DO UPDATE SET revision=stored.revision+1,
      scopes=NULL,details=EXCLUDED.details,updated_at=clock_timestamp()
    WHERE stored.updated_at<=clock_timestamp()-interval '1 minute'
    RETURNING league_id
  ) DELETE FROM private.player_stats_hint_pending WHERE league_id IN (SELECT league_id FROM emitted);
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION private.flush_league_inventory_hints(p_limit integer DEFAULT 1000)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit,1000),0),5000);
  v_league_id uuid;
  v_ids uuid[];
  v_details jsonb;
  v_processed integer := 0;
BEGIN
  FOR v_league_id IN
    SELECT DISTINCT pending.league_id FROM (
      SELECT league_id FROM private.league_hint_pending ORDER BY created_at,id LIMIT v_limit
    ) pending ORDER BY pending.league_id
  LOOP
    EXIT WHEN v_processed>=v_limit;
    BEGIN
      IF NOT pg_try_advisory_xact_lock(hashtextextended('league-inventory-hint:'||v_league_id::text,0)) THEN
        CONTINUE;
      END IF;
      SELECT array_agg(pending.id) INTO v_ids FROM (
        SELECT id FROM private.league_hint_pending WHERE league_id=v_league_id
          ORDER BY created_at,id LIMIT v_limit-v_processed FOR UPDATE SKIP LOCKED
      ) pending;
      IF v_ids IS NULL THEN CONTINUE; END IF;
      -- The hint updates the screen refresh row, which a roster write locks after its league.
      PERFORM 1 FROM public.leagues WHERE id=v_league_id AND deleted_at IS NULL FOR KEY SHARE NOWAIT;
      IF FOUND THEN
        v_details := NULL;
        IF cardinality(v_ids)=1 THEN
          SELECT details INTO v_details FROM private.league_hint_pending WHERE id=v_ids[1];
        END IF;
        PERFORM 1 FROM public.league_change_hints
          WHERE league_id=v_league_id AND topic='inventory' FOR UPDATE NOWAIT;
        INSERT INTO public.league_change_hints AS stored(league_id,topic,revision,scopes,details)
          VALUES(v_league_id,'inventory',cardinality(v_ids),NULL,v_details)
        ON CONFLICT(league_id,topic) DO UPDATE SET revision=stored.revision+EXCLUDED.revision,
          scopes=NULL,details=EXCLUDED.details,updated_at=clock_timestamp();
      END IF;
      DELETE FROM private.league_hint_pending WHERE id=ANY(v_ids);
      v_processed := v_processed+cardinality(v_ids);
    EXCEPTION WHEN serialization_failure OR lock_not_available THEN
      NULL;
    END;
  END LOOP;
  PERFORM private.flush_deferred_league_versions(v_limit);
  RETURN v_processed;
END;
$$;

CREATE OR REPLACE FUNCTION private.flush_deferred_league_versions(p_limit integer DEFAULT 1000)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pending record; processed integer:=0;
BEGIN
  FOR pending IN SELECT transaction_id,league_id,topics,sources FROM private.league_version_pending
    WHERE transaction_id<>pg_current_xact_id()
    ORDER BY transaction_id,league_id LIMIT LEAST(GREATEST(COALESCE(p_limit,1000),0),5000)
    FOR UPDATE SKIP LOCKED LOOP
    BEGIN
      -- Publishing locks the league version and screen refresh rows, which a roster write locks after its league.
      PERFORM 1 FROM public.leagues WHERE id=pending.league_id FOR KEY SHARE NOWAIT;
      PERFORM private.publish_league_version(pending.league_id,pending.topics,pending.sources);
      DELETE FROM private.league_version_pending
        WHERE transaction_id=pending.transaction_id AND league_id=pending.league_id;
      processed:=processed+1;
    EXCEPTION WHEN serialization_failure OR lock_not_available THEN
      NULL;
    END;
  END LOOP;
  RETURN processed;
END;
$$;

CREATE OR REPLACE FUNCTION private.publish_trade_changes(p_publication_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE publication private.trade_publications%ROWTYPE; event jsonb; topic text; source text;
  previous_mode text:=coalesce(current_setting('pancake.trade_write',true),'');
BEGIN
  SELECT * INTO publication FROM private.trade_publications WHERE id=p_publication_id FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS(SELECT 1 FROM private.trade_publications WHERE id=p_publication_id) THEN
      RAISE EXCEPTION 'Trade publication is busy.' USING ERRCODE='55P03';
    END IF;
    RETURN;
  END IF;
  -- Publishing updates the screen refresh row, which a roster write locks after its league.
  PERFORM 1 FROM public.leagues WHERE id=publication.league_id AND deleted_at IS NULL FOR KEY SHARE;
  IF NOT FOUND THEN
    DELETE FROM private.trade_publications WHERE id=publication.id;
    RETURN;
  END IF;
  PERFORM set_config('pancake.trade_write','',true);
  FOR event IN SELECT value FROM jsonb_array_elements(publication.events) LOOP
    INSERT INTO public.league_events(league_id,member_id,kind,summary,detail,created_at)
      VALUES(publication.league_id,(SELECT id FROM public.league_members WHERE id=(event->>'member_id')::uuid),
        event->>'kind',event->>'summary',event->'detail',(event->>'created_at')::timestamptz);
  END LOOP;
  FOREACH topic IN ARRAY publication.topics LOOP
    FOREACH source IN ARRAY publication.sources LOOP
      PERFORM private.league_version_enqueue(publication.league_id,topic,source);
    END LOOP;
  END LOOP;
  PERFORM private.refresh_queue_screen_views(publication.league_id);
  DELETE FROM private.trade_publications WHERE id=publication.id;
  PERFORM set_config('pancake.trade_write',previous_mode,true);
END;
$$;

CREATE OR REPLACE FUNCTION public.view_refresh_work(p_league_id uuid DEFAULT NULL, p_member_id uuid DEFAULT NULL, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE queued private.screen_refresh_queue%ROWTYPE; result jsonb; completed boolean;
BEGIN
  IF p_params->>'operation'='begin-trade' THEN
    RETURN to_jsonb(private.begin_trade_revaluation((p_params->>'tradeId')::uuid,p_params->>'modelVersion'));
  END IF;
  IF p_params->>'operation'='check-trade' THEN
    RETURN to_jsonb(private.refresh_queue_trade_revaluation((p_params->>'tradeId')::uuid,
      private.trade_revaluation_input_version((p_params->>'tradeId')::uuid),p_params->>'modelVersion'));
  END IF;
  IF p_params->>'operation'='trade-ready' THEN
    RETURN to_jsonb(EXISTS(SELECT 1 FROM public.trades trade WHERE trade.id=(p_params->>'tradeId')::uuid
      AND trade.status IN ('pending','accepted') AND NOT EXISTS(SELECT 1 FROM private.trade_value_publications published
        WHERE published.trade_id=trade.id AND published.input_fingerprint=p_params->>'inputFingerprint'
          AND published.model_version=p_params->>'modelVersion')));
  END IF;
  IF p_params->>'operation'='queue-trade' THEN
    RETURN to_jsonb(private.refresh_queue_trade_revaluation((p_params->>'tradeId')::uuid,
      p_params->>'inputFingerprint',p_params->>'modelVersion',p_params->'inputs'));
  END IF;
  IF p_params->>'operation'='queue-trades' THEN
    RETURN private.refresh_queue_trade_revaluations((p_params->>'seasonId')::uuid,
      (p_params->>'version')::bigint,p_params->>'modelVersion',(p_params->>'after')::uuid);
  END IF;
  IF p_params->>'operation'='publish-trade' THEN
    RETURN to_jsonb(private.refresh_trade_values(p_league_id,(p_params->>'seasonId')::uuid,
      (SELECT version FROM private.screen_refresh_queue WHERE league_season_id=(p_params->>'seasonId')::uuid),
      jsonb_build_array(jsonb_build_object('tradeId',p_params->>'tradeId','revaluation',p_params->'revaluation'))));
  END IF;
  IF COALESCE(p_params->>'operation', 'claim') = 'claim' THEN
    -- A roster write locks the league, its season, then this queue row. The refresh inserts rows whose foreign keys
    -- lock the same league and season, so it takes all three in that order or leaves the league for a later run.
    WITH candidates AS (
      SELECT due.league_season_id FROM private.screen_refresh_queue due
      JOIN public.leagues league ON league.id = due.league_id
      JOIN public.league_seasons season ON season.id = due.league_season_id
      WHERE due.dirty AND due.available_at <= now()
        AND (due.claimed_at IS NULL OR due.claimed_at < now() - interval '3 minutes')
      ORDER BY due.changed_at, due.league_season_id LIMIT LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 1), 1), 1)
      FOR KEY SHARE OF league SKIP LOCKED FOR KEY SHARE OF season SKIP LOCKED FOR UPDATE OF due SKIP LOCKED
    ), claimed AS (
      UPDATE private.screen_refresh_queue q SET claimed_at = now(), claim_token = gen_random_uuid(), claimed_version = q.version
      FROM candidates c WHERE q.league_season_id = c.league_season_id RETURNING q.*
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('leagueId', c.league_id, 'seasonId', c.league_season_id,
      'version', c.version, 'claimToken', c.claim_token)), '[]'::jsonb) INTO result FROM claimed c;
    RETURN result;
  END IF;
  PERFORM 1 FROM public.leagues WHERE id = p_league_id FOR KEY SHARE;
  PERFORM 1 FROM public.league_seasons WHERE id = (p_params->>'seasonId')::uuid FOR KEY SHARE;
  SELECT * INTO queued FROM private.screen_refresh_queue WHERE league_id = p_league_id
    AND league_season_id = (p_params->>'seasonId')::uuid FOR UPDATE;
  IF NOT FOUND OR queued.claim_token IS NULL OR queued.claim_token IS DISTINCT FROM (p_params->>'claimToken')::uuid
    OR queued.claimed_version IS DISTINCT FROM (p_params->>'version')::bigint THEN RETURN 'false'; END IF;
  IF p_params->>'operation' = 'fail' THEN
    UPDATE private.screen_refresh_queue SET claim_token = NULL, claimed_at = NULL, claimed_version = NULL,
      available_at = now() + interval '1 minute', last_error = left(p_params->>'error', 1000) WHERE league_season_id = queued.league_season_id;
    RETURN 'true';
  END IF;
  IF p_params->>'operation' IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'Unknown refresh operation.' USING ERRCODE = '22023'; END IF;
  completed := queued.version = queued.claimed_version;
  IF completed THEN
    IF queued.standings_dirty THEN
      PERFORM private.refresh_standings(queued.league_id, queued.league_season_id, queued.version);
    END IF;
    PERFORM private.refresh_matchup_totals(queued.league_id, queued.league_season_id, queued.version);
    PERFORM private.refresh_player_averages(queued.league_id, queued.league_season_id, queued.version);
  END IF;
  UPDATE private.screen_refresh_queue SET dirty = NOT completed, claim_token = NULL, claimed_at = NULL,
    claimed_version = NULL, last_error = NULL,
    standings_dirty=CASE WHEN completed THEN false ELSE standings_dirty END,
    last_refreshed_at=CASE WHEN completed THEN now() ELSE last_refreshed_at END,
    available_at=now()+interval '2 minutes' WHERE league_season_id = queued.league_season_id;
  RETURN to_jsonb(completed);
END;
$$;

COMMIT;
