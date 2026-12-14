-- Canonical SQL source for public.get_nightly_auto_ir_members.
-- Edit this file first, then copy the changed function statement into a timestamped Supabase migration.
-- npm run check:db-function-sources verifies every latest migration function has exact source parity.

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
