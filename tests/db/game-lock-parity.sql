BEGIN;
CREATE TEMP TABLE parity_case(label text, player_id uuid, expected boolean) ON COMMIT DROP;

INSERT INTO players(id,first_name,last_name,nba_team,position,eligible_positions,years_exp) VALUES
('00000000-0000-0000-0000-00005a090101','Stats','Mover','QOL','PG',ARRAY['PG'],3),
('00000000-0000-0000-0000-00005a090102','Member','Mover','QOM','SG',ARRAY['SG'],3),
('00000000-0000-0000-0000-00005a090103','Final','Today','QFT','SF',ARRAY['SF'],3),
('00000000-0000-0000-0000-00005a090104','Later','Today','QLT','PF',ARRAY['PF'],3),
('00000000-0000-0000-0000-00005a090105','Postponed','Today','QPP','C',ARRAY['C'],3),
('00000000-0000-0000-0000-00005a090106','No','Team',NULL,'PG',ARRAY['PG'],3),
('00000000-0000-0000-0000-00005a090107','Stats','Sitter','QSO','SG',ARRAY['SG'],3),
('00000000-0000-0000-0000-00005a090108','Postponed','Past','QPD','PG',ARRAY['PG'],3),
('00000000-0000-0000-0000-00005a090109','Cancelled','Past','QCN','SG',ARRAY['SG'],3),
('00000000-0000-0000-0000-00005a090110','Suspended','Past','QSP','SF',ARRAY['SF'],3),
('00000000-0000-0000-0000-00005a090111','Legacy','Postponed','QLP','PF',ARRAY['PF'],3),
('00000000-0000-0000-0000-00005a090112','Playable','Past','QPT','C',ARRAY['C'],3),
('00000000-0000-0000-0000-00005a090113','Suspended','Score','QSS','PG',ARRAY['PG'],3),
('00000000-0000-0000-0000-00005a090114','Suspended','Scoreboard','QSE','SG',ARRAY['SG'],3),
('00000000-0000-0000-0000-00005a090115','Suspended','LiveStats','QSL','SF',ARRAY['SF'],3),
('00000000-0000-0000-0000-00005a090116','Suspended','BoxStat','QST','PF',ARRAY['PF'],3),
('00000000-0000-0000-0000-00005a090117','Suspended','DnpOnly','QSD','C',ARRAY['C'],3),
('00000000-0000-0000-0000-00005a090118','Suspended','Final','QSF','PG',ARRAY['PG'],3);

INSERT INTO nba_games(id,week_number,season_year,game_date,home_team,away_team,status,game_status_text,game_time,started_at,home_score,away_score,live_scoreboard_elapsed_seconds,live_stats_elapsed_seconds)
SELECT id::uuid,1,2105,(now() AT TIME ZONE 'America/New_York')::date,home,away,status,status_text,now()+tip,
  CASE WHEN started IS NOT NULL THEN now()+started END,
  home_score,away_score,scoreboard_elapsed,stats_elapsed
