-- Last night's games stay locked until midnight Pacific instead of 12 hours after tip-off,
-- and the nightly waiver run reads which teams get Auto IR before trades and claims.
-- Functions only; no table or data change.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

CREATE OR REPLACE FUNCTION private.roster_status_game_started(p_player_id uuid, p_clock timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH slate AS (
    SELECT (p_clock AT TIME ZONE 'America/New_York')::date AS today
  )
  -- Last night's games stay locked until midnight Pacific, when the nightly waiver run
  -- moves Out players to IR before trades and claims. A game still in progress stays locked.
  SELECT private.player_game_started(p_player_id, slate.today, p_clock) OR EXISTS (
    SELECT 1 FROM private.player_slate_games(p_player_id, slate.today - 1) game
    WHERE game.status = 'InProgress'
  ) OR (
    p_clock < (slate.today::timestamp AT TIME ZONE 'America/Los_Angeles')
    AND private.player_game_started(p_player_id, slate.today - 1, p_clock)
  )
  FROM slate
$$;

CREATE OR REPLACE FUNCTION public.get_nightly_auto_ir_members(p_timezone text)
RETURNS TABLE(league_id uuid, league_season_id uuid, member_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- The teams the morning Auto Lineup run gives Auto IR: every team in a league with
  -- league-wide Auto IR, and every team with Auto Lineup on.
  SELECT member.league_id, season.id, member.id
  FROM public.league_members member
  JOIN public.leagues league ON league.id = member.league_id
    AND league.status IN ('active', 'playoffs')
    AND COALESCE(league.timezone, 'America/Los_Angeles') = p_timezone
  JOIN public.league_seasons season ON season.league_id = league.id AND season.is_current
  LEFT JOIN private.league_roster_policies policy ON policy.league_id = league.id
  LEFT JOIN public.lineup_optimizer_settings setting
    ON setting.league_id = member.league_id AND setting.league_season_id = season.id
   AND setting.member_id = member.id
  WHERE (COALESCE(policy.auto_ir_all_members, false) AND policy.ir_activated_at IS NOT NULL)
     OR COALESCE(setting.enabled, false)
  ORDER BY member.league_id, member.id
$$;

REVOKE ALL ON FUNCTION public.get_nightly_auto_ir_members(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_nightly_auto_ir_members(text) TO service_role;

COMMIT;
