-- Canonical SQL source for private.enqueue_trade_status_notification.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
