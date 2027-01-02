# Database releases

This runbook covers the database part of a release: order, rollback, incident controls, and queued SQL.
The [release runner guide](../scripts/release/README.md) covers the automated Mac release.

## How a database release runs

Database, then Edge, then merge the frontend.
Use this order unless the release order below names another one.

1. Confirm the production head with a read-only ledger dry run.
2. Apply the pending migrations with `supabase db push --linked --dry-run`, then `supabase db push --linked`.
3. Verify the new functions, grants, and data with read-only `supabase db query --linked` checks; on CLI 3 add `--read-only`, which refuses a write and needs no confirmation.
4. Deploy only the Edge functions that changed, and verify each one before the next step.
5. Merge the frontend through the supervisor.

Use the logged-in Supabase CLI for every database step.
The release planner must verify the applied prefix during an authorized rollout.
Each Edge release and each activation step needs its own authorization.
Regenerate database types, the function catalog, and release attestations from a fresh private database.
A local stack sets `auto_expose_new_tables = false`, so each new public table and function has only the grants its migration states.
A hosted project can still grant new functions to `anon`, `authenticated`, and `service_role` by default, and the local catalog check cannot see that.
Name every role a new function must not have in its `REVOKE`; revoking `PUBLIC` alone leaves those grants in place.
`supabase postgres-config` changes hosted Postgres settings.
The CLI cannot change the hosted PostgREST pool.
When a release changes that pool, Michael must set and confirm it through the dashboard before merge.
If the host refuses a setting, stop before the frontend merge.

Roll back Edge with the previous Edge source.
Never reverse database history.
Recover the database with a forward migration that restores the previous definition.
Do not unschedule a retired per-job cron. Cron calls `public.dispatch_work()` for all queued work.

### Single migration after merge

Use [db-first.mjs](../scripts/release/db-first.mjs) for a backward-compatible, single-migration commit already on `origin/main`, optionally followed by updates to existing Edge functions.
The full [Mac runner](../scripts/release/README.md) is Edge-first, not a substitute for this order.
Use Node 26, Git, tar, installed project dependencies and a signed-in Supabase CLI 3.8 or compatible version.
Fetch `origin/main` first. Confirm the exact release commit, exclusive migration access, completed local checks, rollback plan and authorizations above.
Even planning contacts production and downloads private backups. Keep inputs and output outside the checkout, without credentials.

Prepare a reviewed JSON plan with these fields:

- `commit`: full SHA of the merged commit introducing the migration. The runner archives that revision, not local edits or later releases.
- `migration`: exact SQL filename, including its 14-digit version. Only this file may be pending.
- `functions`: list each changed database signature and its expected EXECUTE roles among `anon`, `authenticated` and `service_role`, for example `{"signature":"private.notif_is_stale(text, jsonb)","execute":[]}`. Use PostgreSQL's `oidvectortypes` spelling and spacing. Use an empty list only when no functions change.
- `checks`: one or more reviewed SELECT strings without semicolons. Check the expected definitions and data for this migration. Each must return exactly one boolean named `ok`, for example `select exists (select from public.notif_event_catalog where event_type = 'trade_needs_attention') as ok`. Use only objects readable by the CLI read-only role. Never retry a denied check with elevated access.
- `edge`: ordered list of explicitly approved, affected slugs with JWT verification disabled, or `[]` for database only. Omit no required worker. New functions and special activation steps need separate handling.

```sh
node scripts/release/db-first.mjs --plan plan.json --output preview
node scripts/release/db-first.mjs --plan plan.json --output rollout --apply
```

The first command checks the entire ledger prefix and the CLI dry run and backs up each named function. It makes no hosted writes.
Only run the second command with approval for the migration and every named deploy. It repeats preflight, pushes with `--skip-vault`, checks the ledger and empty dry run, then checks `pg_proc`, effective grants and the supplied assertions read-only.
Before proceeding to the next worker, it checks the active version and JWT setting, compares downloaded files byte-for-byte with the archive and checks the last 15 minutes of `edge_invocations` for errors.
Use a new output directory each time. On failure, stop and inspect the ledger and deployed versions before any recovery. Previous Edge sources and metadata are under `backup/<slug>` in that attempt's output. The runner never rolls back, activates features or merges the frontend.

## Release order for this release

