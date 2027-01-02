BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.public_read_v2(p_league_id uuid,p_resource text,p_params jsonb DEFAULT '{}',p_client_key text DEFAULT '')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET lock_timeout='1s' SET statement_timeout='5s' AS $$
DECLARE
  params jsonb:=coalesce(p_params,'{}');
  page_limit integer;
  page_offset integer;
  selected_season uuid;
  selected_year integer;
  result_rows jsonb;
  more boolean;
  field_name text;
  field_value jsonb;
  filter_spec jsonb:='{"leagues":["query"],"league":["season"],"seasons":[],"teams":["team","query"],"players":["player","query","position"],"free-agents":["player","query","position","season"],"rosters":["team","season"],"standings":["team"],"matchups":["team","week","season"],"scores":["team","week","season"],"schedule":["team","week","season"],"player-stats":["player","query","position","season"],"projections":["player","query","position"],"drafts":["draft","season"],"draft-results":["draft","team","season"],"picks":["team","season"],"trades":["trade","season","team"],"trade-assets":["trade","team"],"transactions":["team","season"],"player-games":["player","season","week","query"],"nba-games":["season","week","date","query"],"player-season-totals":["player","season","query","position"],"player-windows":["player","season","query","position","days"],"weekly-standings":["team","week","season"],"weeks":["week","season"],"league-history":["season"],"playoff-bracket":["team","week","season"],"playoff-seeds":["team","season"],"season-settings":["season"],"dynasty-rankings":["player","query","position","source"],"dynasty-pick-values":["season","tier","source"],"pick-values":["team","season","query"],"draft-order":["draft","team","season"],"draft-swaps":["team","season"],"trade-terms":["trade","team","season"],"rookie-prospects":["player","query","position"]}'::jsonb;
  sort_spec jsonb:='{"leagues":["id","name","status"],"league":["id","name","status","leagueId","seasonId","seasonYear","timezone","rosterSize","irSlots","taxiSlots","taxiRule","taxiMaxSeasons","teamLimit","auctionBudget","waiverMode","faabStartingBudget","weeklyAddLimit","tradeDeadline","tradeVetoMode","tradeVetoWindowHours","tradeVetoThresholdPercent","allowInactiveTrades","playoffStartWeek","playoffEntrants","rookieDraftOrder","futurePickYears","playoffTotalWeeks"],"seasons":["id","leagueId","seasonYear","isCurrent","regularSeasonStart","regularSeasonEnd"],"teams":["id","leagueId","name"],"players":["id","leagueId","name","nbaId","nbaTeam","position","injuryStatus","yearsExperience","status","birthdate","injuryReason","injuryExpectedReturn","nbaDraftNumber","careerGames","headshotUrl"],"free-agents":["id","leagueId","name","nbaId","nbaTeam","position","injuryStatus","yearsExperience","status","availability","waiverClearsAt","waiverEligible","birthdate","injuryReason","injuryExpectedReturn","nbaDraftNumber","careerGames","headshotUrl"],"rosters":["id","leagueId","seasonYear","teamId","isOnIR","isOnTaxi"],"standings":["id","leagueId","name","wins","losses","ties","pointsFor","pointsAgainst","maxPointsFor","rank"],"matchups":["id","leagueId","seasonYear","weekNumber","endWeekNumber","homeTeamId","awayTeamId","homeTeamName","awayTeamName","homePoints","awayPoints","finalized","winnerTeamId"],"scores":["id","leagueId","seasonYear","weekNumber","endWeekNumber","homeTeamId","awayTeamId","homeTeamName","awayTeamName","homePoints","awayPoints","finalized","winnerTeamId"],"schedule":["id","leagueId","seasonYear","weekNumber","endWeekNumber","homeTeamId","awayTeamId","homeTeamName","awayTeamName","homePoints","awayPoints","finalized","winnerTeamId"],"player-stats":["id","leagueId","name","nbaId","nbaTeam","position","injuryStatus","yearsExperience","status","seasonYear","fantasyPoints","gamesPlayed","points","rebounds","assists","steals","blocks","turnovers","threePointersMade","minutes","birthdate","injuryReason","injuryExpectedReturn","nbaDraftNumber","careerGames","headshotUrl","fieldGoalsMade","fieldGoalsAttempted","freeThrowsMade","freeThrowsAttempted","doubleDoubles","tripleDoubles"],"projections":["id","leagueId","name","nbaId","nbaTeam","position","injuryStatus","yearsExperience","status","date","source","fetchedAt","projectionStatus","fantasyPoints","points","rebounds","assists","steals","blocks","turnovers","minutes","birthdate","injuryReason","injuryExpectedReturn","nbaDraftNumber","careerGames","headshotUrl"],"drafts":["id","leagueId","seasonYear","draftType","status","scheduledAt","startedAt","completedAt"],"draft-results":["id","leagueId","seasonYear","draftId","draftType","overallPick","round","teamId","teamName","playerId","playerName","pickedAt","price"],"picks":["id","leagueId","seasonYear","round","teamId","originalTeamId","isUsed"],"trades":["id","leagueId","seasonYear","status","completedAt","proposerTeamId","recipientTeamId"],"trade-assets":["id","leagueId","tradeId","status","completedAt","fromTeamId","toTeamId","kind","playerId","playerName","pickId","pickSeasonYear","pickRound"],"transactions":["id","leagueId","teamId","teamName","playerId","playerName","type","occurredAt","tradeId"],"player-games":["id","leagueId","playerId","playerName","seasonYear","weekNumber","gameDate","opponent","isHome","homeTeam","awayTeam","didNotPlay","minutesPlayed","points","rebounds","offensiveRebounds","defensiveRebounds","assists","steals","blocks","turnovers","personalFouls","fieldGoalsMade","fieldGoalsAttempted","threePointersMade","threePointersAttempted","freeThrowsMade","freeThrowsAttempted","plusMinus","doubleDouble","tripleDouble","fantasyPoints","gameStatus","gameStatusText","gameTime"],"nba-games":["id","leagueId","nbaGameId","seasonYear","weekNumber","gameDate","gameTime","startedAt","endedAt","status","statusText","homeTeam","awayTeam","homeScore","awayScore"],"player-season-totals":["id","leagueId","playerId","playerName","nbaTeam","position","seasonYear","gamesPlayed","minutesPlayed","points","rebounds","offensiveRebounds","defensiveRebounds","assists","steals","blocks","turnovers","personalFouls","fieldGoalsMade","fieldGoalsAttempted","threePointersMade","threePointersAttempted","freeThrowsMade","freeThrowsAttempted","plusMinus","doubleDoubles","tripleDoubles"],"player-windows":["id","leagueId","playerId","playerName","nbaTeam","position","seasonYear","days","startDate","endDate","avgFantasyPoints","avgPoints","avgRebounds","avgAssists","avgSteals","avgBlocks","avgTurnovers","avgThreePointersMade","avgMinutesPlayed","gamesPlayed"],"weekly-standings":["id","leagueId","seasonYear","weekNumber","teamId","teamName","wins","losses","ties","pointsFor","pointsAgainst","maxPossiblePoints"],"weeks":["id","leagueId","seasonYear","weekNumber","weekStart","weekEnd"],"league-history":["id","leagueId","seasonYear","championId","championName","runnerUpId","runnerUpName","teamCount","gameCount","pointsFor"],"playoff-bracket":["id","leagueId","seasonYear","weekNumber","endWeekNumber","matchupType","playoffRound","playoffPosition","homeTeamId","homeTeamName","homeSeed","awayTeamId","awayTeamName","awaySeed","homePoints","awayPoints","finalized","winnerTeamId"],"playoff-seeds":["id","leagueId","seasonYear","seed","teamId","teamName"],"season-settings":["id","leagueId","seasonYear","isCurrent","playoffStartWeek","playoffEntrants","tradeDeadline","regularSeasonStart","regularSeasonEnd"],"dynasty-rankings":["id","leagueId","playerId","playerName","nbaTeam","source","scoringFormat","sourceRank","dynastyRank","rankChange","tradeValue","age","fetchedAt"],"dynasty-pick-values":["id","leagueId","draftYear","round","tier","tradeValue","source","derived","fetchedAt"],"pick-values":["id","leagueId","seasonYear","round","teamId","teamName","originalTeamId","originalTeamName","isUsed","usedAt","predictedTradeValue","predictedAt","predictionVersion","projectedSlot","slotProjectionVersion","slotProjectedAt"],"draft-order":["id","leagueId","seasonYear","draftId","draftType","position","teamId","teamName"],"draft-swaps":["id","leagueId","seasonYear","round","status","holderTeamId","holderTeamName","counterpartyTeamId","counterpartyTeamName","holderOverallPick","counterpartyOverallPick","draftId","resolvedAt","createdAt"],"trade-terms":["id","leagueId","tradeId","seasonYear","completedAt","fromTeamId","fromTeamName","toTeamId","toTeamName","side","kind","playerId","playerName","pickId","pickSeasonYear","pickRound","toIR","toTaxi"],"rookie-prospects":["id","leagueId","draftId","playerName","nbaTeam","position","nbaId","draftYear","draftRound","draftOverallPick","injuryStatus","headshotUrl"]}'::jsonb;
