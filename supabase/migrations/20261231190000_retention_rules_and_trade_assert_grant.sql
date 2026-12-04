-- Every public, private and analytics table must have a registered retention policy. Six tables added since
-- the last registration had none; all six are bounded, so they need a recorded policy rather than a worker.
INSERT INTO private.retention_rules(relation_name, retention_rule) VALUES
  ('private.cron_dispatch_claims', 'One row per cron job, claimed in place each period'),
  ('private.draft_pick_calendar_repairs', 'One repair record per league; league deletion cascades'),
  ('private.lineup_refill_requests', 'One pending request per member, deleted when the refill is claimed or completed; league deletion cascades'),
  ('private.public_api_buckets', 'Per-minute public read counters; public_admit_read deletes buckets older than two minutes'),
  ('public.draft_pick_swaps', 'Durable product history or current keyed state; retained with its owning entity'),
  ('public.nba_draft_class_imports', 'One import record per NBA draft year; replaced in place')
ON CONFLICT (relation_name) DO NOTHING;

-- Only its postgres-owned callers run this check; no client or service role should be able to.
REVOKE ALL ON FUNCTION private.assert_trade_assets_acceptance_ready(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