For migrations after `20270115094000`, follow [Trade settlement and waiver release](#trade-settlement-and-waiver-release). **The database and `api` must be live before the web merge.** The earlier groups below describe their own releases, not intermediate merges of this frontend.

### Earlier migrations through forecast retirement

The supplied production head is `20261214011300` (`trade_roster_holds`), with 791 migrations.
This release adds eight migrations, for 799 migrations:
`20261214011400_league_roster_policies.sql`, `20261214011500_weekly_roster_floor.sql`, `20261214011600_league_auto_ir_schedule.sql`, `20261214011700_enable_official_league_roster_policy.sql`, `20261214011800_tipoff_mode_aware_completion.sql`, `20261214011900_total_add_week.sql`, `20261215080000_immutable_lineup_history.sql`, and `20261215140000_dynasty_rank_owner.sql`.
`20261215150000_roster_action_policy.sql` follows them, for 800 migrations.
It routes every roster hold check through `private.roster_action_policy`, keeps each guard's current outcome, and needs no Edge or frontend release.
`20261215160000_forecast_new_week_immediately.sql` follows, for 801 migrations; see [New-week forecasts](#new-week-forecasts).
`20261215170000_roster_lock_scope.sql` follows it, for 802 migrations.
It takes every roster lock through `private.lock_roster_scope` in one order, keeps each function's outcome, and needs no Edge or frontend release.
`20261215180000_begin_trade_action.sql` follows it, for 803 migrations.
It redefines the trade RPCs in place with the same signatures, and needs no Edge or frontend release.
`20261215190000_trades_read_participants.sql` follows it, for 804 migrations.
It backfills missing trade participant rows, redefines the trade functions in place with the same signatures, and needs no Edge or frontend release.
`20261215200000_activity_visibility.sql` follows it, for 805 migrations.
Every `league_activity` row now carries a required `visibility`, and negotiation rows must be `parties`.
It replaces `private.log_league_activity` with a version that takes the visibility, redefines every producer with it, and needs no Edge or frontend release.
`20261215210000_schedules_as_work_kinds.sql` follows it, for 806 migrations.
It moves the fixed-time jobs into `private.work_kinds` cadence rows, so a late or skipped dispatcher tick still enqueues each job once per period. It needs no Edge or frontend release.
`20261215220000_lineup_day_open.sql` follows it, for 807 migrations.
It adds `private.assert_lineup_day_open` and redefines the three lineup RPCs in place with the same signatures, so pins and slot moves share the Eastern past-day rule. It needs no Edge or frontend release.
`20261215230000_game_availability_single_rule.sql` follows it, for 808 migrations.
It routes the injury, projection, forecast, and visible-totals reads through `private.lineup_game_available`, so postponed, cancelled, and suspended games stop counting. It is safe before or after any Edge or frontend release.
`20261223130000_single_pick_allocator.sql` follows it, for 809 migrations.
It makes `private.reconcile_future_picks` the only pick writer, adds the year converters, and redefines the pick RPCs in place with the same signatures and year bounds. It needs no Edge or frontend release.
`20261223140000_one_player_game_lock.sql` follows it, for 810 migrations.
It moves every game-started check onto `private.player_game_started`, adds the `b_game_lock_roster_status` trigger on `roster_players`, and adds the `roster_players.locked_until_slate_end` field that the IR and taxi pre-checks read.
A frontend that ships first shows an error on every IR and taxi change, because the field does not exist yet.
The migration changes no lock result: the trigger rejects only a same-team IR or taxi change that the existing RPC checks already reject.
`20261224000000_lineup_refill_after_roster_change.sql` follows it, for 811 migrations.
A roster change on a team with Auto Lineup on adds the team to `private.lineup_refill_requests` and queues one `lineup-refill` job.
Each job re-picks every upcoming day for one team. Deploy `lineup-optimizer` first, because an older worker reads the `roster_refill` mode as a scheduled run.
`20261225000000_player_listed_size_and_draft.sql` follows it, for 812 migrations.
It adds nullable listed size and draft fields to `players` and the service-only `public.apply_player_listed_details` writer. Older Edge and frontend builds ignore the new fields, so apply it before `sync-players` and the frontend that read them.
`20261226000000_undo_trade_acceptance_rule.sql` follows it, for 813 migrations.
It limits `public.retract_trade_acceptance_atomic` to the caller's own acceptance on a pending offer of three or more teams that another team has not accepted, adds an optional `p_expected_version` argument, and returns the offer version from the roster-hold check. The deployed `api` function calls the retract RPC with three named arguments, which still resolve, so apply it before the frontend; the version check takes effect when `api` is next deployed.
`20261227000000_public_read_allowance.sql` follows it, for 814 migrations.
It raises `public.public_admit_read` to 240 reads per client per minute and returns the seconds until the minute resets as `retryAfter`. The deployed `api` function keeps its own 60-read limit until it is redeployed, so apply it before `api`.
`20261228000000_rookie_draft_selection.sql` follows it, for 815 migrations.
It limits rookie draft picks to players with a stable NBA id whose stored draft fields put them in that season's NBA draft class, with one player per overall pick. When the feed has no draft fields for a pick on the stored official board, the one player whose NBA id, name and `nba_draft_number` match that pick also joins the class. It adds `public.draft_pick_swaps`, resolved when a rookie draft starts, and `public.nba_draft_class_imports`, which records each official board import or failed import. It adds the service-only `public.make_rookie_selection_atomic` (place the rookie on active, taxi or drop, with the chosen drops, in one transaction) and `public.record_nba_draft_class_import`, and redefines the pick, auto-pick, start, reseed and draft-room reads in place with the same signatures.
Before applying it, read-only check that the current class has `draft_status = 'drafted'`, `draft_year`, `draft_overall_pick` and `nba_id` set, because a player without them stays out of the pool until the official board is stored. On 2026-11-26, 53 of the 60 official 2026 picks had those fields, and the other 7 had only `nba_id` and `nba_draft_number`. The deployed `api` and `sync-draft-order` keep working against it. Deploy `api` before the frontend, because the frontend's `rookie-selection` route does not exist on the older `api`. Redeploy `sync-draft-order` so it stores the official board. Its schedule runs only from June 20 to July 15, so invoke it once before any rookie draft for the current class starts outside that window. That run adds the 7 board-confirmed 2026 picks. On 2026-11-26 production had one active league, no rookie drafts, and unused pick assets for draft years 2027 to 2031, so its first rookie draft uses the 2027 board.
`20261229000000_league_history_trades.sql` follows it, for 816 migrations, and `20261230000000_league_history_asset_identity.sql` follows that, for 817 migrations.
Both redefine `public.view_league_history` in place.
`20261231000000_live_score_basis_batch_points.sql` follows them, for 818 migrations.
It adds the owner-only `private.fantasy_points_rows`, which scores a list of stat rows in one statement, and redefines `private.live_score_basis` in place with the same signature so each matchup's totals use it instead of one `public.compute_fantasy_points` call per stat row. The scores and the Home payload stay the same. It needs no Edge or frontend release.
`20261231000100_player_search_averages.sql` follows it, for 819 migrations.
It redefines `public.view_player_search` in place with the same signature. It filters the averages to the requested season before the player join and carries them as one value until the page is cut. The rows stay the same. It needs no Edge or frontend release.
Run `npm run test:db:live-score-basis-parity` on a private stack. The `test:db` sweep also runs `live-score-view.sql` and `view-player-search-parity.sql`.
`20261231000200_league_history_seasons.sql` follows it, for 820 migrations.
It redefines `public.view_league_history` in place again, adding `tradeSeasons`, a stored `seasonId` on every trade and a per-manager `seasonCounts` map while keeping every existing field. The deployed frontend and `api` keep working against it; apply it before the frontend that reads the season columns.
`20261231120000_notification_copy.sql` follows it, for 821 migrations.
It rewrites the notification titles and bodies in place with the same signatures, triggers, recipients and data, and adds the pure helpers `private.notif_name` and `private.notif_reason`. It reads no new tables and needs no Edge or frontend release.
The two touch different functions. A History-only release applies the prefix through `20261231000200` from a work copy without `20261231120000`, which stays pending.
`20261231130000_draft_room_nomination_order.sql` follows it, for 822 migrations.
It redefines `public.view_draft_room` in place with the same signature. The nomination search sorts by the draft's order mode and takes 20 players, instead of numbering the whole catalogue first. The players and their order stay the same. It needs no Edge or frontend release.
`20261231140000_trade_cards_materialized.sql` follows it, for 823 migrations.
It redefines `public.get_trade_cards` in place with the same signature, so the participant and item lists are built once per call instead of once per trade. The cards stay the same. It needs no Edge or frontend release.
Both run in a transaction with `lock_timeout`.
`20261231150000_season_version_capture_distinct.sql` follows them, for 824 migrations.
It redefines `private.league_version_capture` in place. The season sweep now joins `league_seasons` once per changed season instead of once per changed row. The same leagues get the same version entries. It runs in a transaction with `lock_timeout` and needs no Edge or frontend release.
`20261231160000_player_search_age_sort.sql` follows it, for 825 migrations.
It redefines `public.view_player_search` in place with the same signature and adds the `age` sort: youngest first for `asc`, oldest first for `desc`, unknown birthdates last both ways. Other sorts are unchanged. Apply it before the frontend merge; it runs in a transaction with `lock_timeout` and needs no Edge release.
`20261231170000_perf_screen_views.sql` follows it, for 826 migrations.
It adds `idx_nba_games_live_unsynced` and redefines `private.live_score_basis`, `public.view_lineup`, `public.view_home`, `public.view_player_search`, `public.view_players`, and `public.view_league` in place with the same signatures and return shapes. It runs in a transaction with `lock_timeout` and needs no Edge or frontend release.
`20261231180000_perf_views_and_redundant_indexes.sql` follows it, for 827 migrations.
It drops 17 strictly prefix-redundant non-unique B-tree indexes and redefines `public.view_claim_editor` and `public.view_draft_room` in place with the same signatures and return shapes. It runs in a transaction with `lock_timeout` and needs no Edge or frontend release.
`20261231190000_retention_rules_and_trade_assert_grant.sql` follows it, for 828 migrations.
It registers retention policies for six bounded tables that had none and revokes client and service-role execution of `private.assert_trade_assets_acceptance_ready`, whose only callers run as `postgres`. It changes no data and needs no Edge or frontend release.
Rollback: `DELETE FROM private.retention_rules` for the six relations, and `GRANT EXECUTE` on the function to `PUBLIC`.
`20261231200000_perf_sub10ms_rpc_views.sql` (829) and `20261231210000_perf_cold_rpc_views.sql` (830) follow, adding targeted indexes and redefining screen `view_*` RPCs in place with unchanged signatures and shapes. They need no Edge or frontend release.
`20261231220000_view_claims_processed_at.sql` follows them, for 831 migrations. It redefines `public.view_claims` in place with the same signature and adds `processedAt` to each claim; the frontend falls back to the scheduled date until it is applied, so it needs no Edge release.
`20270101000000_public_read_catch_up.sql` follows it, for 832 migrations. It replaces the read-only `public.public_read_v2` and its `private.public_projection_rows` helper to serve the catch-up public resources, keeps the existing resource shapes, and needs no Edge or frontend release.
`20270102000000_nightly_roster_order.sql` follows it, for 833 migrations. It replaces `private.roster_status_game_started` in place with the same signature and grants: a player whose game was on last night's Eastern slate now stays locked until midnight Pacific instead of 12 hours after tip-off, and a game still in progress stays locked. Every check that reads it moves with it: IR and taxi moves, the `locked_until_slate_end` field, accepted trades, taxi acquisition, the weekly roster floor, Auto IR, and lineup notifications. Games that tip before 3 PM Eastern stay locked up to 3 hours longer; later games unlock earlier than before. It also adds the service-only `public.get_nightly_auto_ir_members(text)` and changes no data.
Apply it, then deploy `process-waivers`, then merge the frontend. The new `process-waivers` runs Auto IR for the run's leagues, then due accepted trades, before that run's claims; the worker from that release logged the missing function and still processed claims. Since [the batch preparation release](#waiver-batch-preparation), a missing function stops the awards instead. The frontend's claim screen stops requiring a drop when the active roster is full, so merging it first sends no-drop claims to waiver runs that do not yet clear IR room.
`20270103000000_player_search_draft_age.sql` follows it, for 834 migrations. It replaces `public.view_players` and `public.view_player_search` in place with unchanged signatures and grants. It adds no player data or scheduled work. Apply it before merging the frontend; no Edge deploy is needed. Older clients omit the cutoff, and the new client hides Draft Age until `view_players` advertises support.
The calendar in `view_players` covers the 2003–2026 NBA drafts. Check each new draft's round dates against the published NBA schedule and extend the calendar in a forward migration. A null second night means both rounds took place on the first date. Unknown classes stay out of filtered results.
`20270104000000_draft_pick_swap_versions.sql` follows it, for 835 migrations. It adds the insert, update and delete league version triggers to `public.draft_pick_swaps`, so a swap change refreshes open screens. It changes no rows or functions, and it needs no Edge or frontend release, so it can apply before or after either.
`20270105000000_screen_refresh_lock_order.sql` follows it, for 836 migrations. It replaces `public.view_refresh_work` and the private `enqueue_screen_views`, `flush_player_stats_hints`, `flush_league_inventory_hints`, `flush_deferred_league_versions` and `publish_trade_changes` in place, with unchanged signatures and grants. The minute dispatcher now locks a league before its screen refresh row, the order a roster drop already uses, so the two can no longer deadlock. It changes no rows, and it needs no Edge or frontend release.
`20270106000000_trade_offer_screen_locks.sql` follows it, for 837 migrations. It replaces the private `league_version_flush` and `publish_league_version` in place, with unchanged signatures and grants. A trade offer now saves while the minute dispatcher holds its league's screen refresh or version row, and the dispatcher's next turn publishes the offer's locked assets. It changes no rows, and it needs no Edge or frontend release.
`20270107000000_reseed_keeps_pick_clock.sql` follows it, for 838 migrations. It replaces `public.reseed_rookie_draft_picks_atomic` in place, with unchanged signature and grants. Sync Traded Picks now keeps the deadline of the team on the clock, so the minute job still picks for a manager who misses it, and a draft already left without a clock gets a full clock on the next sync. It changes no rows, and it needs no Edge or frontend release.
`20270108000000_reset_returns_pick_drops.sql` follows it, for 839 migrations. It adds the private `rookie_selection_drops` table with its row in `private.retention_rules`, and replaces `public.make_rookie_selection_atomic`, `public.reset_draft_atomic`, `private.enforce_taxi_lifecycle` and `private.prevent_uncleared_waiver_free_agent_add` in place, with unchanged signatures and grants. Each rookie pick now records the roster rows it drops, and a rookie draft reset puts those players back on their teams as they stood, with their waiver entries, drop transactions and taxi exits removed; a dropped player another team has added since stays there. Drops made before the migration are not recorded, so a reset of a draft that began earlier leaves those players on waivers as before. Apart from that retention row, it writes no data, and it needs no Edge release. Its only frontend change is the reset confirmation's wording, which now says dropped players come back, and the old frontend works with the new functions. Apply it right after the frontend merges: until it applies, a reset still leaves those players on waivers.
`20270109000000_minute_job_gives_way.sql` follows it, for 840 migrations. It adds `private.turn_blocks_a_request` with no grants. It replaces `public.dispatch_work`, the private `work_execute` and `complete_forecast_input_chunk`, and the private `matchup_forecast_schedule` view in place, with unchanged signatures and grants. When a drop, claim, taxi move or rookie pick waits on the minute dispatcher, the dispatcher's turn now ends after its current step. The forecast step locks a league before its request row and skips a league a write holds. A finished matchup stops counting as due seven days after its week ends. It changes no rows, and it needs no Edge or frontend release.
`20270110000000_stopped_rookie_draft_board.sql` follows it, for 841 migrations. It replaces `public.view_league` in place with the same signature and grants, so League > Draft also names a stopped rookie draft of the current season. It changes no rows and needs no Edge release. Merge the frontend and wait until it is deployed before applying it: until it applies, the new frontend still shows "No live draft." for a stopped draft, as before, while an older frontend reading the new function would show the stopped draft as a live draft whose Join button finds no draft.
`20270111000000_taxi_pick_drops_first.sql` follows it, for 842 migrations. It adds `private.release_rookie_selection_drop` with no grants, and replaces `public.make_rookie_selection_atomic` in place with an unchanged signature and grants. A rookie pick now releases the players it drops before the rookie joins the roster, so a manager with a full taxi squad can draft a rookie to taxi by dropping a taxi player in the same pick, as the draft room offers. Each drop is still recorded for a draft reset, and a refused pick still drops no one. It changes no rows, and it needs no Edge or frontend release.
`20270112000000_pick_slot_projections.sql` follows it, for 843 migrations. It adds four nullable projected-slot columns to `public.draft_picks`, with a check that they are set together, and the daily `pick-slot-projections` work kind, due at 5 AM Eastern. It adds the service-only `public.get_pick_slot_inputs`, `public.save_pick_slot_projections` and `public.enqueue_pick_slot_projections`. The reader names the time it read a league and, while last season's rookie draft is under way, each of its unused picks' place in the draft order. A save names that read time and changes nothing once a projection read later has been saved, so a slower run never replaces newer odds. It replaces `public.get_pick_prediction_inputs`, `public.save_pick_predictions`, `public.complete_pick_prediction_refresh`, `public.view_picks`, `public.view_roster`, `public.view_trade_details`, `public.get_trade_cards`, `public.view_trade_block`, `private.build_trade_estimate_inputs` and `public.get_trade_estimate_reanalysis_inputs` in place, with unchanged signatures and grants. Every one of them that reads a pick's set draft slot ignores a practice (mock) draft room linked to the pick, so only the league's own draft order sets a slot. Pick screens gain each pick's projected slot and, once the draft order is set, its real slot. Pick trade values come only from a pick's set draft slot or its saved slot odds, and the season-finish model stops: a save names the slot and odds it priced from and skips a pick whose slot or odds changed since, and trade re-analysis waits only on picks with a slot or odds. Saving new slot odds for a pick, or dropping them, also drops the price made from its earlier odds; the daily run prices it again right away. Trade cards, trade details, trade quotes and trade re-analysis value a pick with a set draft slot from that slot's tier, even before it is priced again, taking the tier from thirds of the league's own team count and the round's bands from the nearest draft year that has them, as pricing does. Quotes and re-analysis read those bands from `public.get_dynasty_pick_values`. For re-analysis this also moves the third-round floor to that function's: the average trade value of the league's five best available free agents that have one, where re-analysis took the five best available on an NBA team. Pricing projects a league first only for a pick without a set draft slot that the projection can fill: one of the league's future pick years, or last season's once every team has a standing from it. It changes no existing rows. Deploy `api` right after it and before the first daily run at 5 AM Eastern: the older `api` has no route for the daily work, and its pick-values work fails against the new functions, at most three tries, so it prices no pick until the new `api` runs. The older frontend ignores the new fields, and the new frontend shows a projected slot only after the first daily run saves one.
`20270112000100_public_pick_slot_fields.sql` follows it, for 844 migrations. It replaces `public.public_read_v2` in place with an unchanged signature and grants, adding `projectedSlot`, `projectedSlotOdds`, `slotProjectionVersion` and `slotProjectedAt` to each row of the public `pick-values` resource, and recreates `private.public_projection_rows` unchanged. Its rollback file restores the earlier `public_read_v2`. It changes no rows and needs no frontend release. Deploy `api` once, after both this migration and `20270112000000_pick_slot_projections.sql`. Until then, the older `api` strips the four fields from every response. After the deploy, `api` sends them only when a request names the `pick-slots` extension in a `Pancake-Extensions` header, as CLI 2.1.0 does. A CLI installed earlier sends no such header and keeps reading the `pick-values` shape it shipped with. CLI 2.1.0 also reads an `api` that leaves the fields out. If `api` is deployed before this migration applies, a client that names the extension gets the four fields as null until then.
`20270112000200_pick_slot_activity_history.sql` follows it, for 845 migrations. It replaces `public.get_league_activity_feed` and `public.view_league_history` in place, with unchanged signatures and grants. Each pick in a completed trade's activity row and in League > History trades gains `projectedSlot` and `draftSlot`, so those screens show the pick's slot as the other pick screens do. `draftSlot` comes only from the league's own draft order, never from a practice (mock) draft room linked to the pick. It changes no rows and needs no Edge release. The older frontend ignores the new fields, and the new frontend falls back to the plain pick label until it applies.
`20270112000300_retire_season_finish_pick_prices.sql` follows it, for 846 migrations. It replaces no function. It clears the price, tier odds, value bands, details, model and source of every draft pick priced by the retired season-finish model, because neither slot odds nor a set draft slot supports them. Until the first daily run after `api` is deployed, trade screens and estimates value those picks from their round's value bands, as they value any unpriced pick, and the public `pick-values` resource gives them no predicted value. Trade re-analysis waits until each cleared pick with a set draft slot is priced again. The cleared values cannot be restored, and the daily run recomputes every price that slot odds or a set draft slot supports. It needs no Edge or frontend release of its own.
`20270113000000_isolate_mock_draft_picks.sql` follows it, for 847 migrations. It replaces `public.reseed_rookie_draft_picks_atomic` in place with unchanged signature and grants. Sync Traded Picks now rejects practice rooms and auctions before changing any slots. The migration clears only `draft_pick_id` on linked practice slots, freeing those picks for the real draft without changing selections, owners or clocks. It needs no Edge or frontend release.
`20270113010000_atomic_pick_slot_refresh.sql` follows it, for 848 migrations.
It adds the bounded, service-only per-league slot-refresh watermark and its retention registration, plus a shared pricing read that resolves each draft year and round's nearest-year bands once for that pair. The daily input read combines disjoint, 1,000-player weekly lookup pages, carries pricing and membership revisions, and supplies only the projection's configured year window; historical pricing keeps its own years and soft-deleted league scope.
The new service-only `public.save_pick_slot_refresh` atomically writes changed slot odds and matching prices once per pick, clears omissions and unavailable prices for round-band fallback, and rejects stale source, membership, real-slot, read or work-lease revisions. It preserves selected picks' historical projection bases while repricing their real slots. Identical replays advance only the watermark and leave freshness timestamps unchanged. The legacy projection writer shares that watermark, and the legacy price writer rechecks its captured bands; both use the existing advisory and league-before-pick locks without blocking FAAB-only trades. One compatible draft-pick payload joins the existing deferred league batch for each changed atomic refresh; identical replays add none. Every other draft-pick, ownership, inventory, version and trade trigger stays enabled, and a lost source-publication lease stops the invocation.
Apply the migration before deploying `api`. The existing `get_pick_slot_inputs`, `save_pick_slot_projections`, `get_pick_prediction_inputs` and `save_pick_predictions` remain compatible with the previous two-save workers, so old `api` versions continue during the database-first release window. Deploy `api` second; its daily route makes one compact read and one atomic save, and its source-publication route uses the same guarded save with the existing work-item lease header.
Rollback `api` first, then apply `supabase/rollbacks/20270113010000_atomic_pick_slot_refresh.sql` as a forward migration. The old workers resume their prior reads and writes while the database rollback restores their previous pricing reader and broadcast behavior. The rollback discards only the bounded optimization watermark, never picks, odds or prices.
Run `npm run test:db:pick-slot-projections`, `npm run test:db:pick-slot-refresh`, `npm run test:db:pick-slot-quote-scoring`, `npm run test:db:trade-write-contention` and the projected-slot model, backtest, speed and client/public/CLI parity checks on an isolated stack before release.
`20270113020000_waiver_priority_rank.sql` follows it, for 849 migrations. It replaces `public.view_roster` in place with the same signature and grants. `waiverPriority` now returns the team's rank from 1 to league size in stored waiver order instead of the raw stored priority, so the roster tab, waivers section and claim modal show the rank through the existing payload. It changes no stored priorities, waiver order, tie-breaking or claim processing, and the public `league` resource's `waiverOrder[].priority` stays the stored value. It changes no rows and needs no Edge or frontend release. Run `npm run test:db:sweep` on an isolated stack before release.
Database, then Edge, then merge the frontend.

`20270113030000_bounded_pick_scheduling.sql` follows it, for 850 migrations.
It adds durable daily and source scan cursors, a 64-unit pending window with 32-unit per-path reservations, shared pick-worker admission, 128-pick historical-price pages, bounded coverage totals and retention, and exactly-once source completion with paged trade follow-through. With a supported CPU reading, additional-unit admission uses 400 ms CPU and 9-second wall headroom up to six leagues. An unavailable reading stops additional leagues and allows at most one 128-pick history page with wall headroom; it is reported as `NULL` plus `cpu_unavailable`, never as zero CPU. No timer or container reading substitutes for live worker CPU admission. It changes no cron schedule, statement timeout, model, projection draw or user-facing response. Apply it before deploying `api` and `refresh-views`; old workers retain the released all-league functions and atomic save during the migration-first window. The new `api` requires this migration for paged source publication and history continuation, and `refresh-views` requires it to consume trade-revaluation scans with the publication version and generation fence; the isolated compatibility matrix runs pending and in-flight legacy and modern trade scans across the migration-first rollout and rollback, because the queue admits scans automatically and no per-season approval step exists.
Pause new pick work before recovery. Roll back `api` and `refresh-views` first, then apply `supabase/rollbacks/20270113030000_bounded_pick_scheduling.sql` as a forward migration. The rollback restores legacy source completion and trade scans for the older bundles. It consolidates unfinished optimized source units into legacy publications, retains their terminal failure records, removes only optimization cursors and metrics, and leaves saved odds and prices unchanged. Never reverse database history.
Run `npm run test:db:pick-slot-scheduling`, `npm run test:db:pick-slot-refresh`, `npm run test:db:pick-slot-projections`, `npm run test:db:trade-write-contention`, the release compatibility matrix and the isolated capacity, restart and long-history checks before release. Before release, exercise the seeded mobile PWA journeys on the isolated stack at 390×844 and 375×812 through Picks, Roster and trades, comparing the visible odds and values with the stored results; after the database, `api` and `refresh-views` deploy, observe the next natural scheduled daily or source run without invoking production work separately. Read `public.pick_refresh_dashboard()` and `public.work_dashboard()` for coverage, queue age, retries and stale or stalled alerts. Database, then Edge, then merge the frontend; no frontend change is needed.
`20270114000000_edge_invocation_wait_and_sleeper_offset.sql` follows it, for 851 migrations. It redefines `public.invoke_edge_function`, `private.reconcile_edge_invocations` and `private.projection_sync_due_work` in place with the same signatures and grants. pg_net now waits 55 seconds for every function instead of 30, so a run of about 30 to 55 seconds, such as a morning `live-poll` run or a delayed start in a scheduler burst, no longer ends in a transport timeout. The wait stays under the one-minute dispatcher tick because pg_net starts no new request batch until the current one ends, so a longer `live-poll` run can still show a timeout until it finishes. Reconciliation stores no `error_message` for a pg_net timeout when the worker finished with success; failed, unfinished and never-started workers keep their errors and failure runs, and unstarted `live-poll` work is still released after a transport error or two minutes. The morning Sleeper projection refresh starts at 8:15 AM Pacific instead of 8:00 AM, so it no longer writes during the 8:00 AM FantasyPros and injury runs; the pregame refresh is unchanged. It changes no rows and needs no Edge or frontend release. Roll back by applying the earlier `CREATE OR REPLACE` statements for these three functions from `20261104000100_work_queue.sql`, `20261214004400_coalesce_invocation_reconciliation.sql` and `20261215230000_game_availability_single_rule.sql` as a forward migration. Run `npm run test:db:sweep` on an isolated stack before release.
`20270115000000_restrict_trade_value_review_auth.sql` follows it, for 852 migrations. It replaces RLS policy `trade_value_reviews_read` on `public.trade_value_reviews` and `public.resolve_trade_value_review(text, uuid)` in place with the same signature, removing the any-league commissioner and co-commissioner authorization so only platform admins (`app_metadata.role = 'admin'`) or `service_role` can read or resolve global OneNumberHoops trade-value reviews. It grants `EXECUTE` on `public.resolve_trade_value_review(text, uuid)` to `service_role` alongside `authenticated` while keeping `PUBLIC` and `anon` revoked, and guards `UPDATE public.trade_value_reviews` with `AND resolved_player_id IS NULL` so already-resolved rows cannot be overwritten or bump global `league_change_hints`. It changes no stored rows and needs no Edge or frontend release; apply database first. Any match already saved in `public.trade_value_reviews` before this release stays in force (because `public.publish_trade_values` reapplies every non-null `resolved_player_id` on each sync) and can no longer be overwritten through `public.resolve_trade_value_review`. Before or after applying, run the read-only check `SELECT source_id, source_name, resolved_player_id, resolved_by, resolved_at FROM public.trade_value_reviews WHERE resolved_player_id IS NOT NULL ORDER BY resolved_at DESC;` to inspect saved overrides and who set them. To correct an incorrect saved match, run one service-role SQL transaction that clears the row, sets the `service_role` JWT claim for `auth.role()`, and resolves it atomically: `BEGIN; UPDATE public.trade_value_reviews SET resolved_player_id = NULL, resolved_by = NULL, resolved_at = NULL WHERE source_id = '<source_id>'; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true); SELECT public.resolve_trade_value_review('<source_id>', '<player_id>'); COMMIT;`. Roll back by applying the prior `trade_value_reviews_read` policy from `20261120000100_onenumber_trade_values.sql` and the prior `public.resolve_trade_value_review` definition and grants from `20261129000100_restore_hashtag_rankings.sql` as a forward migration. Run `tests/db/hashtag-ranking-restoration.sql`, `tests/db/trade-values.sql`, and `tests/e2e/trade-values-db.mjs` on an isolated stack before release.
`20270115000100_postponed_game_lock_availability.sql` follows it, for 853 migrations. It redefines `private.player_game_started`, `private.roster_status_game_started`, `public.view_game_day` and `public.view_home` in place with unchanged signatures and grants, guarding their started-game checks with `private.lineup_game_available(status, game_status_text)` while keeping games suspended after play began (`Final`, positive score, positive live elapsed seconds or recorded non-DNP player stats) locked, and updating `public.view_game_day` to `SECURITY DEFINER` so direct `authenticated` calls can evaluate `private.lineup_game_available` while keeping the `private` schema restricted and enforcing league membership through `public.view_context`. Unplayed postponed, cancelled and suspended NBA games past original tipoff no longer lock lineups, lineup pins, IR/taxi toggles, planned trade moves or screen views, while games suspended after play began stay locked today and until midnight Pacific the next day so recorded fantasy points stay protected. It changes no rows and needs no frontend release. Database, then Edge, then merge the frontend: apply this migration before deploying `lineup-optimizer`, because the updated `lineup-optimizer` unlocks and moves starters in unplayed unavailable past-tipoff games (which the previous database lock check would reject with `P0001`), while the older `lineup-optimizer` stays compatible with the new database during the rollout window. Roll back `lineup-optimizer` first, then apply the earlier `CREATE OR REPLACE` statements for these four functions from `20261223140000_one_player_game_lock.sql`, `20270102000000_nightly_roster_order.sql`, `20261231200000_perf_sub10ms_rpc_views.sql` and `20261231210000_perf_cold_rpc_views.sql` as a forward migration. Run `npm run test:db:sweep` (including `tests/db/game-lock-parity.sql` and `tests/db/game-lock-catalog.sql`) on an isolated stack before release.
`20270115060000_players_window_speed.sql` follows it, for 854 migrations. It redefines `public.player_window_averages` and `public.view_player_search` in place with the same signatures, return shapes, and grants, preserving `plan_cache_mode = force_generic_plan` on `public.view_player_search`. `public.player_window_averages` now reads the league's 13 scoring weights once from `public.leagues` with per-game `round(..., 2)` parity instead of joining `public.v_fantasy_points`, keeping `public.is_regular_season_game_id(g.nba_game_id)` and the direct `nba_games` to `player_game_stats` join. `public.view_player_search` now handles `p_stats_days IS NOT NULL` in a fast branch using a JSONB window lookup map and the existing inline 5-tier projection loader while leaving the season path unchanged. It runs in a transaction with `lock_timeout`, changes no rows, and needs no Edge or frontend release. Roll back by applying the earlier `CREATE OR REPLACE` statements for `public.player_window_averages` from `20261214009300_player_stats_windows.sql` and `public.view_player_search` from `20270103000000_player_search_draft_age.sql` as a forward migration. Run `npm run test:db:player-stats-windows`, `npm run test:db:player-stats-window-dst`, and `npm run test:db:sweep` on an isolated stack before release.
`20270115070000_trade_attention_notifs_and_league_id.sql` follows it, for 855 migrations. It first suppresses any pre-existing undelivered, unsuppressed, unticketed `trade_needs_attention` rows in `public.notification_outbox` so enabling the event cannot release a backlog burst, then registers `trade_needs_attention` (`category = 'trade'`, `label = 'Needs attention'`, `default_enabled = true`, `legacy_column = 'trade_enabled'`) in `public.notif_event_catalog`. It updates `public.claim_notification_outbox_atomic` and `public.notif_admit_delivery_atomic` to backfill `leagueId` from `member.league_id` when absent or blank in `data` and durably suppress rows whose explicit `data->>'leagueId'` mismatches `member.league_id` (`suppression_reason = 'league_mismatch'`, placed after lineup staleness so malformed lineup identifiers keep reporting `'stale'`), updates `private.notif_is_stale` to mark `trade_needs_attention` stale unless the referenced accepted trade still has non-empty `legality_issues` in that league, updates `public.hold_trade_for_legality_atomic` to deduplicate and gate attention alerts on new canonical structural issues `(memberId, rule, playerId)` against `trades.legality_issues` (skipping no-op `trades` updates), and adds `leagueId` plus same-league recipient guards to `public.hold_trade_for_legality_atomic`, `public.complete_accepted_trade_atomic`, `private.sync_roster_linked_state`, `public.enqueue_rookie_pick_notification` (also verifying `public.drafts.league_id`), and `public.expire_trade_completion_failure_atomic` in place with unchanged signatures and grants. Apply this migration first, then deploy `process-trades` and `api`, then merge the frontend (`NotificationSettings` adds the `Needs attention` toggle under Trades from the shared event catalog). During the database-first window before `process-trades` is deployed, older Edge bundles continue suppressing `trade_needs_attention` through their older `notificationsPreferences.ts` list without error, and existing clients keep working unchanged. Roll back `process-trades` and `api` first, then apply a forward migration restoring the earlier eight function definitions from `20261125000600_batch_lineup_notification_claims.sql`, `20261026000400_server_release_followups.sql`, `20261119001400_scope_notification_lineup_checks.sql`, and `20261231120000_notification_copy.sql` and removing `trade_needs_attention` from `public.notif_event_catalog`. Run `tests/db/trade-structured-legality.sql`, `tests/db/regressions/trade-attention-notifications.sql`, `tests/db/excellence-outbox-storage.sql`, `tests/db/notification-claim-batching.sql`, `tests/db/notif-staleness.sql`, and `npm run test:db:sweep` on an isolated stack before release. Database, then Edge, then merge the frontend.

`20270115080000_trade_settlement_ownership.sql` follows it, for 856 migrations. It replaces `public.complete_accepted_trade_atomic(uuid)` and `public.process_due_accepted_trades_atomic(integer)` in place with unchanged signatures and service-only grants. The inactive-trade rule still checks the outgoing slot. Settlement honors the approved incoming IR placement and defers a reservation conflict without rolling back unrelated trades. New transfers acquire at settlement. For retained seasons, an earlier inherited roster date advances only to the same member's latest matching trade-in; the score revision trigger marks affected weeks for normal reconciliation. No transaction history or locked lineup changes.
Older workers can use the repaired dates. The historical ownership check runs in `sync-scores`, `live-poll` and `season-boundary`. Run `tests/db/trade-settlement-batch.sql`, `tests/db/trade-acquisition-backfill.sql` and `npm run test:db:taxi-acquisition-scoring` on an isolated stack. To roll back, restore the previous workers and use a forward migration with the earlier function definitions from `20270115070000_trade_attention_notifs_and_league_id.sql` and `20261215190000_trades_read_participants.sql` respectively. Keep the corrected acquisition dates.

`20270115090200_event_driven_forecasts.sql` replaces the private forecast schedule and six input and queue functions without changing their signatures or grants. Only the owner can execute `private.forecast_clock_phase(numeric)`. Current matchups no longer wait for tipoff or a 30-minute timer after an input change. The dispatcher coalesces requests and checks the fingerprint before a worker can claim them. A league-wide or season-wide pass leaves a matchup request that is already due for its own check, so a change that lands during the pass is not lost. An overdue input job can advance up to 25 SQL chunks on the next turn, stopping before another chunk after 100 ms or when a writer waits. The normal queue still owns Edge dispatch. Unchanged inputs renew without another calculation. A quiet game still updates at quarter boundaries and each minute from the final two minutes of regulation through overtime. Existing forecasts adopt the new fingerprint on their next check.

The scheduling change is database-only. The separate simulation reuse runs in `api`; the odds calibration runs in `matchup-forecast`. Verify `tests/db/forecast-event-cadence.sql` in `npm run test:db:sweep` and run `npm run test:db:matchup-forecast-concurrency` on a private stack. To roll back, restore the previous `api` and use a forward migration to restore the prior schedule and `complete_forecast_input_chunk` from `20270109000000_minute_job_gives_way.sql`, input invalidation from `20261214001500_matchup_forecast_inputs.sql`, fingerprint, change trigger and enqueue function from `20261214006300_schedule_half_gig.sql`, and refresh function from `20261214008000_bound_forecast_correction_work.sql`. Then drop the unused clock helper.

`20270115090300_live_player_observations.sql` adds nullable player and on-court ID arrays to `private.live_feed_state`. It replaces `public.save_live_game_stats_atomic`, `public.save_live_feed_snapshot_atomic` and `public.view_home` with unchanged signatures and grants. Existing checkpoints keep unknown membership. Home returns optional observation metadata for the selected lineups, without changing compact stat tuples.
The frontend and public live route tolerate earlier checkpoints; saved court indicators need a new versioned box. Check `tests/db/live-snapshot-order.sql` and `tests/db/home-score-patch.sql` on an isolated stack. To roll back, restore the previous bundles and the three earlier function definitions in a forward migration. Leave the nullable columns in place.

`20270115090700_home_response_tags.sql` replaces only `public.view_home(uuid, uuid, jsonb)` with unchanged grants and signature. Compact clients can send `homeTags` to omit unchanged sections after the database checks access and builds the current view. Clients without tags receive complete responses, and new clients accept responses from an earlier database. No Edge release or data rewrite is required for this change. Run `tests/db/home-response-reuse.sql` on an isolated stack. To roll back, restore `public.view_home` from `20270115090300_live_player_observations.sql` in a forward migration.

`20270115090800_trade_history_filters.sql` replaces `public.view_trades(uuid, uuid, jsonb)` in place with an unchanged signature and grants. A History request that sends `statuses`, `mine` or `search` is filtered, counted and paged on the server. A member can find completed and accepted trades across the league, and other outcomes only for trades they took part in. A request without those fields keeps its earlier response, so existing clients work unchanged. It changes no stored data and needs no Edge deploy.
Apply it before the new web version. The earlier function ignores those fields, so the new screen would show the same unfiltered list under every filter or search. Check `tests/db/trade-history-filters.sql` on an isolated stack. To roll back, restore the previous web version, then use a forward migration with the function from `20261231200000_perf_sub10ms_rpc_views.sql`.

For the five migrations ending at `20270115090800` **without** the Offers and rookie preparation changes, use the following sequence. For the combined release, use [the combined sequence](#offers-and-rookie-preparation) instead.

This group needs its database step before the merge, because merging deploys the web version at once and Trades History depends on `20270115090800`. The other migrations are backward-compatible with the current web version and Edge functions, so apply all of them together from the exact reviewed revision. Wait until the review is approved and the checks pass, because a requested change could alter them. Approval to release this group covers the migrations it names; ask again for any other. Use the [database steps](#how-a-database-release-runs), not the single-migration or Edge-first runner. Stop unless the ledger matches the preceding 855 migrations and the dry run lists only `20270115080000`, `20270115090200`, `20270115090300`, `20270115090700` and `20270115090800` in order. Verify the ledger, definitions, grants and data, then merge. After the merge, deploy `live-poll`, `sync-stats`, `sync-scores`, `backfill`, `season-boundary`, `lineup-optimizer`, `matchup-forecast` and `api` from the exact merged revision, verifying each in turn. Include the generated public live route in the web build.

Before applying anything, compare production with `main` at this group's base, using read-only queries. The ledger must hold exactly those 855 migrations. Every function and view this group replaces must match its source there, with the same grants, and `private.forecast_clock_phase(numeric)` must not exist yet. The deployed source of the eight Edge functions above must match too, because the compatibility checks assumed it. If anything differs, stop and apply nothing. Keep the read definitions as the rollback copy.

After deploying `matchup-forecast`, a matchup whose inputs have not changed keeps its earlier odds until its next calculation. The release passes once `public.matchup_forecasts` has a row with `calculated_at` after the deploy and `forecast->>'modelVersion' = 'season-variance-v2'`. Only a matchup with a game still to start, projected from a season average with scoring history, can report that version. Wait for a natural calculation and report the check as open until then. Do not force one or edit rows.

### Offers and rookie preparation

Apply the database changes **before merging the web app**. The previous app can keep reading both views. On an older database the new app cannot give complete decision totals, age out reply badges from expiry lists or show the preparation pool. Switching the database between Offers pages can also invalidate a cursor. Refresh Offers from page one after the switch; equal totals alone do not prove that page membership stayed the same.

1. Get approval for the exact reviewed revision and every migration in order. Wait for review and checks. Rehearse from the expected prefix on a private stack and compare with a fresh install. Use the [database steps](#how-a-database-release-runs) with exclusive migration access, not the single-migration or Edge-first runner.
2. Verify the entire ledger, definitions, owners and grants read-only against the deployed base. Save the previous definitions. If the earlier group has shipped, require exactly 860 migrations through `20270115090800`. The dry run must list only `20270115090900_trade_offer_decisions.sql` and then `20270115091000_rookie_draft_preparation.sql`. These two need no Edge deployment.
3. If the earlier five have **not** shipped, stop unless the approval explicitly covers all seven. Require the preceding 855 migrations and the earlier group's preflight above. The dry run must list `20270115080000`, `20270115090200`, `20270115090300`, `20270115090700`, `20270115090800`, `20270115090900` and `20270115091000` in order. Do not merge between groups.
4. Repeat preflight immediately before applying the approved sequence with `--skip-vault`. Require 862 migrations, an empty dry run, and the reviewed definitions, owners and effective grants. Check the reads below and any earlier group checks. Stop on drift or partial application; recover forward. Only then merge the web app. For the seven-migration release, keep the eight post-merge Edge deployments and verification above in order.

These steps end at `20270115091000`. If `20270115094000` ships in the same release, follow [the order for all eight migrations](#forecast-scoring-history-retired) as well: that migration is applied last, after `matchup-forecast` is live.

#### Offers decisions and waiting trades

`20270115090900_trade_offer_decisions.sql` changes only `public.view_context`, `public.view_trades` and the shared reply fields projected by `public.view_league_schedule`. All three keep the `(uuid, uuid, jsonb)` signature and existing grants. No stored data changes. Check the opted-in and legacy response shapes and reply parity across Offers and the shared context.

For rollback, the previous client can still use the legacy read. Restore the three previous definitions in a **forward** migration: `view_context` from `20261231210000_perf_cold_rpc_views.sql`, `view_trades` from `20270115090800_trade_history_filters.sql`, and `view_league_schedule` from `20261214009900_schedule_matchup_links.sql`. Preserve any later independent changes. Check [Offers verification](../docs/verification.md#offers-decisions) before releasing.

#### Rookie draft preparation

`20270115091000_rookie_draft_preparation.sql` replaces `public.view_draft_room(uuid, uuid, jsonb)` in place, with `EXECUTE` still limited to `authenticated` among the client and service roles. It changes no stored data.

Send `{"mode":"rookiePreparation"}` without a draft ID. An optional `seasonId` must match the current season. During the offseason `preparation` contains the league, member and season IDs, season year, unfiltered `prospects` and `classStatus` with the draft year, state and counts. Once a real rookie room exists, `preparation` is null and `draft` identifies the room to read by ID. A response without `preparation` does not establish availability. Calls without this mode keep their existing behavior.

Check `tests/db/rookie-draft-preparation.sql` on a private stack. Verify the deployed function remains stable, uses definer rights with an empty search path and matches the reviewed definition. To roll back, restore `public.view_draft_room` from `20261231180000_perf_views_and_redundant_indexes.sql` in a forward migration.

#### Live clock review corrections

`20270115091100_live_clock_review_corrections.sql` follows `20270115091000`, for 863 migrations. Apply it before the merge, in the same step as the seven above. It replaces `public.save_live_scoreboard_atomic`, `public.save_live_game_stats_atomic` and `public.save_live_feed_snapshot_atomic` in place with unchanged signatures, owners and `service_role`-only grants, and changes no schema or stored data. Strictly newer same-source `InProgress` live snapshots may now apply an official review clock reset of up to 15 seconds within the same period without crossing a period boundary, while keeping `live_scoreboard_elapsed_seconds` and `live_stats_elapsed_seconds` monotonic high-water marks so repeated resets cannot ratchet backward and cross-source, equal/older-timestamp, unversioned, `Scheduled` and `Final` rollback guards remain strict. It is backward-compatible with both deployed and candidate Edge functions and web clients, and needs no Edge deployment of its own.

Check `tests/db/live-clock-review-corrections.sql`, `tests/db/live-fallback-guards.sql`, `tests/db/live-snapshot-order.sql` and `tests/db/io-write-reductions.sql` on an isolated stack. To roll back, apply a forward migration restoring `public.save_live_scoreboard_atomic` from `20261214002700_live_fallback.sql` and `public.save_live_game_stats_atomic` and `public.save_live_feed_snapshot_atomic` from `20270115090300_live_player_observations.sql`.

### Forecast scoring history retired

`20270115094000_forecast_history_retired.sql` follows `20270115091100`, for 864 migrations. It drops `private.forecast_player_history`, its retention row and `public.idx_pgs_forecast_history`, and removes scoring history from `public.prepare_matchup_forecast_inputs`, `public.get_compact_matchup_forecast_context`, `private.matchup_forecast_inputs_ready`, `private.compute_matchup_forecast_context` and `private.read_matchup_forecast_context`, with unchanged signatures and grants. `private.screen_statistics_targets` stops analyzing the dropped table. The table held only values derived from box scores.

**Deploy `matchup-forecast` before applying it**, the reverse of the usual order. The new worker accepts input with or without scoring history. The worker before it rejects input without it and saves nothing, so forecasts would stay at their last values until the deploy. No frontend change is needed. The worker alone delivers the new odds; the migration only removes work it no longer uses, so it can wait for a later release.

When it ships in the same release as the eight migrations above, apply it last in that group. Because `supabase db push` applies every pending migration, stage only through `20270115091100` for step 2 and through `20270115094000` for step 5. Keep [the later migrations](#trade-settlement-and-waiver-release) out of both steps.

1. Get approval that names the exact revision, all nine migrations and every Edge deployment below. Complete the preflight of [Offers and rookie preparation](#offers-and-rookie-preparation) and the earlier group against the preceding 855 migrations.
2. Apply the seven, then `20270115091100`. The dry run must list the eight in order and not `20270115094000`. Require 863 migrations, an empty dry run of the staged tree, and the checks of each group.
3. Merge the web app.
4. Deploy `live-poll`, `sync-stats`, `sync-scores`, `backfill`, `season-boundary`, `lineup-optimizer`, `matchup-forecast` and `api` from the exact merged revision, verifying each in turn. A natural `matchup-forecast` calculation must save `league-spread-v3`.
5. Only after that calculation is saved, apply `20270115094000` alone. Require 864 migrations and an empty dry run.

Every function and the web app run on the database between steps 2 and 5. Stopping after step 4 is safe: only the unused history table and its index remain.

If the eight have already shipped, deploy `matchup-forecast`, verify it and apply this migration alone against 863 migrations.

After the deploy, each matchup takes the new odds at its next calculation, at the latest after midnight Eastern. The release passes once `public.matchup_forecasts` has a row with `calculated_at` after the deploy and `forecast->>'modelVersion' = 'league-spread-v3'`. When this ships together with the group above, that version replaces `season-variance-v2` in its check.

Run `npm run test:db:sweep` and `npm run test:db:matchup-forecast-season-average` on an isolated stack. To roll back, first use a forward migration that restores the table and its `REVOKE ALL` from `20261115000600_precomputed_forecast_inputs.sql`, the index from `20261211000300_forecast_inputs_bound.sql`, the retention row from `20261119001600_complete_public_read_retention.sql`, the five forecast functions from `20261215230000_game_availability_single_rule.sql` and `private.screen_statistics_targets` from `20261201000100_daily_screen_statistics.sql`. Then restore the previous worker.

### Trade settlement and waiver release

**Database → `api` → `process-trades` → `lineup-optimizer` → `sync-players` → web merge and service worker → remaining workers → CLI.** Merging publishes the web app automatically. Never deploy the new `api` before the database: it passes an offer version to both Accept functions. The old `api` cannot handle `POST /waivers/claims/:id/bid`; the new one needs `edit_waiver_bid_atomic` even for queued inline edits from the previous app. Do not defer these migrations to `afterMerge`, deploy Edge first or use the [single-migration runner](#single-migration-after-merge).

1. Wait for required review, passing checks and [isolated release verification](../docs/verification.md#trade-settlement-and-waiver-release) on the exact candidate. Obtain explicit **pre-merge** authorization for every listed migration (including the saved playoff plan repair and the permanent daily deletions in [Retention and growth](#retention-and-growth)), `api`, `process-trades`, `lineup-optimizer` and `sync-players`, and authorization for each remaining deploy. Keep the switch and any rollback clear of waiver runs, score finalization and season transitions. The previous workers can still award before Auto IR or consume an inconsistent final.
2. Confirm the full **864-migration** prefix through `20270115094000` read-only, including [the worker and natural forecast check](#forecast-scoring-history-retired). If that prerequisite is missing, stop; never push through forecast retirement in this batch. Compare definitions, owners, effective grants and deployed bundles with the expected base. Save the previous definitions, grants, web artifact and each worker's source and settings. Check for [early brackets](#playoff-entry) before proceeding. Confirm the deployed `lineup-optimizer` supports `roster_refill`. Check for [scored setup previews](#undrafted-playoffs-and-live-schedules) that need a separate decision. Run the read-only row count in [Retention and growth](#retention-and-growth) and have the counts agreed; without that, do not start step 3. Drain old refills and any direct runs without `x-pancake-work-key` before migration, along with scoring, schedule publication, waiver awards, trade settlement and season transitions already in flight. Do not overlap those runs with recovery: the migration can schedule an abandoned refill immediately.
3. With exclusive migration access, repeat preflight and use the [database steps](#how-a-database-release-runs) from the reviewed revision. The dry run must list only the files below in order. Push with `--skip-vault`. Verify the exact ledger delta, **902 migrations** through `20270115200000`, an empty dry run and the reviewed definitions, owners, grants and data below. Stop on drift or partial application; do not merge.

    | Count | Migration                                          |
    | ----: | -------------------------------------------------- |
    |   865 | `20270115100000_trade_settlement_fairness.sql`     |
    |   866 | `20270115100100_waiver_batch_preparation.sql`      |
    |   867 | `20270115100200_playoff_entry.sql`                 |
    |   868 | `20270115100300_setup_schedule_transitions.sql`    |
    |   869 | `20270115100400_manual_season_advance.sql`         |
    |   870 | `20270115100500_waiver_bid.sql`                    |
    |   871 | `20270115100600_overnight_forecast_starts.sql`     |
    |   872 | `20270115100700_playoff_skipped_weeks.sql`         |
    |   873 | `20270115100800_repair_locked_playoff_starts.sql`  |
    |   874 | `20270115100900_mock_room_delete.sql`              |
    |   875 | `20270115101000_commissioner_calendar_year.sql`    |
    |   876 | `20270115101100_setup_playoff_previews.sql`        |
    |   877 | `20270115101300_forecast_locked_starters.sql`      |
    |   878 | `20270115101400_forecast_lineup_pins.sql`          |
    |   879 | `20270115101500_all_regular_weeks_skipped.sql`     |
    |   880 | `20270115101600_legacy_setup_previews.sql`         |
    |   881 | `20270115101700_isolate_forecast_availability.sql` |
    |   882 | `20270115101800_auction_nomination_candidates.sql` |
    |   883 | `20270115101900_notification_preference_patch.sql` |
    |   884 | `20270115102000_profile_names.sql`                 |
    |   885 | `20270115102100_projection_game_dates.sql`         |
    |   886 | `20270115102200_player_projection_dates.sql`       |
    |   887 | `20270115102300_trade_acceptance.sql`              |
    |   888 | `20270115102400_alert_delivery.sql`                |
    |   889 | `20270115102500_lineup_refills.sql`                |
    |   890 | `20270115102600_final_score_precedence.sql`        |
    |   891 | `20270115102700_public_bracket_weeks.sql`          |
    |   892 | `20270115102800_setup_playoff_scoring.sql`         |
    |   893 | `20270115103100_quick_add_drop.sql`                |
    |   894 | `20270115103200_live_score_precedence.sql`         |
    |   895 | `20270115103400_private_lineup_pins.sql`           |
    |   896 | `20270115103500_waiver_ir_placement.sql`           |
    |   897 | `20270115103600_trade_settlement_isolation.sql`    |
    |   898 | `20270115103700_trade_roster_expiry.sql`           |
    |   899 | `20270115103800_trade_preview_access.sql`          |
    |   900 | `20270115103900_private_trade_holds.sql`           |
    |   901 | `20270115104000_retention_growth.sql`              |
    |   902 | `20270115200000_idle_cron_and_query_waste.sql`     |

4. Deploy and verify `api`, `process-trades`, `lineup-optimizer` and `sync-players`, in that order, from that same revision **before merge**. The first two import the changed push delivery code. Verify that `api` includes both the bracket end-week field and the null-end comparison. Test both bid request shapes, delayed trade acceptance after Undo and device targeting in the isolated rehearsal, not by changing a live claim or sending a live alert. Stop if the reviewed code or base changes.
5. Only after verification and merge approval, merge the frontend and verify the published app, `public/sw.js` and the generated `api/live/[date].js` route. Check the served score and clock against the newest saved reading.
6. From the matching merged revision, deploy `process-waivers`, then `live-poll`, `sync-stats`, `sync-scores`, `backfill` and `season-boundary`. All five scoring bundles import the final box-score check in `syncStats.ts`. `season-boundary` reaches it through `syncScores.ts` and also contains the playoff guard. Deploy it once. Then deploy `matchup-forecast` for locked ownership and dated lineup pins. No cron change is needed. The Edge deploy plan also lists eight functions to leave as they are: only the tests of `dispatcher` changed, and the shared code in `refresh-views`, `sync-draft-order`, `sync-player-injuries`, `sync-projections`, `sync-schedule`, `sync-sleeper-projections` and `verify` gives the same results as before.
7. Install the [CLI](../packages/pancake-cli/README.md) from the matching merged checkout, not the npm registry. Keep the options schema and executable together. Older installations can read the new online results but still miss the second week when filtering saved pages.

For **each** Edge function, recheck the deployed version before writing. Stop on an unexpected change. After deployment verify the active version, downloaded source and `verify_jwt = false` against the release. Require no invocation errors in the last 15 minutes of `edge_invocations` before continuing. Observe the next natural runs and `public.work_dashboard()` for retries, stalls and failures. Do not force a live run.

#### Fair trade settlement

`20270115100000_trade_settlement_fairness.sql` follows `20270115094000`, for 865 migrations. Verify that `public.process_due_accepted_trades_atomic(integer)` still has service-only execution and that `private.trade_settlement_retries` exists with no grants to `anon`, `authenticated` or `service_role`.

Both the regular and nightly workers request at most 50 trades **per call**, not per night. A trade that stays accepted takes its next place from its last attempt, behind trades already waiting but ahead of later arrivals. This includes unchanged holds, game locks and retryable failures. The worker still settles the selected batch in deadline, proposal and ID order. The private retry row disappears on queue completion or trade deletion. No existing deadline, plan or roster needs a backfill.

Run `tests/db/trade-settlement-fairness.sql` and `tests/db/trade-settlement-batch.sql` on an isolated migrated database. To roll back, use [the previous settlement function and retry cleanup](rollbacks/20270115100000_trade_settlement_fairness.sql) as a forward migration. It discards only queue positions, not completed transfers or held agreements. The old worker can again stall behind a full batch of holds.

#### Waiver batch preparation

`20270115100100_waiver_batch_preparation.sql` follows `20270115100000`, for 866 migrations. It changes no stored data. Verify service-only execution of `public.process_waiver_batch(date, integer, jsonb, text)` and `public.count_due_waiver_claims(date)` and owner-only execution of `private.due_waiver_claims(date)`.

`process-waivers` needs the new batch RPC. It prepares every due zone, even for a roster-floor or manual drain. The scheduled zone still gets its nightly pass when no claims are due. It pages Auto IR by league and member in groups of 1,000 across all requested zones before giving due trades their turns, then awards claims. A short or empty trade batch can hide locked rows, so the worker checks remaining due IDs, counts explicit deferrals as turns and activates completed trades before retrying.

Five transient Auto IR failures, a lost lease, exhausted trade retries, a missing Auto IR or settlement RPC, or an unexpected Auto IR error leave every claim pending and uncharged. Known Auto IR refusals, such as a started game or a trade hold, still let the run continue. The trade pass starts no further batches after 30 seconds or 100 batches. Persistent contention can delay the global drain.

The queue tries a failed job three times, then does not add it again for that zone and date. Managers cannot edit or cancel those claims in the meantime. Another zone's nightly job settles them. After an outage lasting past the retries, check for claims that are due but still pending. If any remain, restore the prerequisites and get authorization for one manual `process-waivers` drain instead of waiting for the next night. Run `tests/db/waiver-batch-preparation.sql` and the `process-waivers` Edge tests on a disposable stack. Verify that two leagues with the same local midnight in different zones both award the priority-one team in either worker order.

After restoring the previous worker, a forward migration can restore `public.count_due_waiver_claims` from `20261121000001_league_midnight_waivers.sql`, then drop `public.process_waiver_batch` and finally `private.due_waiver_claims`. This does not undo completed awards.

#### Playoff entry

`20270115100200` replaces `public.generate_playoff_bracket_atomic(uuid)` in place. Verify service-only execution. Default two-team leagues play a final across the full window; with three teams the top seed gets a bye. Unless every regular week was skipped, seeding needs regular results. `season-boundary` must not promote an active league just because an early bracket exists.

Before rollout, check current seasons in non-deleted leagues with at least one non-skipped regular week. Flag a non-void playoff matchup if no non-void regular game exists or the bracket was created before the first regular matchup was created. Review each case separately: timestamps alone do not prove an error. Do not reset or reseed existing brackets. The [generator rollback](rollbacks/20270115100200_playoff_entry.sql) preserves existing brackets and results but reopens early seeding and small-league failures.

#### Setup schedules

`20270115100300` adds `public.league_seasons.setup_preview boolean NOT NULL DEFAULT false`. An editable schedule can include a new manager; a locked schedule cannot silently omit one. The existing sweep, invite and real auction paths roll eligible expired setup forward. Archived preview games stay in their original year without creating a rookie class. No backfill is required.

Among API roles, verify `public.join_league_by_invite_code(text, text)` allows `authenticated` and `service_role`, `public.start_auction_draft_atomic(uuid, text, boolean, integer, integer, text)` allows only `service_role`, and the private `roll_setup_league_season`, `roll_setup_league_seasons` and `future_pick_window` allow none. The [setup rollback](rollbacks/20270115100300_setup_schedule_transitions.sql) removes the new helper but keeps the marker and pick-window reader if any previews were archived. In that case reuse the column on reintroduction. Never move games, drafts or picks back.

#### Manual season advance

`20270115100400` replaces `public.advance_season_atomic(uuid)` with unchanged service-only execution. During playoffs a started bracket requires a finalized, non-void final with a winner. Manual advance can still skip the automatic grace period; archived and bracketless recovery remains available. The [advance rollback](rollbacks/20270115100400_manual_season_advance.sql) permits premature rollover again. It does not reverse completed seasons.

#### Pending waiver bids

`20270115100500` adds `public.edit_waiver_bid_atomic(uuid, uuid, uuid, integer, boolean, uuid)`. Verify execution only by `service_role` among API roles. `api` routes `/bid` and the old inline `/edit` shape (null order, drop and amount present, neither destination flag) to this function. It reads the current drop after acquiring the season lock and preserves prior request receipts. Full edits and ordered changes stay on the original editor. Never fall back from `/bid` to a full edit.

Run `tests/db/waiver-bid.sql` on the migrated local stack. Check that a queued bid keeps the full editor’s most recent drop or clear. Restoring the previous API reintroduces stale drops for older clients. Only after restoring it, a forward migration may run `DROP FUNCTION public.edit_waiver_bid_atomic(uuid, uuid, uuid, integer, boolean, uuid);`. Leave claims and receipts intact.

#### Overnight forecasts

`20270115100600` keeps yesterday's still-live, playable regular-season starts in the original current-season matchup after Eastern midnight. Verify owner-only execution of `private.overnight_forecast_starts(uuid)`, service-only public preparation and unchanged signatures and grants on the six replacements. This changes forecasts, not official scores. It neither recreates scoring history nor backfills lost projections.

To recover, in one forward migration restore `public.prepare_matchup_forecast_inputs(uuid, date)` and the private `compute_matchup_forecast_context(uuid)`, `read_matchup_forecast_context(uuid)` and `matchup_forecast_inputs_ready(uuid)` from `20270115094000_forecast_history_retired.sql`. Restore `private.matchup_forecast_input_fingerprint(uuid)` and `private.queue_changed_matchup_forecasts()` from `20270115090200_event_driven_forecasts.sql`. Only then drop `private.overnight_forecast_starts(uuid)`. Leave scores, caches and retired history alone.

#### Saved breaks before playoffs

`20270115100700` replaces `public.prevent_playoff_start_week_change_after_bracket()` in place. Verify its owner and grants are unchanged. The trigger checks the current season under lock and rejects a playoff edit that would put a saved break at or after the proposed start. It does not change existing schedules, breaks or results. The [saved-break rollback](rollbacks/20270115100700_playoff_skipped_weeks.sql) restores the previous trigger, which allows an earlier start to put the final in a skipped week.

#### Locked playoff recovery

`20270115100800` runs **one data repair** on current, nondeleted, locked active or playoff seasons. A round starting on a saved break cannot score. From the first such start, reserve the earliest later, future Eastern calendar windows of the same lengths without breaks. Record those dates in `private.playoff_round_moves` and move only untouched affected games in place. Each reservation stays with its season and is deleted with it. Check both the retention rule and its status row. Verify the same matchup IDs, seeds, regular cutoff, saved breaks, played rounds and results. Schedule must reach the actual or reserved finish without showing eliminated teams another manager’s games. Verify owner-only access to the reservations and `private.playoff_round_start(uuid, integer, integer)`.

A used or ambiguous round, unsafe calendar or exhausted window aborts the repair. Stop for a separate decision rather than dropping a break, erasing a result or forcing a date. The [locked-start rollback](rollbacks/20270115100800_repair_locked_playoff_starts.sql) refuses if any dates were reserved. In that case only a separately reviewed forward migration preserving the reservations may replace the definitions.

#### Mock rooms and season changes

- `20270115100900` refuses deletion of a live or paused mock room after locking it. Check the room, managers, bids and nominations survive a delayed request. The [mock-room rollback](rollbacks/20270115100900_mock_room_delete.sql) removes this server protection; older clients can replay deletes.
- `20270115101000` checks the submitted calendar year under the league lock, after receipt replay. Previous clients may still omit it. Verify a stale non-replay cannot change the next season. The [calendar rollback](rollbacks/20270115101000_commissioner_calendar_year.sql) removes that guard.
- `20270115101100` lets an expired, untouched week-one playoff setup roll before an auction, preserving the original snapshot. It does not change existing data on installation. The [setup rollback](rollbacks/20270115101100_setup_playoff_previews.sql) restores the prior refusal, not the previous season.

#### Empty regular seasons

- `20270115101500` aligns `season-boundary` and `public.apply_season_boundary_after_grace` with manual seeding. If every regular week is explicitly skipped, verify one automatic bracket **after** the correction window. An empty or void schedule alone is insufficient. Restore the previous worker before the [automatic seeding rollback](rollbacks/20270115101500_all_regular_weeks_skipped.sql). Existing brackets stay in place.
- `20270115101600` extends `private.roll_setup_league_season` to an undrafted schedule from before certificates. Require explicit zero totals for finalized games, exactly matching tie standings and no evidence of play or used assets. Incomplete or ambiguous history stays locked. The [legacy preview rollback](rollbacks/20270115101600_legacy_setup_previews.sql) restores the week-one preview logic from `20270115101100`. Neither installation nor rollback rewrites results or creates certificates.

#### Forecast ownership and availability

`20270115101300` adds owner-only `private.matchup_forecast_players(uuid)` and includes departed starters in the forecast inputs for the original lineup. `20270115101400` includes dated pins and queues a fresh calculation on pin changes. Verify `matchup-forecast` credits the original locked start once even after a transfer or drop, retires it at Final and honors the next day’s eligibility. Neither migration changes official scoring. The old worker can decode these inputs but cannot apply both corrections.

`20270115101700` isolates injury notifications from live scoring. Verify a live stat save can commit while the injury write is open and that a pending availability update makes the forecast stale until processed. The [availability rollback](rollbacks/20270115101700_isolate_forecast_availability.sql) must retain pending work. Restore the prior forecast worker before the [pin rollback](rollbacks/20270115101400_forecast_lineup_pins.sql) and [locked-start input rollback](rollbacks/20270115101300_forecast_locked_starters.sql), in that order. Preserve the previous overnight forecast definitions until their own dependencies are removed.

#### Auction nominations

`20270115101800` replaces `public.view_draft_room` in place. Verify both search orders exclude players already rostered in the same league and season **before** limiting a real auction to 20 choices. Membership checks, mock and rookie drafts, grants and response shape are unchanged. The picker also opens on the previous database, but the [auction rollback](rollbacks/20270115101800_auction_nomination_candidates.sql) can again offer players the nomination write refuses.

#### Notification preferences and delivery

`20270115101900` adds `notification_patch` to `public.save_client_settings_atomic`. It merges only the changed switches into the current row, with the same receipt checks and authenticated-only execution among API roles. It does not rewrite existing choices. Install it **before** publishing a client that sends patches. Without it every patch is refused, including opt-outs. A rejected queued change needs another tap. An older app or an unapplied full save it queued offline can still overwrite a more recent opt-out.

Check that a test alert targets only the current subscription. The new `api` refuses untargeted requests from older clients with update guidance. An older API may send a test to more than one browser. Verify normal delivery separately from tests, and confirm an announcement opens the named league’s Activity view after sign-in.

Before the [preference rollback](rollbacks/20270115101900_notification_preference_patch.sql), withdraw the patch-writing app and service worker and **drain all pending patches**. If old windows or offline queues might still send them, retain the compatible function and fix forward. Restoring the old function does not undo saved choices or receipts.

#### Profile and team names

`20270115102000` adds `public.save_profile_names_atomic(text,uuid,text)` for authenticated users. It changes no existing names on installation. A save updates the caller’s display name and, when specified, their own team name in one transaction. It locks the shared league refresh rows in a consistent order and records a single request receipt. Verify the owner, authenticated-only execution among API roles and the reviewed lock order **before publishing the app**. On an older database the client can fall back to two separate saves and store only one name.

For the [profile rollback](rollbacks/20270115102000_profile_names.sql), withdraw the dependent web app and service worker first and wait for outstanding saves. Removing the function does not reverse saved names. If clients still rely on the combined save, retain the function and fix forward.

#### Playable projection dates

`20270115102100` updates `public.get_league_projection_rows` and `private.public_projection_rows`. Count playable game dates, exclude postponed games and keep a live game's own projection even if a later game has a line. `20270115102200` applies the same rules to both `public.view_player` reads. Verify unchanged response keys and grants. Neither migration changes scoring or stored results.

The first migration and its [undo](rollbacks/20270115102100_projection_game_dates.sql) each increment the single `projection` row in `private.forecast_input_revisions`. This makes prepared inputs stale across all leagues, so the next preparation rebuilds them once. Verify the revision advances once per direction. Restore [the player reader](rollbacks/20270115102200_player_projection_dates.sql) before reverting the projection readers.

#### Trade acceptance after Undo

`20270115102300` adds optional `p_expected_version integer` to `public.accept_trade_atomic` and `public.accept_trade_with_plan_atomic`, replacing the shorter signatures. Check service-only execution for both and `public.retract_trade_acceptance_atomic`. Undo increments the offer version under the existing lock. A delayed Accept carrying the old version must return 409 without changing answers or applying a drop. Existing request receipts still replay.

The new app needs the new `api` to pass the version. Older apps and previously queued Accepts can omit it. A delayed unversioned Accept can still complete a trade of three or more teams after Undo, including a planned drop. Updating the app does not rewrite queued requests.

#### Alert delivery, lineup refills, final scores and public brackets

These four migrations retain the ten existing signatures, owners and grants. Verify owner-only execution on the six private functions and service-only execution among API roles on the four public functions.

- `20270115102400` updates `private.dispatch_notification_delivery`, `private.enqueue_trade_status_notification`, `private.notif_is_stale` and `private.notif_waiver_trigger`. Check that the delivery worker wakes for immediate inserts and suppresses terminal offers and obsolete draft turns. Verify review withdrawal and outbid recipients. A stored pending status can lag a deadline; a withdrawal does not recall a prior acceptance alert. A sender crash can still lose or duplicate a delivery.
- `20270115102500` updates `private.ensure_lineup_refill_queued`, `private.request_lineup_refill`, `public.claim_lineup_refills` and `public.complete_lineup_refill`. Installation also checks for abandoned requests and may create or advance a wakeup. Watch the next natural keyed retry. A stale completion must not remove a newer claim. A caller without a work key can still overwrite a newer lineup.
- `20270115102600` updates `public.publish_nba_schedule_atomic`. Late schedule data keeps a revisioned final and its status text. Check that a newer score revision can still correct it. This does not repair previously downgraded games. Avoid concurrent season transfers during finalization: the target season can read the old status before waiting on the original game.
- `20270115102700` updates `public.public_read_v2`. Check each week of a multi-week playoff matchup. A missing end week means just the start week for filtering; preserve the null in the returned data and sort keys.

#### Undrafted playoffs and live schedules

`20270115102800` adds owner-only `private.score_week_is_excluded(uuid, integer)` and replaces `public.update_score_points_atomic`, `public.finalize_score_week_atomic` and `private.roll_setup_league_season` with unchanged signatures and grants. A playoff bracket generated during setup no longer gets scores, a champion or final alerts before anyone drafts. Both score functions refuse those weeks for older workers too, so the database can go first. `live-poll`, `sync-scores` and `season-boundary` also skip them.

An expired setup can now move on when explicit breaks cover every week before the bracket. A false 0–0 final is voided only if the saved record proves that nobody drafted, played or used an asset. The original winner, scores and certificate stay on the voided row, but it leaves History. Installation changes no rows; recovery happens at the next sweep, invite or auction after expiry.

Before rollout, inspect these cases read-only and get a separate decision for each. Zero points alone does not prove an empty season.

- Setup leagues with a scored bracket but no certificate, a changed lineup revision, or unusual seeds, rounds or breaks. These stay locked.
- Final and champion alerts still queued for a false result. Voiding the game does not withdraw them, so settle them before resuming delivery.

Run `tests/db/setup-schedule-transitions.sql`. Confirm that a real 0–0 final after a draft still has a champion. The [setup scoring rollback](rollbacks/20270115102800_setup_playoff_scoring.sql) restores the three functions, then drops the helper. It does not reopen completed rollovers. Keep scoring paused for exposed setups if both the workers and the database go back.

`20270115103200` updates `public.publish_nba_schedule_atomic` again. A late schedule can no longer turn a game with recorded play back to Scheduled or move its tip. Without this, dropping the starter erased their points for the day. Run `tests/db/final-score-precedence.sql`. Lineups already erased are not restored. The [live schedule rollback](rollbacks/20270115103200_live_score_precedence.sql) returns to the `20270115102600` definition, so apply it before the final score rollback.

#### Quick Add drops, private pins, waiver placement, stuck settlement and trade previews

- `20270115103100` adds an overload of `public.drop_player_atomic` that takes the reason for a Quick Add drop. Only `authenticated` may execute it. It checks under the roster locks that the drop is still needed and changes nothing if it is not. Existing drops keep their old function. Apply it before the web app. When undoing, restore the web app first and keep the overload until older pages no longer call it. Installed apps from before this release can still drop a player that is no longer in the way. Run `tests/db/quick-add-drop.sql`.
- `20270115103400` replaces `public.view_roster`, `public.view_lineup` and `public.view_home` with unchanged signatures and grants. They return lineup pins only to the manager who set them. A screen saved before the change keeps the old values until it is read again. Run `tests/db/lineup-pin-views.sql`.
- `20270115103500` replaces `public.process_next_waiver_claim_atomic` with an unchanged signature and grant. A player awarded straight to injured reserve no longer counts as active for maximum points. Drain waiver awards, trade writes and final scoring first. It does not correct past weeks that are already scored. Run `tests/db/straight-to-ir.sql` and `tests/db/inactive-pickups.sql`.
- `20270115103600` replaces `public.process_due_accepted_trades_atomic` with an unchanged signature and grant. One accepted trade that cannot settle now waits with its reason while other trades settle and waivers run. Faults that are not about one trade still stop the run. Drain `process-trades` and the trade step of `process-waivers` first. Then check that a later run settles the trades behind a waiting one. Run `tests/db/trade-settlement-isolation.sql`.

- `20270115103700` adds the nullable column `private.trade_settlement_retries.roster_held_since` and replaces `public.hold_trade_for_legality_atomic`, `public.set_trade_roster_plan_atomic` and `public.process_due_accepted_trades_atomic` with unchanged signatures and grants. When a trade is past review and a roster still does not qualify, the first run that finds it starts a 48-hour clock. If the roster still does not qualify then, the trade expires, its players, picks and budget are free again, and every team in it is told once. A repaired roster, a game lock or a service fault stops the clock. Trades already waiting get the full 48 hours from the first run after the upgrade. Drain `process-trades` and the trade step of `process-waivers` first. Run `tests/db/trade-roster-expiry.sql`.
- `20270115103800` replaces `public.preview_trade_legality` with an unchanged signature and grant. Only the teams in a trade can open its roster check by ID until it is accepted, the same rule as `private.can_read_trade`. Before this, anyone in the league who knew the ID could read a pending, refused or countered offer, and an accepted counter names the offer it replaced. Nothing needs draining. Run `tests/db/trade-preview-privacy.sql`.
- `20270115103900` replaces `private.check_trade_legality` with a version that also takes the viewer and drops the one without it. Verify that only `service_role` may execute the new one. `public.preview_trade_legality` passes the viewer on, with an unchanged signature and grant. A manager who checks a trade still sees every hold of their own team, but of another team only the players reserved by an accepted trade, no longer its pending offers and waiver drops. Every rule still counts those holds. `public.submit_trade_offer_atomic` needs no change. Nothing needs draining. Undo it before `20270115103800`. Run `tests/db/trade-preview-privacy.sql` and `tests/db/trade-structured-legality.sql`.

None of the seven changes a stored row when installed. Their rollbacks are [private trade holds](rollbacks/20270115103900_private_trade_holds.sql), [trade previews](rollbacks/20270115103800_trade_preview_access.sql), [stuck trades](rollbacks/20270115103700_trade_roster_expiry.sql), [settlement](rollbacks/20270115103600_trade_settlement_isolation.sql), [waiver placement](rollbacks/20270115103500_waiver_ir_placement.sql), [pins](rollbacks/20270115103400_private_lineup_pins.sql) and [Quick Add drops](rollbacks/20270115103100_quick_add_drop.sql). Undoing settlement brings back the fault where one broken trade stops every league. To undo the 48-hour rule, drain the same two workers first. The undo puts back the three earlier functions and drops the clock, so a stuck trade waits without an end again; trades already expired stay expired. Installing the rule again gives every trade still waiting a new 48 hours. Completed trades, awards and waiting reasons are kept.

#### Retention and growth

- `20270115104000` follows `20270115103900`, for 901 migrations. It permanently deletes expired rows on the next daily pass: agree the counts in [Retention and growth](#retention-and-growth) before applying it. It needs no Edge or frontend release. Undo it before `20270115103900`. The undo stops the five new cleanups but cannot bring back a deleted row.

#### Idle scheduled work and oversized screen reads

- `20270115200000` follows `20270115104000`, for 902 migrations. It stops score syncs for finished weeks whose saved scores match their inputs, queues the setup rollover only while a league is in setup, and limits coverage alerts to unfinished runs. It changes what several screen reads fetch, not what they show, and lists at most the newest 200 completed trades for each season in league history. It adds `public.get_player_compare_coverage`, a `career_regular_season_games` column on `public.get_dynasty_forecast_inputs`, and three helpers for the screen reads. `public.pick_refresh_dashboard` gains `p_open_only`. Apply it before the web app, which needs the new function and column, and deploy `api`, `process-trades`, `lineup-optimizer` and `sync-players` after it. It changes no stored row. Its [rollback](rollbacks/20270115200000_idle_cron_and_query_waste.sql) restores the earlier functions. Undo it first, before `20270115104000`, and only once the earlier web app is back. Run `tests/db/work-queue-weekly-scoring.sql`, `tests/db/work-queue-schedules.sql`, `tests/db/pick-slot-scheduling.sql`, `tests/db/screen-read-shapes.sql`, `tests/db/league-history.sql` and `tests/db/trade-block-averages.sql`.

#### Combined recovery

1. Stop promotion and identify the applied prefix and active versions. Restore the previous frontend and service worker first if published. Restore the previous CLI as one package, never a mix of options and executable.
2. Drain open windows and queued versioned Accepts, `/bid` requests, inline edits, settings patches and profile saves. The old `api` ignores offer versions and lacks `/bid`. If a newer client or offline queue can still send these requests, keep the compatible API and database functions and fix forward.
3. Restore only deployed workers, in reverse order: `matchup-forecast`, then the scoring group (`season-boundary`, `backfill`, `sync-scores`, `sync-stats`, `live-poll`), then `process-waivers`, `sync-players`, `lineup-optimizer`, `process-trades` and `api` including its public policy. Verify each restoration. Older workers can accept inconsistent finals again.
4. Stop new affected jobs and wait for in-flight alert claims and sends, refills, waiver and trade writes, schedule publication and final score writes to finish. A scheduler pause alone does not drain them. Keep delivery tickets, receipts, queued work and results. Keep awards paused if the previous `process-waivers` returns while an Auto IR or settlement function is missing: it can award the lower bid.
5. Use **new reviewed forward migrations** to recover only applied changes that need reversal. Start with [idle work and screen reads](rollbacks/20270115200000_idle_cron_and_query_waste.sql), [retention and growth](rollbacks/20270115104000_retention_growth.sql), [private trade holds](rollbacks/20270115103900_private_trade_holds.sql), [trade previews](rollbacks/20270115103800_trade_preview_access.sql), [stuck trades](rollbacks/20270115103700_trade_roster_expiry.sql), [settlement](rollbacks/20270115103600_trade_settlement_isolation.sql), [waiver placement](rollbacks/20270115103500_waiver_ir_placement.sql), [private pins](rollbacks/20270115103400_private_lineup_pins.sql), [live schedules](rollbacks/20270115103200_live_score_precedence.sql), [Quick Add drops](rollbacks/20270115103100_quick_add_drop.sql), [setup scoring](rollbacks/20270115102800_setup_playoff_scoring.sql), [public brackets](rollbacks/20270115102700_public_bracket_weeks.sql), [final scores](rollbacks/20270115102600_final_score_precedence.sql), [lineup refills](rollbacks/20270115102500_lineup_refills.sql), [alerts](rollbacks/20270115102400_alert_delivery.sql), [trade acceptance](rollbacks/20270115102300_trade_acceptance.sql), [player dates](rollbacks/20270115102200_player_projection_dates.sql) and [projection dates](rollbacks/20270115102100_projection_game_dates.sql), in that order. Continue from `20270115102000` through `20270115100000` in reverse order as permitted above. Do not undo reserved playoff moves, completed trades or awards. Keep the bid function while its API is active and recover waiver preparation before trade settlement. Preserve later independent changes. Verify the new ledger, definitions, grants and retained data after each step. Never delete ledger entries.

### Earlier league roster policy release

The numbered steps below belong to the earlier league roster policy release, not to this group.

1. **Migrations.** Apply all five through the guarded dry run and push. They change no roster, lineup, dispatch, or notice. `floor_activated_at` and `ir_activated_at` stay NULL, so the floor defers and the league-wide Auto IR admission stays off. The shared `pre-tipoff` fingerprint keeps its old body, so applying the migrations reopens no open window. After activation, the official league and the other leagues never reopen each other's completed windows.
2. **`lineup-optimizer`.** Deploy the release build (successor of v61) and verify it. With both latches NULL it does nothing new.
3. **`process-waivers`.** Deploy the release build (successor of v77) and verify it. With both latches NULL the floor defers with `worker_pending` and awards nobody.
4. **Activation.** After both workers pass verification, Forge runs this once:
   ```sql
   SELECT private.activate_league_roster_policy('faab8d8f-6a60-4bbc-8f5d-44050b652cdd');
   ```
   It sets both latches, returns true, and touches only that league. A rerun changes nothing. Nothing else activates the policy.

Do not activate before both workers are live.
The migrated admission refuses an old worker's scoped claim with `PT409`, so the official league's pre-tipoff IR and starters wait.
After activation, a floor add or Auto IR move that would use room held by an accepted trade is checked immediately with `private.assert_accepted_trade_capacity`, and the run skips that team alone, so a held spot never rolls back the rest of the run.
Each pending trade a team has accepted is checked on its own against the projected roster, so overlapping offers never add their holds.
A transient IR failure never writes a durable member receipt. The work item retries with unchanged inputs.

Run `npm run test:db:autoset-tipoff-integration` first on a freshly migrated database. It needs an empty `public.leagues` table.

### Rollback

Roll back `process-waivers` and `lineup-optimizer` first, then clear both latches. Keep the gap short.

```sql
UPDATE private.league_roster_policies
   SET floor_activated_at = NULL, ir_activated_at = NULL
 WHERE league_id = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd';
```

During the gap, the old `process-waivers` v77 runs extra normal waiver drains on the `week_end` date only.
The old `lineup-optimizer` v61 makes no league-wide IR move, and `PT409` refuses its claim on the scoped `pre-tipoff-policy` window.
That wait is the accepted trade-off for never running the old worker against the official league's scoped window.
Read back the policy row. Both latches must be NULL.

```sql
SELECT league_id, weekly_roster_floor, auto_ir_all_members, floor_activated_at, ir_activated_at
  FROM private.league_roster_policies;
SELECT id, status, attempts, due_at, last_error FROM private.work_items
 WHERE kind IN ('roster-floor', 'pre-tipoff-policy') ORDER BY id DESC;
```

To stop the floor enqueues without a rollback, delete the policy row or clear both latches.
Activation readback: `SELECT private.league_auto_ir_all_members('faab8d8f-6a60-4bbc-8f5d-44050b652cdd');` must return true only after step 4.

## Worker incident controls

Replacing the Edge `dispatcher` does not pause the SQL scheduler or other workers.
Pause new scheduled work with the operator RPC:

```sql
SELECT public.set_worker_paused(true, 'Investigating database load');
```

Inspect the saved control and queue before you resume:

```sql
SELECT * FROM private.worker_controls;
SELECT * FROM public.work_dashboard();
SELECT * FROM public.retention_dashboard();
```

The pause does not cancel a statement that is already running.
Wait until existing workers finish or lose their leases.
Check failed work and invocation outcomes before you retry.
Keep dead items for diagnosis. Do not delete queue rows to hide a failure.
Resume only after you understand the cause and the relevant local checks pass:

```sql
SELECT public.set_worker_paused(false, 'Database checks pass');
SELECT * FROM public.work_dashboard();
```

Confirm that due work starts and failure counts stop growing.
Only the service role and the database owner can call `public.set_worker_paused`.

Unset the `LIVE_SNAPSHOT_BASE_URL` worker secret to return live ingestion to the database path on new invocations.
That does not switch phones. Phones return to database mode only through a client deployment or the Vercel switch.

## Next release

This SQL is not installed. It waits for these conditions:

- Drop `leagues.taxi_rule` after the deployed client and its rollback retire.
- Drop `standings.waiver_priority` after old Edge writers and their rollback window retire.
- Keep compatibility topics, the app-wide hint stream, and screen subscriptions until older clients and their rollback artifacts retire.
- Keep the Expo objects while the deployed Edge release or its rollback can use them.

To remove Expo storage, first ship an Edge release without Expo delivery, receipt polling, or legacy storage access.
Settle pending tickets and close that rollback window.
Then give the SQL below a new migration version after the repository head.
Keep it outside `supabase/migrations` until that release.
It requeues pending tickets, replaces the queue routines, and removes the legacy objects.
Then remove their canonical sources and catalog entries, and regenerate types.

```sql
DROP TRIGGER IF EXISTS normalize_legacy_push_token_write ON public.profiles;
DROP FUNCTION IF EXISTS private.normalize_legacy_push_token_write();

CREATE OR REPLACE FUNCTION public.claim_notification_outbox_atomic(
  p_limit int DEFAULT 100,
  p_lease_seconds int DEFAULT 60
)
RETURNS TABLE (
  id uuid,
  claim_token uuid,
  member_id uuid,
  title text,
  body text,
  data jsonb,
  category text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 100), 0), 200);
  v_lease_seconds int := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 15), 600);
BEGIN
  RETURN QUERY
  WITH pending AS MATERIALIZED (
    SELECT queued.id, queued.member_id, member.league_id, queued.event_type, queued.data, queued.category,
      queued.available_at, queued.created_at, member.user_id, league.deleted_at
    FROM public.notification_outbox queued
    JOIN public.league_members member ON member.id=queued.member_id
    JOIN public.leagues league ON league.id=member.league_id
    WHERE queued.delivered_at IS NULL AND queued.dead_lettered_at IS NULL
      AND queued.suppressed_at IS NULL
      AND queued.category IN ('trade','waiver','draft','activity','player','lineup','matchup','playoff','league')
      AND queued.available_at<=now()
      AND (queued.claimed_at IS NULL OR queued.claimed_at<=now()-make_interval(secs=>v_lease_seconds))
    ORDER BY queued.available_at,queued.created_at,queued.id
    LIMIT CASE WHEN v_limit=0 THEN 0 ELSE GREATEST(v_limit,100) END
    FOR UPDATE OF queued SKIP LOCKED
  ), lineup_contexts AS MATERIALIZED (
    SELECT DISTINCT pending.data->>'leagueId' AS league_key,pending.data->>'memberId' AS member_key
    FROM pending WHERE pending.event_type IN ('lineup_inactive','lineup_empty')
      AND coalesce(pg_input_is_valid(pending.data->>'leagueId','uuid'),false)
      AND coalesce(pg_input_is_valid(pending.data->>'memberId','uuid'),false)
  ), lineup_current AS MATERIALIZED (
    SELECT context.league_key,context.member_key,candidate.event_type,candidate.league_id,
      candidate.member_id,candidate.game_date,candidate.player_id
    FROM lineup_contexts context CROSS JOIN LATERAL private.notif_lineup_candidates_scoped(
      clock_timestamp(),context.league_key::uuid,context.member_key::uuid) candidate
  ), stale AS MATERIALIZED (
    SELECT pending.*, CASE WHEN pending.deleted_at IS NOT NULL THEN 'league_deleted'
      WHEN pending.event_type IN ('lineup_inactive','lineup_empty')
        AND NOT EXISTS(SELECT 1 FROM lineup_current candidate
          WHERE candidate.league_key=pending.data->>'leagueId' AND candidate.member_key=pending.data->>'memberId'
            AND candidate.event_type=pending.event_type AND candidate.league_id::text=pending.data->>'leagueId'
            AND candidate.member_id::text=pending.data->>'memberId' AND candidate.game_date::text=pending.data->>'gameDate'
            AND (pending.event_type='lineup_empty' OR candidate.player_id::text=pending.data->>'playerId')) THEN 'stale'
      WHEN NULLIF(BTRIM(pending.data->>'leagueId'),'') IS NOT NULL
        AND pending.data->>'leagueId' IS DISTINCT FROM pending.league_id::text THEN 'league_mismatch'
      WHEN pending.event_type NOT IN ('lineup_inactive','lineup_empty')
        AND private.notif_is_stale(pending.event_type,pending.data) THEN 'stale' END AS reason
    FROM pending
  ), deferred AS MATERIALIZED (
    SELECT stale.*, CASE WHEN stale.reason IS NULL THEN private.notif_draft_deferred_until(stale.event_type,stale.data) END AS resume_at
    FROM stale
  ), classified AS MATERIALIZED (
    SELECT deferred.*, CASE WHEN deferred.reason IS NOT NULL THEN deferred.reason
      WHEN deferred.resume_at IS NULL AND NOT private.notif_preference_enabled(deferred.user_id,deferred.event_type,deferred.category)
        THEN 'preferences_disabled' END AS suppression
    FROM deferred
  ), delivery AS MATERIALIZED (
    SELECT classified.id, classified.league_id FROM classified WHERE classified.suppression IS NULL AND classified.resume_at IS NULL
    ORDER BY classified.available_at,classified.created_at,classified.id LIMIT v_limit
  ), changed AS (
    UPDATE public.notification_outbox queued SET
      suppressed_at=CASE WHEN classified.suppression IS NOT NULL THEN clock_timestamp() ELSE queued.suppressed_at END,
      suppression_reason=COALESCE(classified.suppression,queued.suppression_reason),
      available_at=CASE WHEN classified.resume_at IS NOT NULL AND classified.suppression IS NULL
        THEN LEAST(classified.resume_at,clock_timestamp()+interval '1 minute') ELSE queued.available_at END,
      claimed_at=CASE WHEN delivery.id IS NOT NULL THEN clock_timestamp() ELSE NULL END,
      claim_token=CASE WHEN delivery.id IS NOT NULL THEN gen_random_uuid() ELSE NULL END
    FROM classified LEFT JOIN delivery ON delivery.id=classified.id
    WHERE queued.id=classified.id AND (classified.suppression IS NOT NULL OR classified.resume_at IS NOT NULL OR delivery.id IS NOT NULL)
    RETURNING queued.*
  )
  SELECT changed.id,changed.claim_token,changed.member_id,changed.title,changed.body,
    changed.data
      || CASE WHEN NULLIF(BTRIM(changed.data->>'leagueId'),'') IS NULL
        THEN jsonb_build_object('leagueId',delivery.league_id) ELSE '{}'::jsonb END
      || jsonb_build_object('notificationEvent',changed.event_type,'outboxId',changed.id),changed.category
  FROM changed JOIN delivery ON delivery.id=changed.id
  ORDER BY changed.available_at,changed.created_at,changed.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_notification_outbox_atomic(
  p_id uuid,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE notification_outbox
     SET delivered_at = now(),
         claimed_at = NULL,
         claim_token = NULL,
         last_error = NULL
   WHERE id = p_id
     AND claim_token = p_claim_token
     AND suppressed_at IS NULL
     AND delivered_at IS NULL
     AND dead_lettered_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_notification_outbox_atomic(
  p_id uuid,
  p_claim_token uuid,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE notification_outbox
     SET attempt_count = attempt_count + 1,
         available_at = now() + make_interval(
           secs => LEAST(3600, power(2, LEAST(attempt_count, 12))::int)
         ),
         dead_lettered_at = CASE WHEN attempt_count + 1 >= 12 THEN now() ELSE NULL END,
         claimed_at = NULL,
         claim_token = NULL,
         last_error = left(COALESCE(p_error, 'Unknown notification delivery failure'), 2000)
   WHERE id = p_id
     AND claim_token = p_claim_token
     AND suppressed_at IS NULL
     AND delivered_at IS NULL
     AND dead_lettered_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.dead_letter_notification_outbox_atomic(
  p_id uuid,
  p_claim_token uuid,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE notification_outbox
     SET dead_lettered_at = now(),
         claimed_at = NULL,
         claim_token = NULL,
         last_error = left(COALESCE(p_error, 'Permanent notification delivery failure'), 2000)
   WHERE id = p_id
     AND claim_token = p_claim_token
     AND suppressed_at IS NULL
     AND delivered_at IS NULL
     AND dead_lettered_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION private.enqueue_process_trades(p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.notif_scan_due_atomic();
  IF EXISTS (
    SELECT 1 FROM public.trades pending
    WHERE pending.status = 'pending'::public.trade_status
      AND pending.expires_at <= p_now
  ) OR EXISTS (
    SELECT 1 FROM public.trades accepted
    JOIN public.league_seasons season ON season.id = accepted.league_season_id
    JOIN public.leagues league ON league.id = accepted.league_id
    WHERE accepted.status = 'accepted'::public.trade_status
      AND accepted.veto_window_expires_at <= p_now
      AND season.is_current
      AND league.status IN ('active'::public.league_status, 'playoffs'::public.league_status, 'offseason'::public.league_status, 'drafting'::public.league_status)
  ) OR EXISTS (
    SELECT 1 FROM public.notification_outbox queued
    WHERE queued.suppressed_at IS NULL
      AND queued.category IN ('trade','waiver','draft','activity','player','lineup','matchup','playoff','league')
      AND queued.delivered_at IS NULL
      AND queued.dead_lettered_at IS NULL
      AND queued.available_at <= p_now
      AND private.notif_draft_deferred_until(queued.event_type,queued.data) IS NULL
      AND (queued.claimed_at IS NULL OR queued.claimed_at <= p_now - interval '60 seconds')
  ) THEN
    PERFORM private.work_enqueue('process-trades',date_trunc('minute',p_now)::text,p_now);
  END IF;
END;
$$;

UPDATE public.notification_outbox
   SET claimed_at = NULL, claim_token = NULL, available_at = now()
 WHERE delivered_at IS NULL AND dead_lettered_at IS NULL AND expo_ticket_id IS NOT NULL;

DROP FUNCTION IF EXISTS public.record_notification_outbox_ticket_atomic(uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.claim_notification_receipts_atomic(integer, integer);
DROP FUNCTION IF EXISTS public.defer_notification_receipt_state_atomic(uuid, uuid, text, integer, boolean);
DROP FUNCTION IF EXISTS public.register_push_token_atomic(uuid, text, text);
DROP FUNCTION IF EXISTS public.revoke_push_token_atomic(text, text);
DROP FUNCTION IF EXISTS public.clear_push_token_for_user_atomic(uuid, text);

DROP INDEX IF EXISTS public.notification_outbox_receipt_queue;
DROP INDEX IF EXISTS public.notification_outbox_expo_ticket_unique;
DROP INDEX IF EXISTS public.profiles_push_token_lookup;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_push_token_revocation_pair,
  DROP CONSTRAINT IF EXISTS profiles_push_token_revocation_hash_format;

ALTER TABLE public.profiles
  DROP COLUMN push_token,
  DROP COLUMN push_token_revocation_hash;

ALTER TABLE public.notification_outbox
  DROP COLUMN expo_ticket_id,
  DROP COLUMN push_token,
  DROP COLUMN ticketed_at,
  DROP COLUMN receipt_attempt_count;
```

## Weekly add week for every instant

`20261214011900_total_add_week.sql` replaces `private.current_add_week(uuid, uuid)` with `private.current_add_week(uuid, uuid, timestamptz DEFAULT now())`; every two-argument caller keeps working.
Days inside a scheduled week keep that week's number and reset.
Every other day falls in a bucket of at most 7 days that starts after the previous scheduled week, or the prior season's last week, or on Monday when neither exists, and ends early when the next scheduled week starts.
A league with no schedule and no earlier season now resets every Monday instead of never, and the days before week 1 no longer count toward week 1.
Counts already stored for unscheduled days move to new keys once, so those members get a fresh limit at deploy.
Run `npm run test:db:add-week-property`, `npm run test:db:weekly-add-limit`, and `npm run test:db:limits-all-star-week` on a private stack.

## Immutable lineup history

`20261215080000_immutable_lineup_history.sql` replaces the `history_capture_lineup` restore trigger with `guard_lineup_history`, a `BEFORE UPDATE OR DELETE` trigger on `public.weekly_lineups`.
A row whose game date is past or whose game started now raises SQLSTATE `55000` instead of being silently restored.
Deleting a league still removes its rows, and `private.correct_lineup_history()` allows a deliberate correction inside one transaction.
`private.history_restore_lineups()` is dropped.
Run `npm run test:db:lineup-history-immutable` and `npm run test:db:season-lineup-full-roster` on a private stack.

## Dynasty rank owner guard

`20261215140000_dynasty_rank_owner.sql` adds the `players_dynasty_rank_owner` trigger, for 799 migrations.
It needs no Edge or frontend release and can apply in any order after `20261215080000`.
Each write of `players.dynasty_rank` must carry source `hashtagbasketball.com`, or clear the rank and source together.
Any other write fails with `players.dynasty_rank is owned by the Hashtag five-year points sync; write trade values to dynasty_rankings with source onenumberhoops.com`.
The trigger checks only written rows, so existing rows need no backfill.
Read-only check before applying: `SELECT count(*) FROM public.players WHERE dynasty_rank_source IS DISTINCT FROM 'hashtagbasketball.com' AND (dynasty_rank IS NOT NULL OR dynasty_rank_source IS NOT NULL);` should return 0.
Rollback: `DROP TRIGGER players_dynasty_rank_owner ON public.players;`.

## New-week forecasts

`20261215160000_forecast_new_week_immediately.sql` replaces the `private.matchup_forecast_schedule` view, for 801 migrations.
A started week's matchup with no saved forecast is due at once instead of at the week's first tipoff, so Home stops reading "pending" from the week flip until the first game.
After that first forecast the tipoff and 30-minute in-game schedule is unchanged, so the cost is one computation per matchup per week.
The migration also makes refresh requests already parked at a later tipoff for those matchups due now.
It touches no function, needs no Edge or frontend release, and can apply in any order after `20261214006300`.
Production already has this view and catch-up: they were applied on 2026-11-23 to fill week 6's forecasts, without recording the migration. The view is `CREATE OR REPLACE` and the catch-up only moves requests that are still parked, so applying the migration again in the release is safe.
Run `npm run test:db:matchup-forecast-week-start` and `npm run test:db:matchup-forecast-budget` on a private stack.
Rollback: apply `supabase/rollbacks/20261215160000_forecast_new_week_immediately.sql`.

## Retention and growth

`20270115104000_retention_growth.sql` needs no Edge or frontend release. Installing it deletes nothing; the daily retention pass then **permanently deletes** rows, in batches, and the rollback cannot restore them. Agree the deletions before applying it.

| Table | Deleted |
| --- | --- |
| `public.matchup_forecasts` | forecasts of finished or voided matchups whose last week ended more than 7 days ago, including every one saved as valid for 100 years |
| `private.live_feed_audit` | rows written more than 30 days ago, 5000 per pass |
| `public.player_projections` | weeks that ended before the previous Pacific scoring week, 5000 per pass |
| `private.forecast_projection_inputs` | game dates more than 7 days old, 5000 per pass |
| `private.forecast_season_points` | non-current league seasons, and seasons whose last week ended more than 30 days ago, 5000 per pass |
| `public.dynasty_news` | articles published more than 90 days ago, except the newest 200, 5000 per pass |
| `public.edge_invocations` | expired monthly partitions; each function's newest success and failure move to the default partition |

Routine `work.succeeded` jobs are no longer written to `public.league_events`; rows already there keep their two-year life. A pass cut at two seconds queues one follow-up ten minutes later. Projection cleanup deletes publish no league version or reload hint.

Count the first deletions, read-only, before applying:

```sql
WITH d AS (SELECT (now() AT TIME ZONE 'America/New_York')::date AS et,
  date_trunc('week',timezone('America/Los_Angeles',now()))::date AS week)
SELECT 'matchup_forecasts' AS relation,count(*) AS rows FROM public.matchup_forecasts f JOIN public.matchups m ON m.id=f.matchup_id
  JOIN public.league_seasons s ON s.id=m.league_season_id
  JOIN public.season_weeks w ON w.season_year=s.season_year AND w.week_number=COALESCE(m.end_week_number,m.week_number), d
  WHERE (m.is_voided OR w.week_end<d.et-7) AND (m.is_finalized OR f.valid_until<now()-interval '7 days')
UNION ALL SELECT 'live_feed_audit',count(*) FROM private.live_feed_audit WHERE written_at<now()-interval '30 days'
UNION ALL SELECT 'player_projections',count(*) FROM public.player_projections p
  JOIN public.season_weeks w ON w.season_year=p.season_year AND w.week_number=p.week_number, d WHERE w.week_end<d.week-7
UNION ALL SELECT 'forecast_projection_inputs',count(*) FROM private.forecast_projection_inputs, d WHERE game_date<d.et-7
UNION ALL SELECT 'forecast_season_points',count(*) FROM private.forecast_season_points p, d
  WHERE NOT EXISTS(SELECT 1 FROM public.league_seasons s WHERE s.league_id=p.league_id AND s.season_year=p.season_year AND s.is_current)
    OR NOT EXISTS(SELECT 1 FROM public.season_weeks w WHERE w.season_year=p.season_year AND w.week_end>=d.et-30)
UNION ALL SELECT 'dynasty_news',count(*) FROM public.dynasty_news WHERE published_at<now()-interval '90 days'
  AND id NOT IN (SELECT id FROM public.dynasty_news ORDER BY published_at DESC,id DESC LIMIT 200);
```

Run `tests/db/retention-growth.sql`, `tests/db/retention-timeout.sql`, `tests/db/retention-daily.sql` and `tests/db/work-queue-lifecycle.sql` on an isolated stack. The [rollback](rollbacks/20270115104000_retention_growth.sql) restores the earlier functions and stops the five new cleanups.
