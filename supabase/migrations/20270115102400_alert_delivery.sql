BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.dispatch_notification_delivery(p_now timestamptz,p_cycle bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item private.work_items%ROWTYPE;
BEGIN
  IF (SELECT paused FROM private.worker_controls WHERE id) THEN RETURN; END IF;
  -- Chunks commit separately, so an alert this scan created is newer than p_now. One that was sendable from creation
  -- is due at any clock; a postponed or retried one still waits for the scan's own time, real or simulated.
  IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE suppressed_at IS NULL AND delivered_at IS NULL
    AND dead_lettered_at IS NULL AND (available_at<=p_now OR available_at<=created_at)) THEN RETURN; END IF;
  PERFORM private.work_enqueue('process-trades','notification-scan:'||p_cycle,p_now,
    jsonb_build_object('notificationCycle',p_cycle));
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.work_claim',0)) THEN RETURN; END IF;
  WITH due AS (
    SELECT id FROM private.work_items WHERE kind='process-trades' AND status IN('pending','failed') AND due_at<=p_now
      AND (SELECT count(DISTINCT lease_token) FROM private.work_items WHERE status='running' AND lease_until>clock_timestamp())<4
    ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE private.work_items stored SET status='running',attempts=attempts+1,lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+interval '5 minutes',invocation_key=NULL
    FROM due WHERE stored.id=due.id RETURNING stored.* INTO item;
  IF FOUND THEN PERFORM private.work_execute(item.id,item.lease_token); END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_trade_status_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_type text;
  v_title text;
BEGIN
  IF OLD.status = 'accepted'::public.trade_status AND NEW.status = 'completed'::public.trade_status THEN
    v_event_type := 'trade_completed';
    v_title := 'Trade completed';
  ELSIF OLD.status = 'pending'::public.trade_status AND NEW.status = 'rejected'::public.trade_status THEN
    v_event_type := 'trade_rejected';
    v_title := 'Trade rejected';
  ELSIF OLD.status IN ('pending'::public.trade_status,'accepted'::public.trade_status) AND NEW.status = 'withdrawn'::public.trade_status THEN
    v_event_type := 'trade_withdrawn';
    v_title := 'Trade withdrawn';
    IF NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded') THEN
      v_title := 'Trade cancelled';
    END IF;
  ELSIF OLD.status = 'pending'::public.trade_status AND NEW.status = 'expired'::public.trade_status THEN
    v_event_type := 'trade_expired';
    v_title := 'Trade expired';
  ELSIF OLD.status = 'accepted'::public.trade_status AND NEW.status = 'vetoed'::public.trade_status THEN
    v_event_type := 'trade_vetoed';
    v_title := 'Trade vetoed';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notification_outbox (
    dedupe_key,
    member_id,
    event_type,
    title,
    body,
    data,
    category
  )
  SELECT
    format('%s:%s:%s', v_event_type, NEW.id, recipient.member_id),
    recipient.member_id,
    v_event_type,
    v_title,
    CASE v_event_type
      WHEN 'trade_completed' THEN 'Assets have moved. Check your roster.'
      WHEN 'trade_rejected' THEN 'Your trade offer was declined.'
      WHEN 'trade_withdrawn' THEN
        CASE WHEN NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded')
          THEN format('Your trade was cancelled: %s', rtrim(lower(left(NEW.completion_failure_reason,1)) || substr(NEW.completion_failure_reason,2), '.') || '.')
          ELSE 'A trade offer sent to you has been withdrawn.' END
      WHEN 'trade_expired' THEN 'One of your pending trade offers expired.'
      ELSE 'An accepted trade was vetoed before completion.'
    END,
    jsonb_build_object('tradeId', NEW.id, 'leagueId', NEW.league_id),
    'trade'
  FROM (
    SELECT participant.member_id
      FROM public.trade_participants AS participant
     WHERE participant.trade_id = NEW.id
       AND (v_event_type <> 'trade_withdrawn' OR participant.member_id <> NEW.proposer_member_id
         OR NEW.completion_failure_reason IN ('A player in this offer was traded','An asset in this offer was traded'))
       AND (v_event_type <> 'trade_rejected' OR participant.member_id = NEW.proposer_member_id OR participant.accepted_at IS NOT NULL)
  ) AS recipient
  WHERE EXISTS (SELECT 1 FROM public.league_members member WHERE member.id = recipient.member_id AND member.league_id = NEW.league_id)
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_is_stale(p_event text, p_data jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  d public.drafts%ROWTYPE;
  p public.snake_draft_picks%ROWTYPE;
  deadline timestamptz;
  current_pick uuid;
BEGIN
  IF p_event IN ('lineup_inactive','lineup_empty') THEN
    IF NOT coalesce(pg_input_is_valid(p_data->>'leagueId','uuid'),false)
      OR NOT coalesce(pg_input_is_valid(p_data->>'memberId','uuid'),false) THEN RETURN true; END IF;
    RETURN NOT EXISTS(SELECT 1 FROM private.notif_lineup_candidates_scoped(clock_timestamp(),(p_data->>'leagueId')::uuid,(p_data->>'memberId')::uuid) c
      WHERE c.event_type=p_event AND c.league_id::text=p_data->>'leagueId'
        AND c.member_id::text=p_data->>'memberId' AND c.game_date::text=p_data->>'gameDate'
        AND (p_event='lineup_empty' OR c.player_id::text=p_data->>'playerId'));
  END IF;
  IF p_event='matchup_close' THEN
    RETURN NOT EXISTS(SELECT 1 FROM public.matchups m
      JOIN public.league_seasons s ON s.id=m.league_season_id AND s.is_current
      JOIN public.season_weeks ending ON ending.season_year=s.season_year AND ending.week_number=COALESCE(m.end_week_number,m.week_number)
      WHERE m.id::text=p_data->>'matchupId' AND NOT m.is_finalized AND NOT m.is_voided AND m.winner_member_id IS NULL
        AND NOT m.week_number=ANY(s.skipped_weeks)
        AND (clock_timestamp() AT TIME ZONE 'America/New_York')::date=ending.week_end
        AND m.home_points IS NOT NULL AND m.away_points IS NOT NULL
        AND abs(m.home_points-m.away_points)<=greatest(10,(m.home_points+m.away_points)*0.025));
  END IF;
  IF p_event = 'trade_needs_attention' THEN
    IF NOT coalesce(pg_input_is_valid(p_data->>'tradeId','uuid'),false) THEN RETURN true; END IF;
    RETURN NOT EXISTS(SELECT 1 FROM public.trades t
      WHERE t.id = (p_data->>'tradeId')::uuid
        AND t.status = 'accepted'::public.trade_status
        AND jsonb_typeof(t.legality_issues) = 'array'
        AND jsonb_array_length(t.legality_issues) > 0
        AND (NULLIF(BTRIM(p_data->>'leagueId'),'') IS NULL OR t.league_id::text = p_data->>'leagueId'));
  END IF;
  IF p_event IN ('trade_offered','trade_countered','trade_edited') THEN
    RETURN coalesce(pg_input_is_valid(p_data->>'tradeId','uuid'),false) AND EXISTS(SELECT 1 FROM public.trades t
      WHERE t.id = (p_data->>'tradeId')::uuid AND t.status IN ('withdrawn'::public.trade_status,'expired'::public.trade_status));
  END IF;
  IF p_event NOT IN ('draft_on_clock','draft_coming_soon','draft_timer_expiring') THEN RETURN false; END IF;
  IF p_data ? 'draftId' AND p_data ? 'nominationOrder' THEN
    SELECT * INTO d FROM public.drafts WHERE id::text = p_data->>'draftId';
    IF d.id IS NULL OR d.is_mock OR d.draft_type <> 'auction' OR d.status NOT IN ('in_progress','paused')
      OR p_event = 'draft_timer_expiring'
      OR (SELECT count(*) FROM public.draft_audit_logs WHERE draft_id = d.id AND action = 'reset')::text IS DISTINCT FROM p_data->>'resets'
      THEN RETURN true; END IF;
    IF p_event = 'draft_coming_soon' THEN
      RETURN (d.current_nomination_order + 1)::text IS DISTINCT FROM p_data->>'nominationOrder';
    END IF;
    RETURN d.current_nomination_order::text IS DISTINCT FROM p_data->>'nominationOrder'
      OR EXISTS (SELECT 1 FROM public.nominations WHERE draft_id = d.id AND status = 'open');
  END IF;
  IF NOT (p_data ? 'draftId' AND p_data ? 'pickId') THEN RETURN true; END IF;
  SELECT * INTO d FROM public.drafts WHERE id::text = p_data->>'draftId';
  IF d.id IS NULL OR d.is_mock OR d.status NOT IN ('in_progress','paused') THEN RETURN true; END IF;
  SELECT * INTO p FROM public.snake_draft_picks WHERE id::text = p_data->>'pickId' AND draft_id = d.id;
  IF p.id IS NULL OR p.picked_at IS NOT NULL OR p.skipped_at IS NOT NULL THEN RETURN true; END IF;
  IF d.status = 'paused' THEN RETURN false; END IF;
  SELECT id, timer_expires_at INTO current_pick, deadline FROM public.snake_draft_picks
    WHERE draft_id = d.id AND picked_at IS NULL AND skipped_at IS NULL ORDER BY overall_pick LIMIT 1;
  RETURN deadline IS NULL OR deadline <= clock_timestamp()
    OR (p_event = 'draft_coming_soon' AND current_pick = p.id);
END;
$$;

CREATE OR REPLACE FUNCTION private.notif_waiver_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_event text;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF;
  v_event := CASE WHEN NEW.status = 'succeeded' THEN 'waiver_claim_won'
    WHEN NEW.status IN ('failed_priority','failed_roster') THEN 'waiver_claim_lost' END;
  IF v_event IS NOT NULL THEN
    PERFORM private.notif_enqueue(v_event,NEW.id::text,NEW.league_id,NEW.member_id,
      jsonb_build_object('claimId',NEW.id,'playerId',NEW.player_id,
        'body',COALESCE(NEW.failure_reason,'Your waiver claim succeeded.'),
        'title',CASE WHEN NEW.status = 'succeeded' THEN 'Waiver claim won' ELSE 'Waiver claim lost' END,
        'copy',CASE WHEN NEW.status = 'succeeded' THEN 'You won a player on waivers.'
          WHEN NULLIF(BTRIM(NEW.failure_reason), '') IS NOT NULL THEN format('Your waiver claim failed: %s',rtrim(private.notif_reason(NEW.failure_reason),'.')||'.')
          ELSE 'You did not get the player you claimed.' END));
    IF NOT EXISTS (SELECT 1 FROM public.waiver_claims pending WHERE pending.league_id = NEW.league_id
      AND pending.league_season_id = NEW.league_season_id AND pending.member_id = NEW.member_id
      AND pending.process_date <= NEW.process_date AND pending.status = 'pending') THEN
      PERFORM private.notif_enqueue('waivers_processed',NEW.league_season_id::text || ':' || NEW.process_date::text,
        NEW.league_id,NEW.member_id,jsonb_build_object('leagueSeasonId',NEW.league_season_id,
          'title','Waivers processed','copy','Your waiver claims were processed.'));
    END IF;
  END IF;
  IF NEW.status = 'failed_priority' AND EXISTS (
    SELECT 1 FROM public.waiver_claims winner
    JOIN public.leagues league ON league.id=winner.league_id AND league.waiver_mode='faab'
    WHERE winner.league_id=NEW.league_id AND winner.league_season_id=NEW.league_season_id
      AND winner.player_id=NEW.player_id AND winner.status='succeeded'
      AND winner.processed_at=NEW.processed_at AND winner.bid_amount>NEW.bid_amount
  ) THEN
    PERFORM private.notif_enqueue('faab_outbid',NEW.id::text,NEW.league_id,NEW.member_id,
      jsonb_build_object('claimId',NEW.id,'playerId',NEW.player_id,
        'title','FAAB outbid','copy','You were outbid on the waiver wire.'));
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
