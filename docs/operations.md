# Operations

This runbook explains Pancake's background work and how to diagnose it.
For pause and resume steps, use the [worker incident controls](../supabase/RELEASE-DB.md#worker-incident-controls).
Run every database check here against an isolated local stack, never production.
Every `test:db:*` and `evidence:db:*` recipe starts with the local guard; `test:db` and `test:db:integration` only chain guarded recipes, and database commands under other names use the same guard prefix.
The recipes in the local guard's Deno exception map (`test:db:live-ingestion-clock`, `test:db:pre-tipoff-resume`, `test:db:notif-crash-windows`, `evidence:db:notif-pause-resume`, `test:db:server-trade-activation`, `test:db:r6-tipoff-matrix`, `test:db:r7-worker-tipoff`) still run with broad Deno permissions and must only be pointed at the local stack.

## Dispatcher and work queue

Cron calls `public.dispatch_work()` once a minute on one shared connection.
It checks the operator pause and an advisory lock, admits at most 32 items per call, starts no new item after two seconds, and runs at most four unexpired leases.
Once a person's write waits on a lock the turn holds, the turn starts no new item after its first, and the forecast step stops after its current chunk; the rest stays due for the next turn.
Work kinds and their cadence are rows in `private.work_kinds`; live games never gate or defer nightly work.
After changing dispatch admission, run `npm run test:db:dispatch-short-work` only against the local stack.

Daily and source pick refreshes use stable indexed pages and a 64-unit active window, with at most 32 active league units reserved to either path. One pick lease spans both paths; additional small-league units stop at six, 400 ms of measured CPU before the next claim, or 9 seconds elapsed, preserving the approved 750 ms CPU and 15-second ceiling. Used historical picks reprice in pages of at most 256 rows (the worker uses 128). Large leagues continue through durable history cursors rather than joining a small-league batch. A nonpositive or otherwise unavailable in-worker CPU reading is never treated as zero CPU or replaced with wall time. The worker finishes its current league, records `NULL` CPU, and claims no additional league. It can price at most one 128-pick history page while wall headroom remains; continuing history is committed durably before another stage, and an unavailable reading yields before retrying a stale full projection. Handlers recheck the approved 750 ms CPU / 15 s wall ceiling after every claim and retry; positive measurements retain the adaptive six-unit ceiling. `cpu_ms` in `public.pick_refresh_dashboard()` sums only supported measurements, and `cpu_unavailable` counts units without a usable reading; request and container measurements are separate test evidence.

`SELECT * FROM public.pick_refresh_dashboard();` reports bounded coverage totals, queue age and missed, stalled, unsupported or approaching-limit coverage. Its overdue total counts only ready work at or past its due time; future-deferred work is not overdue. Approaching-limit alerts when active league units reach the 32-unit path window. `public.record_pick_coverage_alerts()` runs from the minute dispatcher and from both pick coordinators, so paused or shed schedules still record absent daily coverage after the pick-slot work kind's own five-hour Eastern schedule and coverage alerts once per state; source and daily unsupported outcomes both alert, while pending unresolved gaps wait for recovery. Completed source scans publish only after every eligible league records priced or ineligible evidence at its current eligibility revision, and an eligibility change advances that revision and invalidates stored evidence. The existing worker pause and shed modes stop new pick work; stage commits and lease checks protect completed pages during recovery.

### Leases and retries

Work leases last five minutes; the live-ingestion lease lasts 90 seconds and renews every 60 seconds.
Lease loss stops writes, and each lease request must finish one second before the known expiry.
Failed work retries with backoff from one minute up to fifteen minutes, and the third failed attempt makes the item dead.
Value-source failures keep their own policy of four retries at 30-minute intervals.

### Load shedding

`get_scheduler_health()` returns the last measurement, recovery start, manual pause, and admin hint.
Check `checked_at` first; a stale timestamp means you cannot trust the state.

| State | Entry rule | Admission |
| --- | --- | --- |
| `normal` | Initial state, or ten continuous healthy minutes | Full schedule and four-worker cap |
| `shed` | Success below 80%, average above three seconds, or no health data | Essential kinds only, with slower live polling and waivers |
| `paused` | Success below 50%, or any startup timeout | Live totals each dispatch; other critical work every five minutes |

Essential kinds are live polling, score and stat sync, waivers, trades, invocation reconciliation, and live matchup refresh.
Automatic `paused` differs from the operator pause, which stops all dispatch.
A failed check, a missing sample, or a gap above 90 seconds resets recovery, and the watchdog cannot recover cron when the dispatcher cannot start at all.

### Diagnose a queue stall

1. Read `SELECT * FROM public.work_dashboard();` for due, running, failed, and dead work.
2. Note the age of the oldest due item and any expired leases.
3. Read `SELECT * FROM public.get_scheduler_health();` and check `checked_at`.
4. Read recent `cron.job_run_details` outcomes and current locks in `pg_locks`.
5. Capture the full error context, wait samples, and resource metrics before you assign a cause.

A cron startup timeout does not name the slow inner statement, and an empty failed transaction does not prove that no work ran.

### Screen refresh locks

A roster write locks the league, its season, its `private.screen_refresh_queue` row, then its `public.league_versions` row.
Dispatcher work takes the same order, and holds those locks until its turn ends.
A refresh or a hint leaves a league that a write holds for a later turn; a trade publication waits for it and is retried after a lock timeout.
The forecast step locks a league before that league's `private.forecast_refresh_requests` row, the order a roster write uses, and skips a league that a write holds.
A trade write shares the league lock with the dispatcher, and takes the other two rows in this order when it commits.
When the dispatcher keeps either row for more than 100 ms, the trade still saves, and the dispatcher's next turn publishes its locked assets.
After changing this order, run `npm run test:db:trade-write-contention`, `tests/db/drop-dispatcher-lock-order.sql`, `tests/db/trade-offer-dispatcher-locks.sql` and `tests/db/dispatcher-gives-way.sql` only against the local stack.

### Lock waits during live scoring

Service-role requests use `lock_timeout=250ms` and `statement_timeout=3s`, and live ingestion retries transient database failures up to four times per tick.
Run the contention test when you change identity writes, injury writes, or the career trigger:

```sh
PANCAKE_LIVE_LOCK_DB_TESTS=1 deno test --no-lock --allow-env --allow-read --allow-net=127.0.0.1 --allow-run=psql,supabase supabase/functions/live-poll/contention.test.ts
```

## Retention

The `retention-prune` item runs daily after 10:00 UTC and calls `private.run_retention()`.
Each deletion statement has its own bounded batch and skips locked rows; a failed table records a short error and the other tables continue.
`SELECT * FROM public.retention_dashboard();` lists every table with its size, rule, and last prune.
Cleanup keeps active work, required failure evidence, and the newest outcome per function.
Official game statistics, results, and league history have no automatic expiry.
Delete Storage files through the Storage API, because SQL metadata deletes orphan the blobs.

`screen-statistics` runs `private.refresh_screen_statistics()` daily at 10:15 UTC on its own connection; it skips fresh tables, and never-analyzed tables always require sampling.
To measure growth, capture `node scripts/db-health/index.mjs --output <file>` twice on the same server and fixture, then run `node scripts/db-health/index.mjs --compare <first> <second> <days>`; an accelerated replay must supply its actual simulated interval.

## Data sources

| Source | Supplies | Healthy when |
| --- | --- | --- |
| NBA CDN | Schedule, scoreboard, box scores, final stats, NBA IDs | Recent `sync_runs` success |
| ESPN public JSON | Names, teams, positions, jersey numbers, injuries, news, birthdates | Daily player sync succeeds |
| Sleeper (RotoWire) | Primary per-game projections | Success within eight days; 300 players covered in season |
| FantasyPros | Backup projections | All three types attempted within 48 hours |
| Hashtag Basketball | Rankings | Each view meets its row floor |
| NBA draft order | Draft picks | At least 50 verified picks |

`PLAYER_SYNC_SOURCE` defaults to `espn`; `sleeper` turns on the Sleeper player fallback.
Offseason FantasyPros skips and Sleeper coverage gaps are expected.

OneNumberHoops supplies trade values. Michael has written permission to collect and copy them.
The worker publishes at most one live sync per Eastern day and checks robots first.

### Recover a failed source

1. Read the latest failed `sync_runs` row and its error.
2. Compare worker and transport outcomes for `cron:` records.
3. Confirm the upstream shape with one read-only request.
4. Fix the parser, endpoint, or credentials in development.
5. Run `npm run check:source-recovery`, then `E2E_SOURCE_RECOVERY_VERIFIED=1 npm run e2e:source-health`.
6. Confirm a newer success with complete row counts.

The database waits 55 seconds for each function's answer, because pg_net sends no new request until the current batch ends.
A longer run can show a timeout until it finishes.
When a worker finished with success, that timeout is not stored in `edge_invocations.error_message`.

### Final stats and projections

Live polling rechecks today's and yesterday's completed games after thirty minutes.
The daily correction pass rereads NBA final boxes and writes through the normal stat writer.
Final snapshots keep the provider publication time, and the database skips older revisions; scores and stat lines commit together.
Final certification removes an absent inactive row only when it is an explicit DNP: `did_not_play=true`, zero minutes, explicit zeros for every numeric stat, and both double-double flags false.

`private.projection_sync_due_work` sets the Sleeper and FantasyPros windows in `America/Los_Angeles` time.
FantasyPros refreshes at 8:00 AM and Sleeper at 8:15 AM, away from the 8:00 AM jobs; both refresh again one hour before the first tipoff.
Sleeper runs only on dates inside a scoring week.
Pancake seasons use the ending year, and Sleeper seasons use the starting year.
A pull that matches under 70% of stored upcoming games updates rows but deletes nothing, then records `source_metadata.coverageGuard` and fails the run.
A Sleeper row must match a regular-season scheduled matchup by date, team, and opponent, and today and future rows must match the player's current team.
FantasyPros is ineligible when league scoring needs makes or attempts that it lacks.

### Player identity

Name matches alone cannot join established NBA identities.
A different non-null source ID is never overwritten, and ambiguous records stay as review items.
An ESPN or Sleeper ID must agree with its stored owner's normalized name, and an ambiguous import fails the sync and blocks roster cleanup.
A box player can join an ESPN identity when NBA ID matching fails, if that ESPN row has no NBA ID and no later conflicting team listing.
Provider IDs, known birthdates, and known experience must agree before a merge, and invalid or future birthdates never replace a saved birthdate.
Reviewed exceptions live in `supabase/functions/_shared/playerIdentityCorrections.md`.

An omitted player changes team only when a later stored box proves a different team and follows his latest ESPN placement or stored box for the old team.
A complete roster cycle needs ESPN and NBA to cover all 30 teams and at least 350 players each, and every listed source ID must resolve before the cycle records membership.
Two complete cycles at least 24 hours apart can clear a player absent from both sources.
Run `supabase/sql/player-data-audit.sql` to see missing source fields and pending absence holds.
[`isTaxiEligible`](../core/src/roster/eligibility.ts) owns taxi eligibility.

## Live scores

`GET /api/live/YYYY-MM-DD` in `api/live/[date].js` serves compact NBA game lines for today and yesterday, Eastern time.
NBA box scores come first. After an ESPN 403, the worker backs off for two minutes. It suppresses repeated scoreboard warnings, but per-game source logs can still show summary backoff.
Run `npm run generate:live-route` after changing the shared live sources to keep the web handler in sync.
Visible live screens poll every 20 seconds and add live deltas to the saved score. If a starter cannot be matched to a provider line, the matchup keeps its saved total while individually verified player lines remain visible.
The score breakdown labels the provider of the player stats. A matching scoreboard can advance the clock within the same period and score without changing the stat timestamp. An ESPN completion is pending until the NBA certifies the final.
Late schedule rows use the current clock to decide whether polling must start.
A snapshot over two minutes old shows saved scores in a stale state; stale mode rereads saved views every 20 seconds, and fresh public mode checks every ten minutes.

Postgres receives status changes, finals, corrections, and 30-minute recovery checkpoints. A versioned checkpoint records which players appeared in that box and which were on court. Home returns only the displayed lineups’ player IDs and expires court indicators after two minutes.
Start receipts lock lineups when a game starts early, before stat imports run.
Each game imports on its own, and a failure never advances a successful checkpoint.
A missing or stale shared snapshot cannot block due direct-provider recovery.

### Roll back live scores

| Action | Phones | Workers |
| --- | --- | --- |
| Revert the feature and merge | Vercel redeploys the database-backed client | Deploy the matching Edge code too |
| Unset Supabase `LIVE_SNAPSHOT_BASE_URL` | Stay in public mode; stale data falls back to saved scores | New invocations use 30-second database ingestion |
| Set Vercel `LIVE_SCORES_OFF=1` and redeploy | Route returns `mode: database`; phones switch on next poll | Workers using the route switch too |

```sh
supabase secrets unset LIVE_SNAPSHOT_BASE_URL --project-ref <project-ref>
```

Phones do not read worker secrets, so unsetting the secret alone does not move phones.
Capture the current settings before release, and restore the public origin to re-enable checkpoints.
A code revert does not undo migrations or hosted settings.

### Hosted settings and plan limits

The tested configuration uses `shared_buffers=32MB` and a PostgREST pool of two.
Set `shared_buffers` with `supabase postgres-config update --project-ref <project-ref> --config shared_buffers=32MB --experimental`, read back `pg_settings.setting` and `pending_restart`, then restart.
Keep the prior values for rollback.
The owner sets the PostgREST pool in the hosted dashboard; the CLI cannot set it.
On the Supabase free plan, database size and monthly transfer are the tightest limits.
Official history has no expiry, so choose a data policy or a larger plan before the database nears 500 MB.

## Matchup forecasts

The header reads one shared forecast per matchup and never computes odds during the screen load.
Pregame points come from `get_league_projection_rows`, and the source must be fresh for the game date.
Completed games never add projection points again.
Input changes mark affected forecasts stale, and a three-minute lease prevents overlapping work.
A scoring line, matchup total, lineup, roster or injury change requests a check for the affected matchup. Schedule changes, including tipoff and the final, use the bounded scan.
The dispatcher combines pending requests under one work key per minute, with up to ten claims per Edge invocation. It only sends a changed fingerprint to the worker; an expired but unchanged forecast can renew without another calculation.
Optimizer timestamps alone do not invalidate claims. If the input job missed a dispatcher minute, the next turn also checks up to 25 queued inputs. It starts no further checks after 100 ms or while a writer waits.
The clock alone changes the fingerprint at each quarter and each minute from the last two minutes of regulation through overtime. The next calculation after a scoring change uses the latest clock.
A finished matchup is due for its final forecast until seven days after its week ends, when retention removes its queue row.
A newer input revision rejects an older result, so stale work cannot publish.
Completion locks league and matchup rows before the forecast queue, the same order scoring uses.
Synthetic projections must remain labeled in any forecast evidence.

When a projection is missing, a live game uses its frozen value, then its daily projection, then the league's current-season average, then zero.
A pregame game uses the current-season average, then zero.
Expected points weight a Sleeper or internal projection 70% and the season average 30%. The odds spread comes from the two rosters' season averages and the days left, not from recent games.
Replay any change to those numbers with the [forecast audit](../scripts/backtest/forecasts/README.md) before shipping it.
Substituted games appear in `missingInputs`, and the header marks those totals with `~`.

When you change the shared forecast cache or its invalidation, run `npm run test:db:matchup-forecast-cache` only against the local stack.
When you change forecast concurrency or lease ordering, run `npm run test:db:matchup-forecast-concurrency` only against the local stack.
When you change the pregame season-average fallback, run `npm run test:db:matchup-forecast-season-average` only against the local stack.

## Roster actions

When you change a roster action policy or its triggers, run `npm run test:db:roster-action-matrix` only against the local stack; it checks every policy cell against the real triggers.