FROM (VALUES
  ('00000000-0000-0000-0000-00005a090201','QNW','QX1','InProgress',NULL,interval '-1 hour',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090202','QOL','QX2','Scheduled',NULL,interval '3 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090203','QOM','QX3','InProgress',NULL,interval '-1 hour',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090204','QNM','QX4','Scheduled',NULL,interval '3 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090205','QFT','QX5','Final',NULL,interval '-4 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090206','QLT','QX6','Scheduled',NULL,interval '5 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090207','QPP','QX7','Postponed',NULL,interval '2 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090208','QSO','QX8','InProgress',NULL,interval '-1 hour',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090209','QSN','QX9','Scheduled',NULL,interval '3 hours',NULL::interval,0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090210','QPD','QXA','Scheduled','PPD - postponed',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090211','QCN','QXB','Scheduled','Cancelled: absent from complete schedule',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090212','QSP','QXC','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090213','QLP','QXD','Postponed','PPD - postponed',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090214','QPT','QXE','Scheduled',NULL,interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090215','QSS','QXF','InProgress','Suspended',interval '-1 hour',interval '-1 hour',24,21,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090216','QSE','QXG','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,720::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090217','QSL','QXH','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,480::numeric),
  ('00000000-0000-0000-0000-00005a090218','QST','QXI','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090219','QSD','QXJ','InProgress','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric),
  ('00000000-0000-0000-0000-00005a090220','QSF','QXK','Final','Suspended',interval '-1 hour',interval '-1 hour',0,0,NULL::numeric,NULL::numeric)
) AS fixture(id,home,away,status,status_text,tip,started,home_score,away_score,scoreboard_elapsed,stats_elapsed);

INSERT INTO player_game_stats(player_id,game_id,season_year,week_number,points,did_not_play) VALUES
('00000000-0000-0000-0000-00005a090101','00000000-0000-0000-0000-00005a090201',2105,1,12,false),
('00000000-0000-0000-0000-00005a090107','00000000-0000-0000-0000-00005a090209',2105,1,0,false),
('00000000-0000-0000-0000-00005a090116','00000000-0000-0000-0000-00005a090218',2105,1,8,false),
('00000000-0000-0000-0000-00005a090117','00000000-0000-0000-0000-00005a090219',2105,1,0,true);

INSERT INTO parity_case VALUES
('traded player whose stats row is on his new team''s started game','00000000-0000-0000-0000-00005a090101',true),
('player whose stats row is on a later game while his listed team tipped off','00000000-0000-0000-0000-00005a090107',false),
('player whose team''s game is final today','00000000-0000-0000-0000-00005a090103',true),
('player whose team tips off later today','00000000-0000-0000-0000-00005a090104',false),
('player whose team''s game is postponed','00000000-0000-0000-0000-00005a090105',false),
('player with no NBA team','00000000-0000-0000-0000-00005a090106',false),
('player whose Scheduled+PPD game is past original tipoff','00000000-0000-0000-0000-00005a090108',false),
('player whose Scheduled+Cancelled game is past original tipoff','00000000-0000-0000-0000-00005a090109',false),
('player whose unplayed InProgress+Suspended game is past original tipoff','00000000-0000-0000-0000-00005a090110',false),
('player whose legacy Postponed game is past original tipoff','00000000-0000-0000-0000-00005a090111',false),
('player whose playable Scheduled game is past tipoff','00000000-0000-0000-0000-00005a090112',true),
('player whose Suspended game already has recorded score','00000000-0000-0000-0000-00005a090113',true),
('player whose Suspended game already has scoreboard elapsed seconds','00000000-0000-0000-0000-00005a090114',true),
('player whose Suspended game already has live stats elapsed seconds','00000000-0000-0000-0000-00005a090115',true),
('player whose Suspended game already has played non-DNP player stats','00000000-0000-0000-0000-00005a090116',true),
('player whose unplayed Suspended game has only a DNP stat row','00000000-0000-0000-0000-00005a090117',false),
('player whose Suspended game is marked Final','00000000-0000-0000-0000-00005a090118',true);

DO $$
BEGIN
  IF to_regclass('private.player_game_memberships') IS NOT NULL THEN
    EXECUTE $sql$INSERT INTO private.player_game_memberships(player_id,game_id,nba_team)
      VALUES ('00000000-0000-0000-0000-00005a090102','00000000-0000-0000-0000-00005a090204','QNM')$sql$;
    INSERT INTO parity_case VALUES
      ('traded player whose membership is on his new team''s later game while his old team tipped off','00000000-0000-0000-0000-00005a090102',false);
  END IF;
END;
$$;

DO $$
DECLARE c record; lineup boolean; roster boolean; failures text[] := '{}';
BEGIN
  FOR c IN SELECT * FROM parity_case ORDER BY label LOOP
    lineup := private.lineup_game_started(c.player_id, (now() AT TIME ZONE 'America/New_York')::date);
    roster := private.roster_status_game_started(c.player_id);
    IF lineup IS DISTINCT FROM roster THEN
      failures := failures || format('%s: lineup lock %s, roster lock %s', c.label, lineup, roster);
    END IF;
    IF lineup IS DISTINCT FROM c.expected OR roster IS DISTINCT FROM c.expected THEN
      failures := failures || format('%s: expected %s, got lineup=%s roster=%s', c.label, c.expected, lineup, roster);
    END IF;
  END LOOP;
  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Game-started predicates disagree or missed expected lock state. Decide game locks only in private.player_game_started: %', array_to_string(failures, '; ');
  END IF;
  RAISE NOTICE 'game lock parity holds for % fixtures', (SELECT count(*) FROM parity_case);
END;
$$;

ROLLBACK;