BEGIN
  IF p_client_key IS NULL OR p_client_key !~ '^[a-f0-9]{64}$' THEN RETURN jsonb_build_object('status',400); END IF;
  IF p_resource IS NULL OR NOT (filter_spec ? p_resource) THEN RETURN jsonb_build_object('status',404); END IF;
  IF jsonb_typeof(params)<>'object' THEN RETURN jsonb_build_object('status',400); END IF;
  FOR field_name,field_value IN SELECT key,value FROM jsonb_each(params) LOOP
    IF field_name IN ('team','player','draft','trade') THEN
      IF jsonb_typeof(field_value)<>'string' OR (params->>field_name) !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN RETURN jsonb_build_object('status',400); END IF;
      params:=jsonb_set(params,ARRAY[field_name],to_jsonb(lower(params->>field_name)));
    ELSIF field_name IN ('limit','offset','season','week','days') THEN
      IF jsonb_typeof(field_value) NOT IN ('string','number') OR (params->>field_name) !~ '^[0-9]+$' OR length(params->>field_name)>9 THEN RETURN jsonb_build_object('status',400); END IF;
      IF field_name='days' AND (params->>'days')::integer NOT IN (7,15) THEN RETURN jsonb_build_object('status',400); END IF;
    ELSIF field_name='date' THEN
      IF jsonb_typeof(field_value)<>'string' OR (params->>'date') !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN jsonb_build_object('status',400); END IF;
      BEGIN
        PERFORM (params->>'date')::date;
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
        RETURN jsonb_build_object('status',400);
      END;
    ELSE
      IF jsonb_typeof(field_value)<>'string' OR length(params->>field_name)>100 OR (params->>field_name) ~ '[[:cntrl:]]' THEN RETURN jsonb_build_object('status',400); END IF;
    END IF;
  END LOOP;
  IF params ? 'season' AND (params->>'season')::integer NOT BETWEEN 1 AND 2200 THEN RETURN jsonb_build_object('status',400); END IF;
  IF params ? 'week' AND (params->>'week')::integer NOT BETWEEN 1 AND 60 THEN RETURN jsonb_build_object('status',400); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(params) k
    WHERE k NOT IN ('limit','offset','sort','direction') AND NOT ((filter_spec->p_resource) ? k)) THEN RETURN jsonb_build_object('status',400); END IF;
  IF params ? 'sort' AND NOT ((sort_spec->p_resource) ? (params->>'sort')) THEN RETURN jsonb_build_object('status',400); END IF;
  IF params ? 'direction' AND params->>'direction' NOT IN ('asc','desc') THEN RETURN jsonb_build_object('status',400); END IF;
  page_limit:=coalesce((params->>'limit')::integer,25);
  page_offset:=coalesce((params->>'offset')::integer,0);
  IF page_limit NOT BETWEEN 1 AND 50 OR page_offset NOT BETWEEN 0 AND 100000 THEN RETURN jsonb_build_object('status',400); END IF;
  IF p_resource<>'leagues' AND NOT EXISTS(SELECT 1 FROM public.leagues WHERE id=p_league_id AND deleted_at IS NULL) THEN RETURN jsonb_build_object('status',404); END IF;
  IF params ? 'team' AND NOT EXISTS(SELECT 1 FROM public.league_members WHERE id=(params->>'team')::uuid AND league_id=p_league_id) THEN RETURN jsonb_build_object('status',404); END IF;
  IF params ? 'player' AND NOT EXISTS(SELECT 1 FROM public.players WHERE id=(params->>'player')::uuid) THEN RETURN jsonb_build_object('status',404); END IF;
  IF params ? 'draft' AND NOT EXISTS(SELECT 1 FROM public.drafts WHERE id=(params->>'draft')::uuid AND league_id=p_league_id AND NOT is_mock) THEN RETURN jsonb_build_object('status',404); END IF;
  IF params ? 'trade' AND NOT EXISTS(SELECT 1 FROM public.trades WHERE id=(params->>'trade')::uuid AND league_id=p_league_id AND status='completed' AND completed_at IS NOT NULL) THEN RETURN jsonb_build_object('status',404); END IF;
  SELECT id,season_year INTO selected_season,selected_year FROM public.league_seasons
    WHERE league_id=p_league_id AND (params->>'season' IS NULL OR season_year=(params->>'season')::integer)
    ORDER BY is_current DESC,season_year DESC,id LIMIT 1;
  selected_year:=coalesce((params->>'season')::integer,selected_year,public.current_season_year_et());
  CASE p_resource
    WHEN 'leagues' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          l.id,
          'name',
          to_jsonb(left((l.name)::text,1024)),
          'status',
          l.status::text) AS data
        FROM public.leagues l
        WHERE (l.deleted_at IS NULL) AND l.deleted_at IS NULL
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'league' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          l.id,
          'name',
          to_jsonb(left((l.name)::text,1024)),
          'status',
          l.status::text,
          'leagueId',
          l.id,
          'seasonId',
          selected_season,
          'seasonYear',
          selected_year,
          'timezone',
          to_jsonb(left((l.timezone)::text,1024)),
          'rosterSize',
          l.roster_size,
          'irSlots',
          l.ir_slots,
          'taxiSlots',
          l.taxi_slots,
          'taxiRule',
          l.taxi_rule,
          'taxiMaxSeasons',
          l.taxi_max_seasons,
          'teamLimit',
          l.team_limit,
          'auctionBudget',
          l.auction_budget,
          'waiverMode',
          l.waiver_mode,
          'faabStartingBudget',
          l.faab_starting_budget,
          'weeklyAddLimit',
          l.weekly_add_limit,
          'tradeDeadline',
          l.trade_deadline,
          'tradeVetoMode',
          l.trade_veto_mode,
          'tradeVetoWindowHours',
          l.trade_veto_window_hours,
          'tradeVetoThresholdPercent',
          l.trade_veto_threshold_percent,
          'allowInactiveTrades',
          l.allow_inactive_trades,
          'playoffStartWeek',
          l.playoff_start_week,
          'playoffEntrants',
          l.playoff_entrants,
          'rookieDraftOrder',
          l.rookie_draft_order,
          'futurePickYears',
          l.future_pick_years,
          'scoringSettings',
          (SELECT jsonb_build_object('points',bounded.value->'points','rebounds',bounded.value->'rebounds','assists',bounded.value->'assists','steals',bounded.value->'steals','blocks',bounded.value->'blocks','turnovers',bounded.value->'turnovers','three_pointers_made',bounded.value->'three_pointers_made','field_goals_made',bounded.value->'field_goals_made','field_goals_attempted',bounded.value->'field_goals_attempted','free_throws_made',bounded.value->'free_throws_made','free_throws_attempted',bounded.value->'free_throws_attempted','double_double',bounded.value->'double_double','triple_double',bounded.value->'triple_double') FROM (SELECT to_jsonb(jsonb_build_object('points',l.scoring_settings->'points','rebounds',l.scoring_settings->'rebounds','assists',l.scoring_settings->'assists','steals',l.scoring_settings->'steals','blocks',l.scoring_settings->'blocks','turnovers',l.scoring_settings->'turnovers','three_pointers_made',l.scoring_settings->'three_pointers_made','field_goals_made',l.scoring_settings->'field_goals_made','field_goals_attempted',l.scoring_settings->'field_goals_attempted','free_throws_made',l.scoring_settings->'free_throws_made','free_throws_attempted',l.scoring_settings->'free_throws_attempted','double_double',l.scoring_settings->'double_double','triple_double',l.scoring_settings->'triple_double')) AS value OFFSET 0) bounded),
          'playoffRoundLengths',
          CASE WHEN to_jsonb(l.playoff_round_lengths) IS NULL OR to_jsonb(l.playoff_round_lengths)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(l.playoff_round_lengths)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=20) END,
          'playoffRoundWeeks',
          CASE WHEN to_jsonb(l.playoff_round_weeks) IS NULL OR to_jsonb(l.playoff_round_weeks)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(l.playoff_round_weeks)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=20) END,
          'playoffTotalWeeks',
          l.playoff_total_weeks,
          'lineupSlots',
          (SELECT coalesce(jsonb_agg((SELECT jsonb_build_object('slotType',bounded.value->'slotType','slotCount',bounded.value->'slotCount') FROM (SELECT element.value AS value OFFSET 0) bounded) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(coalesce((SELECT jsonb_agg(jsonb_build_object('slotType',slot.slot_type,'slotCount',slot.slot_count) ORDER BY slot.slot_type) FROM public.lineup_slot_templates slot WHERE slot.league_id=l.id),'[]'::jsonb))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=20),
          'waiverOrder',
          (SELECT coalesce(jsonb_agg((SELECT jsonb_build_object('teamId',bounded.value->'teamId','priority',bounded.value->'priority') FROM (SELECT element.value AS value OFFSET 0) bounded) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(coalesce((SELECT jsonb_agg(jsonb_build_object('teamId',w.member_id,'priority',w.priority) ORDER BY w.priority,w.member_id) FROM public.waiver_priorities w JOIN public.league_members member ON member.id=w.member_id AND member.league_id=w.league_id WHERE w.league_id=l.id AND w.league_season_id=selected_season),'[]'::jsonb))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=100)) AS data
        FROM public.leagues l
        WHERE (l.deleted_at IS NULL AND l.id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE true
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'seasons' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          s.id,
          'leagueId',
          s.league_id,
          'seasonYear',
          s.season_year,
          'isCurrent',
          s.is_current,
          'regularSeasonStart',
          s.regular_season_start,
          'regularSeasonEnd',
          s.regular_season_end) AS data
        FROM public.league_seasons s
        WHERE (s.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE true
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'teams' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'name',
          coalesce(m.team_name,'Team')) AS data
        FROM public.league_members m
        WHERE (m.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'id'=params->>'team') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'players' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p_league_id,
          'name',
          to_jsonb(left((p.display_name)::text,1024)),
          'nbaId',
          to_jsonb(left((p.nba_id)::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,1024)),
          'position',
          p.position::text,
          'injuryStatus',
          to_jsonb(left((p.injury_status)::text,1024)),
          'yearsExperience',
          p.years_exp,
          'status',
          to_jsonb(left((p.status)::text,1024)),
          'birthdate',
          p.birthdate,
          'injuryReason',
          to_jsonb(left((p.injury_reason)::text,1024)),
          'injuryExpectedReturn',
          to_jsonb(left((p.injury_expected_return)::text,1024)),
          'nbaDraftNumber',
          p.nba_draft_number,
          'careerGames',
          p.career_regular_season_games,
          'headshotUrl',
          to_jsonb(left((p.headshot_url)::text,1024)),
          'eligiblePositions',
          CASE WHEN to_jsonb(p.eligible_positions) IS NULL OR to_jsonb(p.eligible_positions)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),32)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(p.eligible_positions)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=10) END) AS data
        FROM public.players p
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'id'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'free-agents' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p_league_id,
          'name',
          to_jsonb(left((p.display_name)::text,1024)),
          'nbaId',
          to_jsonb(left((p.nba_id)::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,1024)),
          'position',
          p.position::text,
          'injuryStatus',
          to_jsonb(left((p.injury_status)::text,1024)),
          'yearsExperience',
          p.years_exp,
          'status',
          to_jsonb(left((p.status)::text,1024)),
          'availability',
          CASE WHEN hold.clears_at IS NULL THEN 'free-agent' ELSE 'waivers' END,
          'waiverClearsAt',
          hold.clears_at,
          'waiverEligible',
          true,
          'birthdate',
          p.birthdate,
          'injuryReason',
          to_jsonb(left((p.injury_reason)::text,1024)),
          'injuryExpectedReturn',
          to_jsonb(left((p.injury_expected_return)::text,1024)),
          'nbaDraftNumber',
          p.nba_draft_number,
          'careerGames',
          p.career_regular_season_games,
          'headshotUrl',
          to_jsonb(left((p.headshot_url)::text,1024)),
          'eligiblePositions',
          CASE WHEN to_jsonb(p.eligible_positions) IS NULL OR to_jsonb(p.eligible_positions)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),32)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(p.eligible_positions)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=10) END) AS data
        FROM public.players p LEFT JOIN public.roster_players r ON r.player_id=p.id AND r.league_id=p_league_id AND r.league_season_id=selected_season LEFT JOIN LATERAL (SELECT max(w.clears_at) AS clears_at FROM public.waiver_wire_log w WHERE w.player_id=p.id AND w.league_id=p_league_id AND w.league_season_id=selected_season AND w.cleared_at IS NULL AND w.clears_at>now()) hold ON true
        WHERE (r.id IS NULL)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'id'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'rosters' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          r.id,
          'leagueId',
          r.league_id,
          'seasonYear',
          selected_year,
          'teamId',
          r.member_id,
          'isOnIR',
          r.is_on_ir,
          'isOnTaxi',
          r.is_on_taxi,
          'player',
          (SELECT jsonb_build_object('id',bounded.value->'id','name',to_jsonb(left((bounded.value->'name' #>> '{}'),1024)),'nbaId',to_jsonb(left((bounded.value->'nbaId' #>> '{}'),1024)),'nbaTeam',to_jsonb(left((bounded.value->'nbaTeam' #>> '{}'),1024)),'position',bounded.value->'position','injuryStatus',to_jsonb(left((bounded.value->'injuryStatus' #>> '{}'),1024)),'yearsExperience',bounded.value->'yearsExperience','status',to_jsonb(left((bounded.value->'status' #>> '{}'),1024)),'birthdate',bounded.value->'birthdate','injuryReason',to_jsonb(left((bounded.value->'injuryReason' #>> '{}'),1024)),'injuryExpectedReturn',to_jsonb(left((bounded.value->'injuryExpectedReturn' #>> '{}'),1024)),'nbaDraftNumber',bounded.value->'nbaDraftNumber','careerGames',bounded.value->'careerGames','headshotUrl',to_jsonb(left((bounded.value->'headshotUrl' #>> '{}'),1024)),'eligiblePositions',CASE WHEN bounded.value->'eligiblePositions' IS NULL OR bounded.value->'eligiblePositions'='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),32)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(bounded.value->'eligiblePositions') WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=10) END) FROM (SELECT to_jsonb(jsonb_build_object('id',p.id,'name',p.display_name,'nbaId',p.nba_id,'nbaTeam',p.nba_team,'position',p.position::text,'injuryStatus',p.injury_status,'yearsExperience',p.years_exp,'status',p.status,'birthdate',p.birthdate,'injuryReason',p.injury_reason,'injuryExpectedReturn',p.injury_expected_return,'nbaDraftNumber',p.nba_draft_number,'careerGames',p.career_regular_season_games,'headshotUrl',p.headshot_url,'eligiblePositions',p.eligible_positions)) AS value OFFSET 0) bounded)) AS data
        FROM public.roster_players r JOIN public.players p ON p.id=r.player_id JOIN public.league_members m ON m.id=r.member_id AND m.league_id=r.league_id
        WHERE (r.league_id=p_league_id AND r.league_season_id=selected_season)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'standings' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'name',
          coalesce(m.team_name,'Team'),
          'wins',
          coalesce(c.wins,0),
          'losses',
          coalesce(c.losses,0),
          'ties',
          coalesce(c.ties,0),
          'pointsFor',
          coalesce(c.points_for,0),
          'pointsAgainst',
          coalesce(c.points_against,0),
          'maxPointsFor',
          coalesce(c.max_points_for,0),
          'rank',
          row_number() OVER (ORDER BY (coalesce(c.wins,0)+0.5*coalesce(c.ties,0))/greatest(coalesce(c.wins+c.losses+c.ties,0),1) DESC,coalesce(c.points_for,0)/greatest(coalesce(c.wins+c.losses+c.ties,0),1) DESC,coalesce(c.max_points_for,0) DESC,coalesce(c.points_against,0),m.team_name,m.id)) AS data
        FROM public.league_members m LEFT JOIN public.standings_current c ON c.member_id=m.id AND c.league_season_id=selected_season
        WHERE (m.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'id'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','rank'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','rank'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','rank'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','rank'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'matchups' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'seasonYear',
          selected_year,
          'weekNumber',
          m.week_number,
          'endWeekNumber',
          coalesce(m.end_week_number,m.week_number),
          'homeTeamId',
          m.home_member_id,
          'awayTeamId',
          m.away_member_id,
          'homeTeamName',
          h.team_name,
          'awayTeamName',
          a.team_name,
          'homePoints',
          m.home_points,
          'awayPoints',
          m.away_points,
          'finalized',
          m.is_finalized,
          'winnerTeamId',
          m.winner_member_id) AS data
        FROM public.matchups m JOIN public.league_members h ON h.id=m.home_member_id AND h.league_id=m.league_id JOIN public.league_members a ON a.id=m.away_member_id AND a.league_id=m.league_id
        WHERE (m.league_id=p_league_id AND m.league_season_id=selected_season AND NOT m.is_voided) AND m.is_voided=false
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'homeTeamId'=params->>'team' OR data->>'awayTeamId'=params->>'team') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'endWeekNumber')::integer)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'scores' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'seasonYear',
          selected_year,
          'weekNumber',
          m.week_number,
          'endWeekNumber',
          coalesce(m.end_week_number,m.week_number),
          'homeTeamId',
          m.home_member_id,
          'awayTeamId',
          m.away_member_id,
          'homeTeamName',
          h.team_name,
          'awayTeamName',
          a.team_name,
          'homePoints',
          m.home_points,
          'awayPoints',
          m.away_points,
          'finalized',
          m.is_finalized,
          'winnerTeamId',
          m.winner_member_id) AS data
        FROM public.matchups m JOIN public.league_members h ON h.id=m.home_member_id AND h.league_id=m.league_id JOIN public.league_members a ON a.id=m.away_member_id AND a.league_id=m.league_id
        WHERE (m.league_id=p_league_id AND m.league_season_id=selected_season AND NOT m.is_voided) AND m.is_voided=false
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'homeTeamId'=params->>'team' OR data->>'awayTeamId'=params->>'team') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'endWeekNumber')::integer)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'schedule' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'seasonYear',
          selected_year,
          'weekNumber',
          m.week_number,
          'endWeekNumber',
          coalesce(m.end_week_number,m.week_number),
          'homeTeamId',
          m.home_member_id,
          'awayTeamId',
          m.away_member_id,
          'homeTeamName',
          h.team_name,
          'awayTeamName',
          a.team_name,
          'homePoints',
          m.home_points,
          'awayPoints',
          m.away_points,
          'finalized',
          m.is_finalized,
          'winnerTeamId',
          m.winner_member_id) AS data
        FROM public.matchups m JOIN public.league_members h ON h.id=m.home_member_id AND h.league_id=m.league_id JOIN public.league_members a ON a.id=m.away_member_id AND a.league_id=m.league_id
        WHERE (m.league_id=p_league_id AND m.league_season_id=selected_season AND NOT m.is_voided) AND m.is_voided=false
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'homeTeamId'=params->>'team' OR data->>'awayTeamId'=params->>'team') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'endWeekNumber')::integer)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'player-stats' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p_league_id,
          'name',
          to_jsonb(left((p.display_name)::text,1024)),
          'nbaId',
          to_jsonb(left((p.nba_id)::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,1024)),
          'position',
          p.position::text,
          'injuryStatus',
          to_jsonb(left((p.injury_status)::text,1024)),
          'yearsExperience',
          p.years_exp,
          'status',
          to_jsonb(left((p.status)::text,1024)),
          'seasonYear',
          selected_year,
          'fantasyPoints',
          coalesce(c.avg_fantasy_points,fp.avg_fantasy_points),
          'gamesPlayed',
          coalesce((c.averages->>'games_played')::integer,a.games_played),
          'points',
          coalesce((c.averages->>'avg_points')::numeric,a.avg_points),
          'rebounds',
          coalesce((c.averages->>'avg_rebounds')::numeric,a.avg_rebounds),
          'assists',
          coalesce((c.averages->>'avg_assists')::numeric,a.avg_assists),
          'steals',
          coalesce((c.averages->>'avg_steals')::numeric,a.avg_steals),
          'blocks',
          coalesce((c.averages->>'avg_blocks')::numeric,a.avg_blocks),
          'turnovers',
          coalesce((c.averages->>'avg_turnovers')::numeric,a.avg_turnovers),
          'threePointersMade',
          coalesce((c.averages->>'avg_three_pointers_made')::numeric,a.avg_three_pointers_made),
          'minutes',
          coalesce((c.averages->>'avg_minutes_played')::numeric,a.avg_minutes_played),
          'birthdate',
          p.birthdate,
          'injuryReason',
          to_jsonb(left((p.injury_reason)::text,1024)),
          'injuryExpectedReturn',
          to_jsonb(left((p.injury_expected_return)::text,1024)),
          'nbaDraftNumber',
          p.nba_draft_number,
          'careerGames',
          p.career_regular_season_games,
          'headshotUrl',
          to_jsonb(left((p.headshot_url)::text,1024)),
          'eligiblePositions',
          CASE WHEN to_jsonb(p.eligible_positions) IS NULL OR to_jsonb(p.eligible_positions)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),32)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(p.eligible_positions)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=10) END,
          'fieldGoalsMade',
          coalesce((c.averages->>'avg_field_goals_made')::numeric,a.avg_field_goals_made),
          'fieldGoalsAttempted',
          coalesce((c.averages->>'avg_field_goals_attempted')::numeric,a.avg_field_goals_attempted),
          'freeThrowsMade',
          coalesce((c.averages->>'avg_free_throws_made')::numeric,a.avg_free_throws_made),
          'freeThrowsAttempted',
          coalesce((c.averages->>'avg_free_throws_attempted')::numeric,a.avg_free_throws_attempted),
          'doubleDoubles',
          coalesce((c.averages->>'double_doubles')::numeric,a.double_doubles),
          'tripleDoubles',
          coalesce((c.averages->>'triple_doubles')::numeric,a.triple_doubles)) AS data
        FROM public.players p LEFT JOIN public.player_season_averages c ON c.player_id=p.id AND c.league_id=p_league_id AND c.season_year=selected_year LEFT JOIN public.mv_player_season_averages a ON a.player_id=p.id AND a.season_year=selected_year LEFT JOIN public.v_player_avg_fantasy_points fp ON fp.player_id=p.id AND fp.league_id=p_league_id AND fp.season_year=selected_year
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'id'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'projections' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p_league_id,
          'name',
          to_jsonb(left((p.display_name)::text,1024)),
          'nbaId',
          to_jsonb(left((p.nba_id)::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,1024)),
          'position',
          p.position::text,
          'injuryStatus',
          to_jsonb(left((p.injury_status)::text,1024)),
          'yearsExperience',
          p.years_exp,
          'status',
          to_jsonb(left((p.status)::text,1024)),
          'date',
          pr.projection_date,
          'source',
          to_jsonb(left((pr.projection_source)::text,1024)),
          'fetchedAt',
          pr.projection_fetched_at,
          'projectionStatus',
          to_jsonb(left((pr.projection_status)::text,1024)),
          'fantasyPoints',
          pr.projection_fantasy_points,
          'points',
          pr.projection_points,
          'rebounds',
          pr.projection_rebounds,
          'assists',
          pr.projection_assists,
          'steals',
          pr.projection_steals,
          'blocks',
          pr.projection_blocks,
          'turnovers',
          pr.projection_turnovers,
          'minutes',
          pr.projection_minutes,
          'birthdate',
          p.birthdate,
          'injuryReason',
          to_jsonb(left((p.injury_reason)::text,1024)),
          'injuryExpectedReturn',
          to_jsonb(left((p.injury_expected_return)::text,1024)),
          'nbaDraftNumber',
          p.nba_draft_number,
          'careerGames',
          p.career_regular_season_games,
          'headshotUrl',
          to_jsonb(left((p.headshot_url)::text,1024)),
          'eligiblePositions',
          CASE WHEN to_jsonb(p.eligible_positions) IS NULL OR to_jsonb(p.eligible_positions)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),32)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(p.eligible_positions)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=10) END) AS data
        FROM public.players p LEFT JOIN private.public_projection_rows(p_league_id,selected_year,(now() AT TIME ZONE 'America/New_York')::date) pr ON pr.player_id=p.id
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'id'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'name'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','name'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'drafts' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          d.id,
          'leagueId',
          d.league_id,
          'seasonYear',
          selected_year,
          'draftType',
          d.draft_type::text,
          'status',
          d.status::text,
          'scheduledAt',
          d.scheduled_at,
          'startedAt',
          d.started_at,
          'completedAt',
          d.completed_at) AS data
        FROM public.drafts d
        WHERE (d.league_id=p_league_id AND d.league_season_id=selected_season AND NOT d.is_mock) AND d.is_mock=false
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'draft' IS NULL OR data->>'id'=params->>'draft')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','id'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'draft-results' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          pick.id,
          'leagueId',
          d.league_id,
          'seasonYear',
          selected_year,
          'draftId',
          d.id,
          'draftType',
          d.draft_type::text,
          'overallPick',
          pick.overall_pick,
          'round',
          pick.round,
          'teamId',
          pick.member_id,
          'teamName',
          m.team_name,
          'playerId',
          p.id,
          'playerName',
          to_jsonb(left((p.display_name)::text,1024)),
          'pickedAt',
          pick.picked_at,
          'price',
          pick.price) AS data
        FROM (SELECT s.id,s.draft_id,s.member_id,s.player_id,s.overall_pick,s.round,s.picked_at,NULL::integer AS price FROM public.snake_draft_picks s WHERE s.player_id IS NOT NULL AND s.picked_at IS NOT NULL UNION ALL SELECT n.id,n.draft_id,n.winning_member_id,n.player_id,n.nomination_order,NULL::integer,n.closed_at,n.final_price FROM public.nominations n WHERE n.status='sold' AND n.winning_member_id IS NOT NULL) pick JOIN public.drafts d ON d.id=pick.draft_id JOIN public.players p ON p.id=pick.player_id JOIN public.league_members m ON m.id=pick.member_id AND m.league_id=d.league_id
        WHERE (d.league_id=p_league_id AND d.league_season_id=selected_season AND NOT d.is_mock AND d.status='completed') AND d.is_mock=false AND d.status='completed'
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'draft' IS NULL OR data->>'draftId'=params->>'draft') AND (params->>'team' IS NULL OR data->>'teamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END DESC NULLS LAST, data->'overallPick' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END DESC NULLS LAST, data->'overallPick' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'picks' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p.league_id,
          'seasonYear',
          p.season_year,
          'round',
          p.round,
          'teamId',
          p.current_owner_id,
          'originalTeamId',
          p.original_owner_id,
          'isUsed',
          p.is_used) AS data
        FROM public.draft_picks p
        WHERE (p.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'trades' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          t.id,
          'leagueId',
          t.league_id,
          'seasonYear',
          s.season_year,
          'status',
          t.status::text,
          'completedAt',
          t.completed_at,
          'proposerTeamId',
          t.proposer_member_id,
          'recipientTeamId',
          t.recipient_member_id,
          'teamIds',
          (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(ARRAY(SELECT participant.member_id::text FROM public.trade_participants participant WHERE participant.trade_id=t.id AND participant.league_id=t.league_id ORDER BY participant.member_id))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=12)) AS data
        FROM public.trades t JOIN public.league_seasons s ON s.id=t.league_season_id AND s.league_id=t.league_id
        WHERE (t.league_id=p_league_id AND t.status='completed' AND t.completed_at IS NOT NULL) AND t.status='completed' AND t.completed_at IS NOT NULL
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'trade' IS NULL OR data->>'id'=params->>'trade') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'team' IS NULL OR data->>'proposerTeamId'=params->>'team' OR data->>'recipientTeamId'=params->>'team' OR (data->'teamIds') ? (params->>'team'))
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','completedAt'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','completedAt'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','completedAt'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','completedAt'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'trade-assets' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          i.id,
          'leagueId',
          i.league_id,
          'tradeId',
          i.trade_id,
          'status',
          t.status::text,
          'completedAt',
          t.completed_at,
          'fromTeamId',
          i.from_member_id,
          'toTeamId',
          i.to_member_id,
          'kind',
          CASE WHEN i.player_id IS NOT NULL THEN 'player' WHEN i.pick_id IS NOT NULL THEN 'pick' ELSE 'budget' END,
          'playerId',
          i.player_id,
          'playerName',
          to_jsonb(left((p.display_name)::text,1024)),
          'pickId',
          i.pick_id,
          'pickSeasonYear',
          pick.season_year,
          'pickRound',
          pick.round) AS data
        FROM public.trade_items i JOIN public.trades t ON t.id=i.trade_id AND t.league_id=i.league_id JOIN public.league_seasons s ON s.id=t.league_season_id AND s.league_id=t.league_id LEFT JOIN public.players p ON p.id=i.player_id LEFT JOIN public.draft_picks pick ON pick.id=i.pick_id AND pick.league_id=i.league_id
        WHERE (t.league_id=p_league_id AND t.status='completed' AND t.completed_at IS NOT NULL) AND t.status='completed' AND t.completed_at IS NOT NULL
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'trade' IS NULL OR data->>'tradeId'=params->>'trade') AND (params->>'team' IS NULL OR data->>'fromTeamId'=params->>'team' OR data->>'toTeamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'transactions' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          tx.id,
          'leagueId',
          tx.league_id,
          'teamId',
          tx.member_id,
          'teamName',
          m.team_name,
          'playerId',
          tx.player_id,
          'playerName',
          to_jsonb(left((p.display_name)::text,1024)),
          'type',
          tx.transaction_type,
          'occurredAt',
          tx.occurred_at,
          'tradeId',
          CASE WHEN tx.transaction_type IN ('trade_in','trade_out','trade_completed') THEN tx.related_trade_id END) AS data
        FROM (SELECT tx.id,tx.league_id,tx.league_season_id,tx.member_id,tx.player_id,tx.transaction_type,tx.occurred_at,tx.related_trade_id FROM public.roster_transactions tx WHERE tx.transaction_type IN ('fa_add','fa_drop','waiver_add','waiver_drop','trade_in','trade_out','draft_won','carry_over') AND (tx.transaction_type NOT IN ('trade_in','trade_out') OR EXISTS(SELECT 1 FROM public.trades t WHERE t.id=tx.related_trade_id AND t.league_id=tx.league_id AND t.status='completed' AND t.completed_at IS NOT NULL)) UNION ALL SELECT a.id,a.league_id,a.league_season_id,a.actor_member_id,a.related_player_id,a.event_type,a.created_at,a.related_trade_id FROM public.league_activity a JOIN public.trades t ON t.id=a.related_trade_id AND t.league_id=a.league_id AND t.status='completed' AND t.completed_at IS NOT NULL WHERE a.event_type='trade_completed') tx LEFT JOIN public.players p ON p.id=tx.player_id LEFT JOIN public.league_members m ON m.id=tx.member_id AND m.league_id=tx.league_id
        WHERE (tx.league_id=p_league_id AND tx.league_season_id=selected_season) AND tx.transaction_type IN ('fa_add','fa_drop','waiver_add','waiver_drop','trade_in','trade_out','draft_won','carry_over','trade_completed') AND (tx.transaction_type NOT IN ('trade_in','trade_out','trade_completed') OR EXISTS(SELECT 1 FROM public.trades policy_trade WHERE policy_trade.id=tx.related_trade_id AND policy_trade.league_id=tx.league_id AND policy_trade.status='completed' AND policy_trade.completed_at IS NOT NULL))
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','occurredAt'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','occurredAt'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','occurredAt'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','occurredAt'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'player-games' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          s.id,
          'leagueId',
          p_league_id,
          'playerId',
          s.player_id,
          'playerName',
          to_jsonb(left((coalesce(p.display_name,trim(both ' ' from p.first_name||' '||p.last_name)))::text,1024)),
          'seasonYear',
          s.season_year,
          'weekNumber',
          s.week_number,
          'gameDate',
          coalesce(s.game_date,g.game_date),
          'opponent',
          to_jsonb(left((CASE WHEN s.is_home THEN g.away_team ELSE g.home_team END)::text,64)),
          'isHome',
          s.is_home,
          'homeTeam',
          to_jsonb(left((g.home_team)::text,64)),
          'awayTeam',
          to_jsonb(left((g.away_team)::text,64)),
          'didNotPlay',
          s.did_not_play,
          'minutesPlayed',
          s.minutes_played,
          'points',
          s.points,
          'rebounds',
          s.rebounds,
          'offensiveRebounds',
          s.offensive_rebounds,
          'defensiveRebounds',
          s.defensive_rebounds,
          'assists',
          s.assists,
          'steals',
          s.steals,
          'blocks',
          s.blocks,
          'turnovers',
          s.turnovers,
          'personalFouls',
          s.personal_fouls,
          'fieldGoalsMade',
          s.field_goals_made,
          'fieldGoalsAttempted',
          s.field_goals_attempted,
          'threePointersMade',
          s.three_pointers_made,
          'threePointersAttempted',
          s.three_pointers_attempted,
          'freeThrowsMade',
          s.free_throws_made,
          'freeThrowsAttempted',
          s.free_throws_attempted,
          'plusMinus',
          s.plus_minus,
          'doubleDouble',
          s.double_double,
          'tripleDouble',
          s.triple_double,
          'fantasyPoints',
          fp.fantasy_points,
          'gameStatus',
          to_jsonb(left((g.status)::text,64)),
          'gameStatusText',
          g.game_status_text,
          'gameTime',
          g.game_time) AS data
        FROM public.player_game_stats s JOIN public.nba_games g ON g.id=s.game_id JOIN public.players p ON p.id=s.player_id LEFT JOIN public.v_fantasy_points fp ON fp.stat_id=s.id AND fp.league_id=p_league_id
        WHERE (g.nba_game_id LIKE '002%') AND (params->>'player' IS NULL OR (s.player_id=(params->>'player')::uuid)) AND (params->>'season' IS NULL OR (s.season_year=(params->>'season')::integer)) AND (params->>'week' IS NULL OR (s.week_number=(params->>'week')::integer))
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'playerId'=params->>'player') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'weekNumber')::integer) AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'playerName'))>0)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'nba-games' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          g.id,
          'leagueId',
          p_league_id,
          'nbaGameId',
          g.nba_game_id,
          'seasonYear',
          g.season_year,
          'weekNumber',
          g.week_number,
          'gameDate',
          g.game_date,
          'gameTime',
          g.game_time,
          'startedAt',
          g.started_at,
          'endedAt',
          g.ended_at,
          'status',
          to_jsonb(left((g.status)::text,64)),
          'statusText',
          g.game_status_text,
          'homeTeam',
          to_jsonb(left((g.home_team)::text,64)),
          'awayTeam',
          to_jsonb(left((g.away_team)::text,64)),
          'homeScore',
          g.home_score,
          'awayScore',
          g.away_score) AS data
        FROM public.nba_games g
        WHERE (g.nba_game_id LIKE '002%') AND (params->>'season' IS NULL OR (g.season_year=(params->>'season')::integer)) AND (params->>'week' IS NULL OR (g.week_number=(params->>'week')::integer)) AND (params->>'date' IS NULL OR (g.game_date=(params->>'date')::date))
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'weekNumber')::integer) AND (params->>'date' IS NULL OR data->>'gameDate'=params->>'date') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'homeTeam'))>0 OR position(lower(params->>'query') IN lower(data->>'awayTeam'))>0)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','gameDate'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'player-season-totals' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          t.player_id,
          'leagueId',
          p_league_id,
          'playerId',
          t.player_id,
          'playerName',
          to_jsonb(left((coalesce(p.display_name,trim(both ' ' from p.first_name||' '||p.last_name)))::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,64)),
          'position',
          p.position::text,
          'seasonYear',
          t.season_year,
          'gamesPlayed',
          t.games_played,
          'minutesPlayed',
          t.minutes_played,
          'points',
          t.points,
          'rebounds',
          t.rebounds,
          'offensiveRebounds',
          t.offensive_rebounds,
          'defensiveRebounds',
          t.defensive_rebounds,
          'assists',
          t.assists,
          'steals',
          t.steals,
          'blocks',
          t.blocks,
          'turnovers',
          t.turnovers,
          'personalFouls',
          t.personal_fouls,
          'fieldGoalsMade',
          t.field_goals_made,
          'fieldGoalsAttempted',
          t.field_goals_attempted,
          'threePointersMade',
          t.three_pointers_made,
          'threePointersAttempted',
          t.three_pointers_attempted,
          'freeThrowsMade',
          t.free_throws_made,
          'freeThrowsAttempted',
          t.free_throws_attempted,
          'plusMinus',
          t.plus_minus,
          'doubleDoubles',
          t.double_double,
          'tripleDoubles',
          t.triple_double) AS data
        FROM analytics.player_season_totals t JOIN public.players p ON p.id=t.player_id
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'playerId'=params->>'player') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'playerName'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','playerName'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','playerName'),'null'::jsonb) END DESC NULLS LAST, data->'playerId' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','playerName'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','playerName'),'null'::jsonb) END DESC NULLS LAST, data->'playerId' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'player-windows' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          w.player_id,
          'leagueId',
          p_league_id,
          'playerId',
          w.player_id,
          'playerName',
          to_jsonb(left((coalesce(p.display_name,trim(both ' ' from p.first_name||' '||p.last_name)))::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,64)),
          'position',
          p.position::text,
          'seasonYear',
          w.season_year,
          'days',
          coalesce((params->>'days')::integer,7),
          'startDate',
          sw->>'startDate',
          'endDate',
          sw->>'endDate',
          'avgFantasyPoints',
          w.avg_fantasy_points,
          'avgPoints',
          w.avg_points,
          'avgRebounds',
          w.avg_rebounds,
          'avgAssists',
          w.avg_assists,
          'avgSteals',
          w.avg_steals,
          'avgBlocks',
          w.avg_blocks,
          'avgTurnovers',
          w.avg_turnovers,
          'avgThreePointersMade',
          w.avg_three_pointers_made,
          'avgMinutesPlayed',
          w.avg_minutes_played,
          'gamesPlayed',
          w.games_played) AS data
        FROM public.player_window_averages(p_league_id,coalesce((params->>'days')::integer,7),NULL::uuid[]) w JOIN public.players p ON p.id=w.player_id CROSS JOIN LATERAL public.stats_window(coalesce((params->>'days')::integer,7)) sw
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'playerId'=params->>'player') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'playerName'))>0) AND (params->>'position' IS NULL OR data->>'position'=params->>'position')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','avgFantasyPoints'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','avgFantasyPoints'),'null'::jsonb) END DESC NULLS LAST, data->'playerId' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','avgFantasyPoints'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','avgFantasyPoints'),'null'::jsonb) END DESC NULLS LAST, data->'playerId' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'weekly-standings' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          st.id,
          'leagueId',
          st.league_id,
          'seasonYear',
          s.season_year,
          'weekNumber',
          st.week_number,
          'teamId',
          st.member_id,
          'teamName',
          coalesce(m.team_name,'Team'),
          'wins',
          st.wins,
          'losses',
          st.losses,
          'ties',
          st.ties,
          'pointsFor',
          st.points_for,
          'pointsAgainst',
          st.points_against,
          'maxPossiblePoints',
          st.max_possible_points) AS data
        FROM public.standings st JOIN public.league_seasons s ON s.id=st.league_season_id AND s.league_id=st.league_id JOIN public.league_members m ON m.id=st.member_id AND m.league_id=st.league_id
        WHERE (st.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'weekNumber')::integer) AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'weekNumber' ASC, data->'teamId' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'weekNumber' ASC, data->'teamId' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'weeks' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          w.id,
          'leagueId',
          p_league_id,
          'seasonYear',
          w.season_year,
          'weekNumber',
          w.week_number,
          'weekStart',
          w.week_start,
          'weekEnd',
          w.week_end) AS data
        FROM public.season_weeks w
        WHERE (w.season_year=selected_year)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND (data->>'weekNumber')::integer)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','weekNumber'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'league-history' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          (item->>'id')::uuid,
          'leagueId',
          p_league_id,
          'seasonYear',
          (item->>'year')::integer,
          'championId',
          item->'champion'->>'memberId',
          'championName',
          item->'champion'->>'teamName',
          'runnerUpId',
          item->'runnerUp'->>'memberId',
          'runnerUpName',
          item->'runnerUp'->>'teamName',
          'teamCount',
          (item->'stats'->>'teams')::integer,
          'gameCount',
          (item->'stats'->>'games')::integer,
          'pointsFor',
          (item->'stats'->>'pointsFor')::numeric,
          'standings',
          (SELECT coalesce(jsonb_agg((SELECT jsonb_build_object('memberId',bounded.value->'memberId','teamName',bounded.value->'teamName','finalRank',bounded.value->'finalRank','regularSeasonRank',bounded.value->'regularSeasonRank','wins',bounded.value->'wins','losses',bounded.value->'losses','ties',bounded.value->'ties','pointsFor',bounded.value->'pointsFor','pointsAgainst',bounded.value->'pointsAgainst','playoffResult',bounded.value->'playoffResult') FROM (SELECT element.value AS value OFFSET 0) bounded) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(item->'standings')) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=50)) AS data
        FROM (SELECT history.item FROM jsonb_array_elements((
  WITH completed AS (
    SELECT season.*, final.winner_member_id AS champion_id,
      CASE WHEN final.winner_member_id = final.home_member_id THEN final.away_member_id ELSE final.home_member_id END AS runner_up_id
    FROM public.league_seasons season
    CROSS JOIN LATERAL (
      SELECT matchup.* FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type = 'playoff_final'
        AND matchup.is_finalized AND NOT matchup.is_voided AND matchup.winner_member_id IS NOT NULL
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) final
    WHERE season.league_id = p_league_id
  ), records AS (
    SELECT season.id AS season_id, participant.member_id, COALESCE(member.team_name, 'Team') AS team_name,
      COALESCE(saved.wins, 0) AS wins, COALESCE(saved.losses, 0) AS losses, COALESCE(saved.ties, 0) AS ties,
      COALESCE(saved.points_for, 0) AS points_for, COALESCE(saved.points_against, 0) AS points_against,
      COALESCE(saved.max_possible_points, 0) AS max_points,
      array_position(COALESCE(season.playoff_bracket_seed_ids, season.playoff_seed_member_ids), participant.member_id) AS seed,
      season.champion_id, season.runner_up_id, cardinality(season.playoff_round_weeks) AS round_count,
      playoff.matchup_type AS playoff_type, playoff.playoff_round
    FROM completed season
    CROSS JOIN LATERAL (
      SELECT standing.member_id FROM public.standings standing WHERE standing.league_season_id = season.id
      UNION SELECT matchup.home_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
      UNION SELECT matchup.away_member_id FROM public.matchups matchup WHERE matchup.league_season_id = season.id AND NOT matchup.is_voided
    ) participant
    JOIN public.league_members member ON member.id = participant.member_id AND member.league_id = p_league_id
    LEFT JOIN LATERAL (
      SELECT standing.* FROM public.standings standing
      WHERE standing.league_season_id = season.id AND standing.member_id = participant.member_id
      ORDER BY standing.week_number DESC LIMIT 1
    ) saved ON true
    LEFT JOIN LATERAL (
      SELECT matchup.matchup_type, COALESCE(matchup.playoff_round,
        CASE matchup.matchup_type WHEN 'playoff_final' THEN 3 WHEN 'playoff_semifinal' THEN 2 ELSE 1 END) AS playoff_round
      FROM public.matchups matchup
      WHERE matchup.league_season_id = season.id AND matchup.matchup_type <> 'regular_season'
        AND matchup.is_finalized AND NOT matchup.is_voided AND participant.member_id IN (matchup.home_member_id, matchup.away_member_id)
      ORDER BY matchup.week_number DESC, matchup.id LIMIT 1
    ) playoff ON true
  ), regular_ranked AS (
    SELECT records.*, row_number() OVER (PARTITION BY season_id ORDER BY
      (wins + 0.5 * ties) / GREATEST(wins + losses + ties, 1) DESC,
      points_for / GREATEST(wins + losses + ties, 1) DESC, max_points DESC, points_against,
      seed NULLS LAST, team_name COLLATE "en-US-x-icu", member_id) AS regular_rank
    FROM records
  ), ranked AS (
    SELECT regular_ranked.*, row_number() OVER (PARTITION BY season_id ORDER BY
      CASE member_id WHEN champion_id THEN 0 WHEN runner_up_id THEN 1 ELSE 2 END,
      playoff_round DESC NULLS LAST, regular_rank) AS final_rank
    FROM regular_ranked
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', season.id, 'year', season.season_year,
    'champion', jsonb_build_object('memberId', season.champion_id, 'teamName', COALESCE(champion.team_name, 'Team')),
    'runnerUp', jsonb_build_object('memberId', season.runner_up_id, 'teamName', COALESCE(runner.team_name, 'Team')),
    'standings', (SELECT jsonb_agg(jsonb_build_object(
      'memberId', team.member_id, 'teamName', team.team_name, 'finalRank', team.final_rank,
      'regularSeasonRank', team.regular_rank, 'wins', team.wins, 'losses', team.losses, 'ties', team.ties,
      'pointsFor', team.points_for, 'pointsAgainst', team.points_against,
      'playoffResult', CASE team.member_id WHEN season.champion_id THEN 'Champion' WHEN season.runner_up_id THEN 'Runner-up'
        ELSE CASE team.playoff_type WHEN 'playoff_semifinal' THEN 'Semifinal' WHEN 'playoff_quarterfinal' THEN
          CASE WHEN team.round_count IS NULL OR team.playoff_round = team.round_count - 2 THEN 'Quarterfinal' ELSE 'Round ' || team.playoff_round END
          ELSE CASE WHEN team.playoff_round IS NULL THEN 'Did not qualify' ELSE 'Round ' || team.playoff_round END END END
    ) ORDER BY team.final_rank) FROM ranked team WHERE team.season_id = season.id),
    'stats', jsonb_build_object('teams', (SELECT count(*) FROM ranked team WHERE team.season_id = season.id),
      'games', (SELECT count(*) FROM public.matchups matchup WHERE matchup.league_season_id = season.id
        AND matchup.matchup_type = 'regular_season' AND matchup.is_finalized AND NOT matchup.is_voided),
      'pointsFor', (SELECT COALESCE(sum(team.points_for), 0) FROM ranked team WHERE team.season_id = season.id))
  ) ORDER BY season.season_year DESC, season.id), '[]'::jsonb)
  FROM completed season
  LEFT JOIN public.league_members champion ON champion.id = season.champion_id
  LEFT JOIN public.league_members runner ON runner.id = season.runner_up_id
)) history(item))
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','desc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','desc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'playoff-bracket' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          m.id,
          'leagueId',
          m.league_id,
          'seasonYear',
          s.season_year,
          'weekNumber',
          m.week_number,
          'endWeekNumber',
          m.end_week_number,
          'matchupType',
          m.matchup_type::text,
          'playoffRound',
          m.playoff_round,
          'playoffPosition',
          m.playoff_position,
          'homeTeamId',
          m.home_member_id,
          'homeTeamName',
          coalesce(h.team_name,'Team'),
          'homeSeed',
          array_position(coalesce(s.playoff_bracket_seed_ids,s.playoff_seed_member_ids),m.home_member_id),
          'awayTeamId',
          m.away_member_id,
          'awayTeamName',
          coalesce(a.team_name,'Team'),
          'awaySeed',
          array_position(coalesce(s.playoff_bracket_seed_ids,s.playoff_seed_member_ids),m.away_member_id),
          'homePoints',
          m.home_points,
          'awayPoints',
          m.away_points,
          'finalized',
          m.is_finalized,
          'winnerTeamId',
          m.winner_member_id) AS data
        FROM public.matchups m JOIN public.league_members h ON h.id=m.home_member_id AND h.league_id=m.league_id JOIN public.league_members a ON a.id=m.away_member_id AND a.league_id=m.league_id JOIN public.league_seasons s ON s.id=m.league_season_id AND s.league_id=m.league_id
        WHERE (m.league_id=p_league_id AND m.league_season_id=selected_season AND m.matchup_type<>'regular_season' AND NOT m.is_voided)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'homeTeamId'=params->>'team' OR data->>'awayTeamId'=params->>'team') AND (params->>'week' IS NULL OR (params->>'week')::integer BETWEEN (data->>'weekNumber')::integer AND coalesce((data->>'endWeekNumber')::integer,(data->>'weekNumber')::integer))
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','playoffRound'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','playoffRound'),'null'::jsonb) END DESC NULLS LAST, data->'playoffPosition' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','playoffRound'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','playoffRound'),'null'::jsonb) END DESC NULLS LAST, data->'playoffPosition' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'playoff-seeds' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          s.id::text||'-'||seed.seed_number::text,
          'leagueId',
          s.league_id,
          'seasonYear',
          s.season_year,
          'seed',
          seed.seed_number,
          'teamId',
          seed.member_id,
          'teamName',
          coalesce(m.team_name,'Team')) AS data
        FROM public.league_seasons s CROSS JOIN LATERAL unnest(coalesce(s.playoff_bracket_seed_ids,s.playoff_seed_member_ids)) WITH ORDINALITY seed(member_id,seed_number) JOIN public.league_members m ON m.id=seed.member_id AND m.league_id=s.league_id
        WHERE (s.league_id=p_league_id AND s.id=selected_season)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seed'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seed'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seed'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seed'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'season-settings' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          s.id,
          'leagueId',
          s.league_id,
          'seasonYear',
          s.season_year,
          'isCurrent',
          s.is_current,
          'playoffStartWeek',
          s.playoff_start_week,
          'playoffEntrants',
          coalesce(cardinality(s.playoff_bracket_seed_ids),cardinality(s.playoff_seed_member_ids)),
          'playoffRoundWeeks',
          (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb((SELECT coalesce(jsonb_agg(value ORDER BY ordinality),'[]'::jsonb) FROM unnest(coalesce(s.playoff_round_weeks,'{}'::integer[])) WITH ORDINALITY t(value,ordinality) WHERE value IS NOT NULL))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=8),
          'skippedWeeks',
          (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb((SELECT coalesce(jsonb_agg(value ORDER BY ordinality),'[]'::jsonb) FROM unnest(s.skipped_weeks) WITH ORDINALITY t(value,ordinality) WHERE value IS NOT NULL))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=60),
          'tradeDeadline',
          s.nba_trade_deadline,
          'regularSeasonStart',
          s.regular_season_start,
          'regularSeasonEnd',
          s.regular_season_end) AS data
        FROM public.league_seasons s
        WHERE (s.league_id=p_league_id AND s.id=selected_season)
      ), filtered AS (
        SELECT data FROM visible WHERE true
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'dynasty-rankings' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          d.id,
          'leagueId',
          p_league_id,
          'playerId',
          d.player_id,
          'playerName',
          to_jsonb(left((coalesce(p.display_name,d.source_player_name))::text,1024)),
          'nbaTeam',
          to_jsonb(left((coalesce(p.nba_team,d.source_team))::text,64)),
          'positions',
          (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),16)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(coalesce(p.eligible_positions,d.source_positions))) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=5),
          'source',
          to_jsonb(left((d.source)::text,128)),
          'scoringFormat',
          to_jsonb(left((d.scoring_format)::text,64)),
          'sourceRank',
          d.source_rank,
          'dynastyRank',
          p.dynasty_rank,
          'rankChange',
          d.rank_change,
          'tradeValue',
          d.trade_value,
          'age',
          d.age,
          'fetchedAt',
          d.fetched_at) AS data
        FROM public.dynasty_rankings d LEFT JOIN public.players p ON p.id=d.player_id
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'playerId'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'playerName'))>0) AND (params->>'position' IS NULL OR (data->'positions') ? (params->>'position')) AND (params->>'source' IS NULL OR data->>'source'=params->>'source')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','sourceRank'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','sourceRank'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','sourceRank'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','sourceRank'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'dynasty-pick-values' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          v.draft_year::text||'-'||v.round::text||'-'||v.tier||'-'||v.source,
          'leagueId',
          p_league_id,
          'draftYear',
          v.draft_year,
          'round',
          v.round,
          'tier',
          to_jsonb(left((v.tier)::text,64)),
          'tradeValue',
          v.trade_value,
          'source',
          to_jsonb(left((v.source)::text,128)),
          'derived',
          v.derived,
          'fetchedAt',
          v.fetched_at) AS data
        FROM public.dynasty_pick_values v
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'season' IS NULL OR data->>'draftYear'=params->>'season') AND (params->>'tier' IS NULL OR data->>'tier'=params->>'tier') AND (params->>'source' IS NULL OR data->>'source'=params->>'source')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'tier' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'tier' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'pick-values' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          pk.id,
          'leagueId',
          pk.league_id,
          'seasonYear',
          pk.season_year,
          'round',
          pk.round,
          'teamId',
          pk.current_owner_id,
          'teamName',
          coalesce(owner.team_name,'Team'),
          'originalTeamId',
          pk.original_owner_id,
          'originalTeamName',
          coalesce(original.team_name,'Team'),
          'isUsed',
          pk.is_used,
          'usedAt',
          pk.used_at,
          'predictedTradeValue',
          pk.predicted_trade_value,
          'predictedValueBands',
          (SELECT jsonb_build_object('early',bounded.value->'early','mid',bounded.value->'mid','late',bounded.value->'late') FROM (SELECT to_jsonb(coalesce(pk.predicted_value_bands,'{}'::jsonb)) AS value OFFSET 0) bounded),
          'predictedTierOdds',
          (SELECT jsonb_build_object('early',bounded.value->'early','mid',bounded.value->'mid','late',bounded.value->'late') FROM (SELECT to_jsonb(coalesce(pk.predicted_tier_odds,'{}'::jsonb)) AS value OFFSET 0) bounded),
          'predictedAt',
          pk.predicted_at,
          'predictionVersion',
          pk.prediction_version,
          'projectedSlot',
          pk.projected_slot,
          'projectedSlotOdds',
          CASE WHEN to_jsonb(pk.projected_slot_odds) IS NULL OR to_jsonb(pk.projected_slot_odds)='null'::jsonb THEN NULL ELSE (SELECT coalesce(jsonb_agg(element.value ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(pk.projected_slot_odds)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=64) END,
          'slotProjectionVersion',
          pk.slot_projection_version,
          'slotProjectedAt',
          pk.slot_projected_at) AS data
        FROM public.draft_picks pk JOIN public.league_members owner ON owner.id=pk.current_owner_id AND owner.league_id=pk.league_id JOIN public.league_members original ON original.id=pk.original_owner_id AND original.league_id=pk.league_id
        WHERE (pk.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'teamId'=params->>'team' OR data->>'originalTeamId'=params->>'team') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'teamName'))>0 OR position(lower(params->>'query') IN lower(data->>'originalTeamName'))>0)
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'draft-order' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          o.id,
          'leagueId',
          d.league_id,
          'seasonYear',
          selected_year,
          'draftId',
          o.draft_id,
          'draftType',
          d.draft_type::text,
          'position',
          o.position,
          'teamId',
          o.member_id,
          'teamName',
          coalesce(m.team_name,'Team')) AS data
        FROM public.draft_orders o JOIN public.drafts d ON d.id=o.draft_id JOIN public.league_members m ON m.id=o.member_id AND m.league_id=d.league_id
        WHERE (d.league_id=p_league_id AND d.league_season_id=selected_season AND NOT d.is_mock)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'draft' IS NULL OR data->>'draftId'=params->>'draft') AND (params->>'team' IS NULL OR data->>'teamId'=params->>'team')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END DESC NULLS LAST, data->'position' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftId'),'null'::jsonb) END DESC NULLS LAST, data->'position' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'draft-swaps' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          sw.id,
          'leagueId',
          sw.league_id,
          'seasonYear',
          sw.season_year,
          'round',
          sw.round,
          'status',
          to_jsonb(left((sw.status)::text,64)),
          'holderTeamId',
          sw.holder_member_id,
          'holderTeamName',
          coalesce(holder.team_name,'Team'),
          'counterpartyTeamId',
          sw.counterparty_member_id,
          'counterpartyTeamName',
          coalesce(counterparty.team_name,'Team'),
          'holderOverallPick',
          sw.holder_overall_pick,
          'counterpartyOverallPick',
          sw.counterparty_overall_pick,
          'draftId',
          sw.draft_id,
          'resolvedAt',
          sw.resolved_at,
          'createdAt',
          sw.created_at) AS data
        FROM public.draft_pick_swaps sw JOIN public.league_members holder ON holder.id=sw.holder_member_id AND holder.league_id=sw.league_id JOIN public.league_members counterparty ON counterparty.id=sw.counterparty_member_id AND counterparty.league_id=sw.league_id
        WHERE (sw.league_id=p_league_id)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'team' IS NULL OR data->>'holderTeamId'=params->>'team' OR data->>'counterpartyTeamId'=params->>'team') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','seasonYear'),'null'::jsonb) END DESC NULLS LAST, data->'round' ASC, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'trade-terms' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          i.id,
          'leagueId',
          i.league_id,
          'tradeId',
          i.trade_id,
          'seasonYear',
          s.season_year,
          'completedAt',
          t.completed_at,
          'fromTeamId',
          i.from_member_id,
          'fromTeamName',
          coalesce(from_member.team_name,'Team'),
          'toTeamId',
          i.to_member_id,
          'toTeamName',
          coalesce(to_member.team_name,'Team'),
          'side',
          to_jsonb(left((i.side::text)::text,64)),
          'kind',
          CASE WHEN i.player_id IS NOT NULL THEN 'player' WHEN i.pick_id IS NOT NULL THEN 'pick' ELSE 'budget' END,
          'playerId',
          i.player_id,
          'playerName',
          to_jsonb(left((CASE WHEN i.player_id IS NULL THEN NULL ELSE coalesce(p.display_name,'Player') END)::text,1024)),
          'pickId',
          i.pick_id,
          'pickSeasonYear',
          pk.season_year,
          'pickRound',
          pk.round,
          'toIR',
          i.to_ir,
          'toTaxi',
          i.to_taxi) AS data
        FROM public.trade_items i JOIN public.trades t ON t.id=i.trade_id AND t.league_id=i.league_id JOIN public.league_seasons s ON s.id=t.league_season_id AND s.league_id=t.league_id JOIN public.league_members from_member ON from_member.id=i.from_member_id AND from_member.league_id=i.league_id JOIN public.league_members to_member ON to_member.id=i.to_member_id AND to_member.league_id=i.league_id LEFT JOIN public.players p ON p.id=i.player_id LEFT JOIN public.draft_picks pk ON pk.id=i.pick_id AND pk.league_id=i.league_id
        WHERE (i.league_id=p_league_id AND t.status='completed' AND t.completed_at IS NOT NULL) AND t.status='completed' AND t.completed_at IS NOT NULL
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'trade' IS NULL OR data->>'tradeId'=params->>'trade') AND (params->>'team' IS NULL OR data->>'fromTeamId'=params->>'team' OR data->>'toTeamId'=params->>'team') AND (params->>'season' IS NULL OR data->>'seasonYear'=params->>'season')
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','tradeId'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
    WHEN 'rookie-prospects' THEN
      WITH visible AS MATERIALIZED (
        SELECT jsonb_build_object('id',
          p.id,
          'leagueId',
          p_league_id,
          'draftId',
          draft.id,
          'playerName',
          to_jsonb(left((coalesce(p.display_name,trim(both ' ' from p.first_name||' '||p.last_name)))::text,1024)),
          'nbaTeam',
          to_jsonb(left((p.nba_team)::text,64)),
          'position',
          p.position::text,
          'eligiblePositions',
          (SELECT coalesce(jsonb_agg(to_jsonb(left((element.value #>> '{}'),16)) ORDER BY element.ordinality),'[]'::jsonb) FROM jsonb_array_elements(to_jsonb(p.eligible_positions)) WITH ORDINALITY element(value,ordinality) WHERE element.ordinality<=5),
          'nbaId',
          p.nba_id,
          'draftYear',
          p.draft_year,
          'draftRound',
          pool.draft_round,
          'draftOverallPick',
          pool.draft_overall_pick,
          'injuryStatus',
          to_jsonb(left((p.injury_status)::text,64)),
          'headshotUrl',
          to_jsonb(left((p.headshot_url)::text,1024))) AS data
        FROM (SELECT d.id FROM public.drafts d WHERE d.league_id=p_league_id AND d.league_season_id=selected_season AND d.draft_type='snake' AND NOT d.is_mock ORDER BY d.created_at DESC,d.id LIMIT 1) draft CROSS JOIN LATERAL private.rookie_draft_pool(draft.id) pool JOIN public.players p ON p.id=pool.player_id
        WHERE (true)
      ), filtered AS (
        SELECT data FROM visible WHERE (params->>'player' IS NULL OR data->>'id'=params->>'player') AND (params->>'query' IS NULL OR position(lower(params->>'query') IN lower(data->>'playerName'))>0) AND (params->>'position' IS NULL OR (data->'eligiblePositions') ? (params->>'position'))
      ), page AS (
        SELECT data, row_number() OVER (ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftOverallPick'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftOverallPick'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC) AS ordinal
        FROM filtered ORDER BY CASE WHEN COALESCE(params->>'direction','asc')='asc' THEN nullif(data->COALESCE(params->>'sort','draftOverallPick'),'null'::jsonb) END ASC NULLS LAST,
        CASE WHEN COALESCE(params->>'direction','asc')='desc' THEN nullif(data->COALESCE(params->>'sort','draftOverallPick'),'null'::jsonb) END DESC NULLS LAST, data->'id' ASC LIMIT page_limit+1 OFFSET page_offset
      )
      SELECT coalesce(jsonb_agg(data ORDER BY ordinal) FILTER (WHERE ordinal<=page_offset+page_limit),'[]'::jsonb),
        count(*)>page_limit INTO result_rows, more FROM page;
  END CASE;
  RETURN jsonb_build_object('status',200,'items',result_rows,'hasMore',more);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN RETURN jsonb_build_object('status',400);
END;
$$;

COMMIT;
