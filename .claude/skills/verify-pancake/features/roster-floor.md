# Weekly roster floor

A league whose `private.league_roster_policies.weekly_roster_floor` is set runs one weekly job on the last day of its scheduled week.
The job first applies the legal Auto IR resolution to every team, then brings every team with fewer than the floor active players up to exactly the floor with the best remaining free agents.
IR and taxi do not count toward the floor. Teams at or above the floor are never touched.
No other league changes behavior.

## Sub-features

- `roster-floor-counts` fills teams at 14 and 15 to 16 and leaves teams at 16 and 17 alone.
- `roster-floor-order` shuffles every member weekly and awards one player per team per pass, skipping teams already at the floor.
- `roster-floor-pool` ranks unrostered, team-attached, uninjured free agents by current-season league-scored average.
- `roster-floor-waivers` waits for the week’s final waiver run and never re-awards a claimed player.
- `roster-floor-games` defers while an NBA game is in progress and never adds a player whose game has started.
- `roster-floor-ir` applies healthy IR returns before counting and leaves a full injured IR unchanged.
- `roster-floor-reservations` skips trade-reserved players and respects accepted-trade capacity.
- `roster-floor-schedule` enqueues and dispatches the job from the real schedule and retries a deferred week every 15 minutes.
- `roster-floor-retry` keeps an unfinished week pending until prerequisites clear, completing late or expiring it before the next week runs.
- `roster-floor-settlement` runs only after the week-end waiver run; a claim due that day blocks it, later claims and holds do not, and a completed week never refills.
- `roster-floor-revalidation` rechecks the player after locks and awards the next legal player after a scratch, claim or tipoff; a Postponed game is not live.
- `roster-policy-activation` keeps the policy inert until `private.activate_league_roster_policy(league_id)` sets both latches; no worker, migration, or scheduler activates it.
- `roster-floor-averages` defers while the average cache is uninitialized, mismatched or dirty, and rechecks readiness and its watermark after every award.
- `roster-floor-ir-transient` defers and rolls back the whole pass when a member’s IR return fails transiently.
- `roster-floor-atomic` rolls back the whole pass when a game starts mid-pass.
- `roster-floor-membership` drops departed members, appends joiners, and keeps surviving teams in stored order.
- `roster-floor-midnight` settles and runs the week from the database clock crossing league-local midnight.

## How to get to it (user POV)

- Roster → the team shows 16 active players after the week’s run.
- Activity → the roster transaction records each `fa_add`.
- Waivers → the claimed players are not re-awarded by the floor.

## Driving it with agent-browser

Preconditions:

- A fresh disposable stack launched from this branch.
- `node tools/verify/seed-roster-floor.mjs "$EVIDENCE" --count=14` has run.
- Read the involved player names and ids from the seeder’s JSON, not from the fixture.

- **Seed.** Run the seeder for one count. It sets and activates the fixture league’s floor policy, reshapes E2E Team 1 to the requested active count, fills the other teams to 16, creates six scored free agents, builds the averages cache, records the week’s settlement, and prints `activated`, `averagesReady`, `weekReady`, and `settled`. It fails unless all four are true. Re-running resets and reapplies the case.
- **Before.** Run `node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/roster-floor-before.json"`. Require E2E Team 1’s active count and the free agents’ `player_season_averages`.
- **Trigger.** Run `node tools/verify/trigger-roster-floor.mjs "$EVIDENCE"`. It posts to the local `process-waivers` Edge route with the run’s generated internal token and prints the week record, team counts, and before/after/delta counts. The token is never printed. It exits non-zero unless the week record is `completed` and the deltas match the seeded add count with no change in other leagues.
- **After.** Repeat the observation into `roster-floor-after.json`. Require E2E Team 1 at 16 active.
- **Roster screen.** Open Roster and require 16 active players. The added players use `acquired_via = 'roster_floor'`.
- **Repeat.** Run the trigger again; it now requires every delta at zero.
- **Widths.** Repeat the Roster check at 375×812.

## Expected results

| Count | Stored result | Visible result |
| --- | --- | --- |
| 14 | 16 active, two `fa_add` rows | Roster shows 16 |
| 15 | 16 active, one `fa_add` row | Roster shows 16 |
| 16 | 16 active, no add | Roster shows 16 |
| 17 | 17 active, no add | Roster shows 17 |

## Database recipes

Run these on the disposable stack before the visible journey:

- `npm run test:db:roster-floor` plus the `roster-floor-schedule`, `-settlement`, `-revalidation`, `-membership`, `-membership-concurrency`, and `-concurrency` recipes cover counts, order, pool, waivers, games, IR, reservations, schedule, settlement, revalidation, membership, and repeat runs.
- `npm run test:db:r4-floor-atomic` holds the second-ranked free agent’s lock, crosses an unrelated game’s start, and requires the deferred pass to commit no awards and the retry to keep round-robin order.
- `npm run test:db:r3-cases` includes the midnight case from the league clock.
- `npm run test:db:r5-cases` covers the averages gate, explicit activation, and the scoped pre-tipoff lease.
- `npm run test:db:r5-red` is the base-compatible red probe for the same findings.
- `npm run test:db:r5-ir-transient` holds a real player row past the service lock timeout and requires a deferred pass with no awards, then completion after the released retry.

## Gotchas

- The seeder is destructive to the fixture league; recreate the run before unrelated roster journeys.
- The seeder sets the fixture league’s `scoring_settings` to a standard object so refreshed averages are real and ranked; otherwise every average would be zero.
- The seeder refreshes `public.mv_player_season_averages` before `private.refresh_player_averages`, because the cache reads that materialized view.
- The floor only runs on the league-local `week_end` day after local midnight. The seeder sets the fixture league’s timezone to Pacific/Kiritimati so the run is due immediately.
- The seeder fills the other teams to 16 so only E2E Team 1 qualifies; otherwise the shuffled order can exhaust the pool first.
- The seeder deletes the fixture league’s week record and awards so a re-run starts a fresh week.
- The pool excludes no-stats, teamless, day-to-day, questionable and out players; the seeder’s free agents are healthy and scored.
- A live NBA game defers the run; the seeder does not create one.
