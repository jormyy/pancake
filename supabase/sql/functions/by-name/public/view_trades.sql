-- Canonical SQL source for public.view_trades.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

CREATE OR REPLACE FUNCTION public.view_trades(p_league_id uuid, p_member_id uuid, p_params jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE context jsonb; refs jsonb; rows jsonb; page_size integer := LEAST(GREATEST(COALESCE((p_params->>'limit')::integer, 40), 1), 99);
  offer_counts jsonb;
  has_more boolean; next_cursor jsonb;
  history_count bigint; chosen public.trade_status[]; only_mine boolean;
  terms text[]; matching_managers jsonb; boundary jsonb;
BEGIN
  context := public.view_context(p_league_id, p_member_id, p_params);
  IF p_params->>'tab' = 'history' AND p_params ?| ARRAY['statuses','mine','search'] THEN
    only_mine := COALESCE((p_params->>'mine')::boolean, false);
    boundary := (p_params->>'cursor')::jsonb;
    IF p_params ? 'statuses' THEN
      chosen := ARRAY(SELECT DISTINCT value::public.trade_status FROM jsonb_array_elements_text(p_params->'statuses'));
    END IF;
    -- Treat wildcard characters literally. Fold the round before splitting so that a year or slot
    -- containing the same digit cannot satisfy a different round on a two-pick offer.
    SELECT array_agg('%' || replace(replace(replace(word, '\', '\\'), '%', '\%'), '_', '\_') || '%')
    INTO terms FROM regexp_split_to_table(regexp_replace(
      lower(regexp_replace(normalize(p_params->>'search', NFD), U&'[\0300-\036F\2019'']', '', 'g')),
      '\mround\s+([0-9]+)\M', 'r\1', 'g'), '\s+') word WHERE word <> '';

    WITH visible AS MATERIALIZED (
      SELECT t.id, t.proposed_at FROM public.trades t
      WHERE t.league_id = p_league_id AND t.status <> 'pending'
        AND (chosen IS NULL OR t.status = ANY(chosen))
        AND ((NOT only_mine AND t.status IN ('accepted','completed')) OR EXISTS (
          SELECT 1 FROM public.trade_participants party WHERE party.trade_id = t.id AND party.member_id = p_member_id))
    ), parties AS MATERIALIZED (
      SELECT party.trade_id, party.member_id FROM visible v JOIN public.trade_participants party ON party.trade_id = v.id
      WHERE terms IS NOT NULL AND party.league_id = p_league_id
    ), names AS MATERIALIZED (
      SELECT m.id, concat_ws(' ', p.display_name, '@' || p.username) AS manager, m.team_name
      FROM public.league_members m LEFT JOIN public.profiles p ON p.id = m.user_id
      WHERE m.league_id = p_league_id AND m.id IN (SELECT member_id FROM parties)
    ), managers AS MATERIALIZED (
      SELECT id, manager FROM names
      WHERE lower(regexp_replace(normalize(manager, NFD), U&'[\0300-\036F\2019'']', '', 'g')) LIKE ALL(terms)
    ), assets AS MATERIALIZED (
      SELECT item.trade_id, item.player_id, item.pick_id FROM visible v JOIN public.trade_items item ON item.trade_id = v.id
      WHERE terms IS NOT NULL AND item.league_id = p_league_id AND (item.player_id IS NOT NULL OR item.pick_id IS NOT NULL)
    ), labels AS (
      SELECT player.id AS player_id, NULL::uuid AS pick_id, player.display_name AS label
      FROM public.players player WHERE player.id IN (SELECT player_id FROM assets)
      UNION ALL
      SELECT NULL::uuid, pick.id, concat_ws(' ', pick.season_year, 'round', 'r' || pick.round,
        pick.round || CASE pick.round WHEN 1 THEN 'st' WHEN 2 THEN 'nd' WHEN 3 THEN 'rd' ELSE 'th' END, 'pick',
        pick.round || '.' || lpad(COALESCE(slot.pick_in_round, pick.projected_slot)::text, 2, '0'), origin.team_name)
      FROM public.draft_picks pick
      LEFT JOIN public.league_members origin ON origin.id = pick.original_owner_id AND origin.league_id = p_league_id
      LEFT JOIN public.snake_draft_picks slot ON slot.draft_pick_id = pick.id AND NOT EXISTS (
        SELECT 1 FROM public.drafts room WHERE room.id = slot.draft_id AND room.is_mock)
      WHERE pick.league_id = p_league_id AND pick.id IN (SELECT pick_id FROM assets)
    ), matched_assets AS MATERIALIZED (
      SELECT player_id, pick_id FROM labels
      WHERE lower(regexp_replace(normalize(label, NFD), U&'[\0300-\036F\2019'']', '', 'g')) LIKE ALL(terms)
    ), matches AS MATERIALIZED (
      SELECT v.* FROM visible v WHERE terms IS NULL OR v.id IN (
        SELECT trade_id FROM parties WHERE member_id IN (
          SELECT id FROM managers UNION ALL SELECT id FROM names
          WHERE lower(regexp_replace(normalize(team_name, NFD), U&'[\0300-\036F\2019'']', '', 'g')) LIKE ALL(terms))
        UNION ALL
        SELECT trade_id FROM assets WHERE player_id IN (SELECT player_id FROM matched_assets)
          OR pick_id IN (SELECT pick_id FROM matched_assets))
    ), page AS (
      SELECT * FROM matches WHERE boundary IS NULL OR (proposed_at, id) < (
        (boundary->>'proposedAt')::timestamptz, (boundary->>'tradeId')::uuid)
      ORDER BY proposed_at DESC, id DESC LIMIT page_size + 1
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('trade_id', id, 'cursor_token',
        jsonb_build_object('proposedAt', proposed_at, 'tradeId', id)::text) ORDER BY proposed_at DESC, id DESC), '[]'),
      (SELECT count(*) FROM matches), (SELECT jsonb_object_agg(id, manager) FROM managers)
    INTO refs, history_count, matching_managers FROM page;
  ELSIF p_params->>'tab' = 'history' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(ref)), '[]') INTO refs FROM (
      SELECT trade.id AS trade_id, jsonb_build_object('proposedAt', trade.proposed_at, 'tradeId', trade.id)::text AS cursor_token
      FROM public.trades trade
      WHERE trade.league_id = p_league_id AND trade.status <> 'pending'
        AND (trade.status IN ('accepted', 'completed') OR EXISTS (SELECT 1 FROM public.trade_participants participant
          WHERE participant.trade_id = trade.id AND participant.member_id = p_member_id))
        AND (p_params->>'cursor' IS NULL OR (trade.proposed_at, trade.id) < (
          ((p_params->>'cursor')::jsonb->>'proposedAt')::timestamptz, ((p_params->>'cursor')::jsonb->>'tradeId')::uuid))
      ORDER BY trade.proposed_at DESC, trade.id DESC LIMIT page_size + 1) ref;
  ELSIF p_params->>'tab'='offers' AND p_params->'offerDecisions'='true'::jsonb THEN
    boundary := (p_params->>'cursor')::jsonb;
    -- The legacy cursor has three tiers and cannot page through personal holds or separate recorded votes.
    WITH live AS MATERIALIZED (
      SELECT t.id, t.league_season_id, t.proposed_at, t.status, t.expires_at, t.veto_window_expires_at, party.member_id, party.accepted_at,
        CASE WHEN party.member_id IS NOT NULL AND t.status='accepted' THEN t.legality_issues END AS issues
      FROM public.trades t
      JOIN public.league_seasons s ON s.id=t.league_season_id AND s.league_id=p_league_id AND s.is_current
      LEFT JOIN public.trade_participants party ON party.trade_id=t.id AND party.member_id=p_member_id
      WHERE t.league_id=p_league_id AND t.replaced_by_trade_id IS NULL AND (
        (t.status='pending' AND party.member_id IS NOT NULL AND (t.expires_at IS NULL OR t.expires_at>now()))
        OR (t.status='accepted' AND party.member_id IS NOT NULL AND t.legality_issues<>'[]'::jsonb)
        OR (t.status='accepted' AND party.member_id IS NULL AND t.veto_window_expires_at>now()
          -- Display names cannot establish who participated. An unverifiable window stays in History.
          AND (EXISTS (SELECT FROM public.trade_participants p WHERE p.trade_id=t.id)
            OR EXISTS (SELECT FROM public.trade_items i WHERE i.trade_id=t.id AND i.from_member_id IS NOT NULL AND i.to_member_id IS NOT NULL))
          AND NOT EXISTS (SELECT FROM public.trade_items i WHERE i.trade_id=t.id AND p_member_id IN (i.from_member_id,i.to_member_id))))
    ), fixes AS (
      -- Save requires the entire personal plan to be legal, not just the issue shown on the card.
      SELECT id, (array_agg(jsonb_build_object('rule',reason->'rule','count',reason->'count',
        'limit',reason->'limit','message',reason->'message') ORDER BY ordinal))[1] AS fix
      FROM live CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(issues)='array' THEN issues END) WITH ORDINALITY r(reason,ordinal)
      WHERE reason->>'memberId'=p_member_id::text
      GROUP BY id
      HAVING bool_and((reason->>'rule' IN
        ('roster_size','active_slots','ir_limit','taxi_limit','ir_eligibility','taxi_eligibility',
         'destination_slot','taxi_incoming_only','reserved_capacity')
        AND NOT (reason->>'rule'='taxi_eligibility' AND EXISTS (
          SELECT FROM public.trade_items item JOIN public.roster_players roster
            ON roster.player_id=item.player_id AND roster.league_season_id=live.league_season_id
          WHERE item.trade_id=live.id AND item.to_member_id=p_member_id AND item.player_id::text=reason->>'playerId'
            AND roster.is_on_taxi))
        -- Move and drop choices for the same player can free only one slot.
        AND (SELECT count(DISTINCT COALESCE(move->>'playerId',move->>'action'))
          FROM jsonb_array_elements(reason->'suggestedMoves') move
          WHERE move->>'action' IN ('move','drop','change_destination','remove_move','change_plan')
            -- Suggestions can predate another offer or waiver locking the player. Match the plan editor's own-trade exemption.
            AND NOT EXISTS (SELECT FROM private.roster_action_blocks('trade_plan',p_league_id,live.league_season_id,
              p_member_id,ARRAY[live.id]) block WHERE block.asset_kind='player'
              AND block.asset_id::text=COALESCE(move->>'playerId',r.reason->>'playerId')))
          >= COALESCE((reason->>'count')::int,1)) IS TRUE)
    ), grouped AS MATERIALIZED (
      SELECT t.id, t.proposed_at, f.fix,
        CASE WHEN t.status='pending' THEN t.expires_at WHEN t.member_id IS NULL THEN t.veto_window_expires_at END AS deadline,
        CASE WHEN t.status='pending' THEN CASE WHEN t.accepted_at IS NULL THEN 3 ELSE 2 END
          WHEN f.id IS NOT NULL THEN 4
          WHEN vote.member_id IS NULL AND (context#>>'{league,trade_veto_mode}'='member_vote'
            OR (context#>>'{league,trade_veto_mode}'='commissioner' AND context#>>'{member,role}' IN ('commissioner','co_commissioner')))
            THEN 5 ELSE 1 END AS tier
      FROM live t LEFT JOIN fixes f ON f.id=t.id
      LEFT JOIN public.trade_vetos vote ON vote.trade_id=t.id AND vote.member_id=p_member_id
      WHERE t.status='pending' OR t.member_id IS NULL OR f.id IS NOT NULL
    ), page AS (
      -- Resolve a notification outside the loaded pages without scanning History or exposing an expired offer.
      SELECT * FROM grouped WHERE (p_params->>'offerId' IS NULL OR id::text=p_params->>'offerId')
        AND (boundary IS NULL OR (tier, proposed_at, id) <
          ((boundary->>'tier')::int,(boundary->>'at')::timestamptz,(boundary->>'id')::uuid))
      ORDER BY tier DESC, proposed_at DESC, id DESC LIMIT page_size + 1
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('trade_id',id,'fix',fix,'cursor_token',
        jsonb_build_object('tier',tier,'at',proposed_at,'id',id)::text) ORDER BY tier DESC, proposed_at DESC, id DESC),'[]'),
      (SELECT jsonb_build_object('vetoes',count(*) FILTER (WHERE tier=5),'fixes',count(*) FILTER (WHERE tier=4),
        'incoming',count(*) FILTER (WHERE tier=3),'waiting',count(*) FILTER (WHERE tier=2),
        'review',count(*) FILTER (WHERE tier=1),'validUntil',min(deadline)) FROM grouped)
    INTO refs, offer_counts FROM page;
  ELSE
    SELECT COALESCE(jsonb_agg(to_jsonb(ref)), '[]') INTO refs FROM public.get_trade_page_refs(p_member_id, p_league_id, page_size + 1, p_params->>'cursor') ref;
  END IF;
  has_more := jsonb_array_length(refs) > page_size;
  IF jsonb_array_length(refs)=0 THEN rows:='[]'::jsonb;
  ELSE
  rows := public.get_trade_cards(p_league_id,p_member_id,ARRAY(
    SELECT (ref->>'trade_id')::uuid FROM jsonb_array_elements(refs) WITH ORDINALITY refs(ref,ordinal)
    WHERE ordinal<=page_size ORDER BY ordinal));
  END IF;
  IF has_more THEN next_cursor := jsonb_build_object('token', refs->(page_size - 1)->>'cursor_token'); END IF;
  IF offer_counts IS NOT NULL THEN
    -- The shared renderer includes all plans for older readers. This feed only needs the viewer's plan.
    SELECT COALESCE(jsonb_agg(card || jsonb_build_object('rosterFix',ref->'fix',
      'completionFailureReason',ref#>'{fix,message}', 'routedItems', COALESCE((
        SELECT jsonb_agg(CASE WHEN item->>'toMemberId'=p_member_id::text THEN item ELSE item-'toIR'-'toTaxi' END ORDER BY i)
        FROM jsonb_array_elements(card->'routedItems') WITH ORDINALITY a(item,i)), '[]'), 'participants', COALESCE((
        SELECT jsonb_agg(CASE WHEN party->>'memberId'=p_member_id::text THEN party ELSE party-'dropPlayerIds'-'rosterMoves' END ORDER BY i)
        FROM jsonb_array_elements(card->'participants') WITH ORDINALITY p(party,i)), '[]')) ORDER BY ordinal),'[]')
    INTO rows FROM jsonb_array_elements(rows) WITH ORDINALITY c(card,ordinal)
      CROSS JOIN LATERAL (SELECT refs->(ordinal::int-1) AS ref) r;
    RETURN jsonb_build_object('context',context,'trades',rows,'hasMore',has_more,'nextCursor',next_cursor,
      'pendingIncomingCount',offer_counts->'incoming','offerCounts',offer_counts);
  END IF;
  rows := jsonb_build_object('context', context, 'trades', rows, 'hasMore', has_more, 'nextCursor', next_cursor,
    'pendingIncomingCount', context->'pendingIncomingCount');
  -- Filter-aware History never opens the Block or team picker. Older readers still use both fields.
  IF history_count IS NOT NULL THEN
    RETURN rows || jsonb_build_object('historyCount', history_count, 'historyManagers', COALESCE(matching_managers, '{}'));
  END IF;
  RETURN rows || jsonb_build_object('block', public.view_trade_block(p_league_id, p_member_id, p_params || jsonb_build_object('blockOnly', true))->'block',
    'members', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'team_name', team_name, 'role', role) ORDER BY id)
      FROM public.league_members WHERE league_id = p_league_id), '[]'));
END;
$$;
