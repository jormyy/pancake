# Postseason mutations

Use an assigned isolated Mac mini checkout and its task environment.
Fixtures are synthetic unless their recipe declares pinned historical inputs.

## Setup

```sh
node scripts/mutation/post/setup.mjs
```

Setup applies migrations with cron disabled, serves the real Edge functions, and checks unauthenticated rejection before reporting readiness.
Only the assigned stack's CLI status supplies local keys.

## Mutation run

```sh
python3 scripts/mutation/post/build-catalog.py
node scripts/mutation/post/run.mjs --baseline
node scripts/mutation/post/run.mjs
node scripts/mutation/post/run.mjs picks
node scripts/mutation/post/run.mjs rookie-draft-11
```

Set `POST_EVIDENCE` to a new directory outside the repository and inside the admitted lane root for each run.
SQL mutations replace deployed definitions; TypeScript mutations change the imported boundary module in the isolated copy.
Each TypeScript oracle starts a new Deno process.
The runner restores each definition and file and checks its SHA-256.
A restore failure stops the batch.
Migration files remain unchanged.

## Direct checks

```sh
node scripts/mutation/post/check.mjs tests/db/work-queue-schedules.sql
node scripts/mutation/post/check.mjs tests/db/rollover-year-gap.sql
node scripts/mutation/post/check.mjs tests/db/picks-lifecycle.sql
node scripts/mutation/post/check.mjs tests/db/deadline-locks.sql
node scripts/mutation/post/check.mjs supabase/tests/db/rookie-backstop.ts
```

Run focused recipes while iterating; leave the full chain to integration verification.

## Reports

```sh
node scripts/mutation/post/report.mjs /absolute/path/to/evidence
```

The report reads `round1/results.jsonl` for the original checks and any later JSONL paths for later verdicts.
It verifies catalog coverage, row schemas, source locations, and restoration evidence, then writes `results.jsonl`, `scores.md`, and `survivors.md` outside the repository.
Every non-zero oracle exit counts as a kill, including compile or type errors; only exit 124 is a timeout.
The [simulator](../../../docs/verification.md#historical-replay-acceptance) owns full-season and restored-segment checks.

## Regression areas

| Area | Contract |
| --- | --- |
| Rookie startup | Opening-night backstop, paused drafts, and active-roster resolution |
| Skipped first week | Authenticated settings, stable playoff start, next-season reset, and retained champion |
| Stale boundary | Refresh due leagues from persisted stats, retry once, and retain correction grace |
| Picks | Ownership, used and retired assets, traded picks, and reset rules |
| Calendar | Complete source declaration, opening date, merged All-Star weeks, and Cup exclusions |
| Unavailable games | Retained unknown-date markers, explicit resumption, and partial snapshot protection |

Trading stays open in offseason, drafting, active, and playoffs.
Setup and the startup auction close trading.
New offers and acceptance still require a legal roster and an open deadline.
Unused or retired picks cannot enter offers.
[`isTaxiEligible`](../../../core/src/roster/eligibility.ts) defines taxi eligibility, and `tests/db/roster-lifecycle-oracle.sql` checks the roster invariants.

A stale boundary refresh uses persisted stats and retries the guarded transition once.
Failed or incomplete refreshes remain errors.
Changed results still wait for the correction grace period.
Current certificates and repeated daily runs must not cause extra scoring.

Calendar checks require complete snapshots before inferring missing games.
A new calendar can merge a qualifying All-Star gap.
Existing calendars retain saved numbering unless a reviewed migration changes it.
Partial snapshots do not cancel unseen games or rewrite finalized history.

The [verification guide](../../../docs/verification.md) supplies ordinary database setup.
