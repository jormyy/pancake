BEGIN;
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('idx_projections_player_week','player_projections_player_id_season_year_week_number_key'),
    ('idx_players_sportsdata_id','players_sportsdata_id_key'),
    ('idx_profiles_username','profiles_username_key'),
    ('idx_leagues_invite_code','leagues_invite_code_key'),
    ('idx_weekly_add_counts_member_week','weekly_add_counts_league_id_league_season_id_member_id_week_key')
  ) AS indexes(removed,retained) LOOP
    IF to_regclass('public.'||target.removed) IS NOT NULL THEN
      RAISE EXCEPTION 'Duplicate index % remains',target.removed;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.'||target.retained)
      AND indisunique AND indisvalid AND indisready) THEN
      RAISE EXCEPTION 'Retained unique index % is unavailable',target.retained;
    END IF;
  END LOOP;
END $$;

-- The performance linter flagged these gameplay and history foreign keys: without an index they lead, deleting the
-- parent row scans the whole child table.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(format('%s.%s',target.child,col.name),', ' ORDER BY target.child,col.name) INTO missing
  FROM (VALUES
    ('roster_players', ARRAY['league_season_id']), ('weekly_lineups', ARRAY['league_season_id','player_id']),
    ('matchups', ARRAY['league_season_id','winner_member_id']), ('standings', ARRAY['league_season_id']),
    ('drafts', ARRAY['league_season_id']), ('draft_picks', ARRAY['rookie_draft_id']),
    ('draft_orders', ARRAY['member_id']), ('draft_budgets', ARRAY['member_id']),
    ('nominations', ARRAY['current_bidder_id','nominating_member_id','winning_member_id']),
    ('snake_draft_picks', ARRAY['member_id','player_id']), ('waiver_priorities', ARRAY['league_season_id','member_id']),
    ('waiver_claims', ARRAY['drop_player_id','league_season_id']),
    ('waiver_wire_log', ARRAY['claimed_by_claim_id','dropped_by_member_id','league_season_id','player_id']),
    ('trades', ARRAY['league_season_id']), ('trade_vetos', ARRAY['member_id']),
    ('roster_transactions', ARRAY['league_season_id','related_claim_id','related_nomination_id','related_trade_id'])
  ) AS target(child,columns) CROSS JOIN LATERAL unnest(target.columns) AS col(name)
  WHERE NOT EXISTS (SELECT FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
    WHERE i.indrelid=('public.'||target.child)::regclass AND a.attname=col.name
      AND i.indisvalid AND i.indisready AND i.indpred IS NULL);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Unindexed gameplay foreign keys: %',missing; END IF;
END $$;
ROLLBACK;
