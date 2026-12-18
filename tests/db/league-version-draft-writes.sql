ALTER TABLE version_fixture ADD COLUMN nomination_id uuid, ADD COLUMN rookie_draft_id uuid;
CALL pg_temp.version_write('create snake room',$cmd$UPDATE version_fixture SET draft_id=(public.create_mock_draft_room_atomic(league_id,member_ids[1],user_ids[1],'Version snake','snake',NULL,'user_nominated',3,60,NULL,'auto_pick')).id$cmd$);
CALL pg_temp.version_write('join snake room',$cmd$SELECT public.join_mock_draft_room_atomic(draft_id,member_ids[2],user_ids[2]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('leave snake room',$cmd$SELECT public.leave_mock_draft_room_atomic(draft_id,member_ids[2],user_ids[2]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('rejoin snake room',$cmd$SELECT public.join_mock_draft_room_atomic(draft_id,member_ids[2],user_ids[2]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('start snake room',$cmd$SELECT public.start_mock_draft_room_atomic(draft_id,member_ids[1],user_ids[1]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('make snake pick',$cmd$SELECT public.make_snake_pick_atomic(f.draft_id,(SELECT member_id FROM public.snake_draft_picks WHERE draft_id=f.draft_id AND player_id IS NULL ORDER BY overall_pick LIMIT 1),f.players[3]) FROM version_fixture f$cmd$);
CALL pg_temp.version_write('wait commissioner pick',$cmd$UPDATE public.drafts SET status='paused',pause_reason='timer_expired_commissioner_pick',timer_expiry_behavior='commissioner_pick' WHERE id=(SELECT draft_id FROM version_fixture)$cmd$);
CALL pg_temp.version_write('commissioner snake pick',$cmd$SELECT public.commissioner_snake_pick_atomic(f.draft_id,(SELECT member_id FROM public.snake_draft_picks WHERE draft_id=f.draft_id AND player_id IS NULL ORDER BY overall_pick LIMIT 1),f.players[4],f.user_ids[1]) FROM version_fixture f$cmd$);
CALL pg_temp.version_write('restore auto timeout',$cmd$UPDATE public.drafts SET timer_expiry_behavior='auto_pick' WHERE id=(SELECT draft_id FROM version_fixture)$cmd$);
CALL pg_temp.version_write('automatic snake pick',$cmd$SELECT public.auto_pick_snake_pick_atomic(f.draft_id,(SELECT member_id FROM public.snake_draft_picks WHERE draft_id=f.draft_id AND player_id IS NULL ORDER BY overall_pick LIMIT 1)) FROM version_fixture f$cmd$);
CALL pg_temp.version_write('expire snake timer',$cmd$UPDATE public.snake_draft_picks SET timer_expires_at=now()-interval '1 minute' WHERE id=(SELECT pick.id FROM public.snake_draft_picks pick JOIN version_fixture f ON f.draft_id=pick.draft_id WHERE pick.player_id IS NULL AND pick.skipped_at IS NULL ORDER BY pick.overall_pick LIMIT 1)$cmd$);
CALL pg_temp.version_write('expired snake worker',$cmd$SELECT public.process_expired_snake_pick_atomic(draft_id) FROM version_fixture$cmd$);
CALL pg_temp.version_write('expire batch timer',$cmd$UPDATE public.snake_draft_picks SET timer_expires_at=now()-interval '1 minute' WHERE id=(SELECT pick.id FROM public.snake_draft_picks pick JOIN version_fixture f ON f.draft_id=pick.draft_id WHERE pick.player_id IS NULL AND pick.skipped_at IS NULL ORDER BY pick.overall_pick LIMIT 1)$cmd$);
CALL pg_temp.version_write('expired snake batch worker',$cmd$SELECT public.process_expired_snake_picks_atomic(1)$cmd$);
CALL pg_temp.version_write('reset snake draft',$cmd$SELECT public.reset_draft_atomic(draft_id) FROM version_fixture$cmd$);
CALL pg_temp.version_write('rookie pick inventory',$cmd$
  INSERT INTO public.draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
  SELECT f.league_id,2043,r,m.id,m.id FROM version_fixture f
    JOIN public.league_members m ON m.league_id=f.league_id CROSS JOIN generate_series(1,3) r
$cmd$);
CALL pg_temp.version_write('create pick swap',$cmd$INSERT INTO public.draft_pick_swaps(league_id,season_year,round,holder_member_id,counterparty_member_id) SELECT league_id,2043,1,member_ids[1],member_ids[2] FROM version_fixture$cmd$);
CALL pg_temp.version_write('edit pick swap',$cmd$UPDATE public.draft_pick_swaps SET round=2 WHERE league_id=(SELECT league_id FROM version_fixture)$cmd$);
CALL pg_temp.version_write('delete pick swap',$cmd$DELETE FROM public.draft_pick_swaps WHERE league_id=(SELECT league_id FROM version_fixture)$cmd$);
-- A mock reseed used to take the unique pick links needed to start the real draft.
-- Keep the room open through the real start: deleting it first would release the links.
CALL pg_temp.version_write('rookie offseason',$cmd$UPDATE public.leagues SET status='offseason' WHERE id=(SELECT league_id FROM version_fixture)$cmd$);
CALL pg_temp.version_write('reject mock reseed',$cmd$SELECT public.reseed_rookie_draft_picks_atomic(draft_id,3) FROM version_fixture$cmd$,0,'Only real rookie drafts can sync traded picks.');
SELECT pg_temp.check_rules(count(*)=6 AND count(s.draft_pick_id)=0,'All six practice slots stay unlinked')
  FROM public.snake_draft_picks s JOIN version_fixture f ON s.draft_id=f.draft_id;
CALL pg_temp.version_write('start real rookie draft',$cmd$UPDATE version_fixture SET rookie_draft_id=(public.start_rookie_draft_atomic(league_id,3,false)->>'id')::uuid$cmd$);
SELECT pg_temp.check_rules(count(s.id)=count(*) AND count(*)>0,'The real draft gets every pick in this class')
  FROM version_fixture f JOIN public.draft_picks p ON p.league_id=f.league_id AND p.season_year=2043
  LEFT JOIN public.snake_draft_picks s ON s.draft_id=f.rookie_draft_id AND s.draft_pick_id=p.id;
CALL pg_temp.version_write('reseed rookie picks',$cmd$SELECT public.reseed_rookie_draft_picks_atomic(rookie_draft_id,3) FROM version_fixture$cmd$);
CALL pg_temp.version_write('stop snake room',$cmd$SELECT public.stop_draft_atomic(draft_id) FROM version_fixture$cmd$);
CALL pg_temp.version_write('delete snake room',$cmd$SELECT public.delete_mock_draft_room_atomic(draft_id,member_ids[1],user_ids[1]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('create auction room',$cmd$UPDATE version_fixture SET draft_id=(public.create_mock_draft_room_atomic(league_id,member_ids[1],user_ids[1],'Version auction','auction',NULL,'user_nominated',3,30,200,'auto_pick')).id$cmd$);
CALL pg_temp.version_write('join auction room',$cmd$SELECT public.join_mock_draft_room_atomic(draft_id,member_ids[2],user_ids[2]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('start auction room',$cmd$SELECT public.start_mock_draft_room_atomic(draft_id,member_ids[1],user_ids[1]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('pause absent auction',$cmd$SELECT public.pause_draft_for_absence_atomic(draft_id,user_ids[1]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('resume absent auction',$cmd$SELECT public.resume_draft_if_absent_atomic(draft_id,user_ids[1]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('create nomination',$cmd$UPDATE version_fixture SET nomination_id=(public.create_auction_nomination_atomic(draft_id,member_ids[1],players[3],user_ids[1],30)).id$cmd$);
CALL pg_temp.version_write('auction bid',$cmd$SELECT public.place_auction_bid_atomic(draft_id,member_ids[2],nomination_id,1,user_ids[2]) FROM version_fixture$cmd$);
CALL pg_temp.version_write('expire nomination',$cmd$UPDATE public.nominations SET countdown_expires_at=now()-interval '1 minute' WHERE id=(SELECT nomination_id FROM version_fixture)$cmd$);
CALL pg_temp.version_write('close nomination',$cmd$SELECT public.close_auction_nomination_atomic(nomination_id) FROM version_fixture$cmd$);
CALL pg_temp.version_write('stop auction room',$cmd$SELECT public.stop_draft_atomic(draft_id) FROM version_fixture$cmd$);
CALL pg_temp.version_write('start rookie draft',$cmd$UPDATE version_fixture SET draft_id=(public.start_rookie_draft_atomic(league_id,2,true,60)->>'id')::uuid$cmd$);
CALL pg_temp.version_write('stop rookie draft',$cmd$SELECT public.stop_draft_atomic(draft_id) FROM version_fixture$cmd$);
