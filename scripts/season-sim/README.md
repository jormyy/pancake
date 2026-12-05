# Historical season simulator

This harness drives local production gates, Edge handlers, and authenticated manager actions.
Generated reports distinguish completed checks from missing coverage; a diagnostic run cannot establish full acceptance.
The [simulator contract](../../docs/verification.md#historical-replay-acceptance) defines source classes, replay modes, acceptance, and the limits of resumed runs.

## Configuration

Source the task environment on the mini before every command and run from the `repo` child of the configured root; keep fixtures, state, snapshots, and evidence outside that child.
Defaults and assigned blocks live in `scripts/season-sim/common.mjs`.
Only loopback HTTP and PostgreSQL targets in the configured block pass the guards; the production project reference always fails.
The installer changes configuration only inside the mini copy, disables cron launch before applying migrations, and saves the installed cron catalog before unscheduling jobs.
Local credentials come only from the configured stack's `supabase status -o env`.
Real opening recovery uses a guarded `next-season-start` snapshot and preserves completed preseason work; keep failed feature exports and their source receipt before revalidating the repaired opening state.

## Database audit window

The window maps existing historical same-team boxes and play-by-play onto the restored backup's current-season calendar.
Every mapped player line is labeled `SYNTHETIC`.
The source manifest and each target-to-template mapping stay in the window receipt.

```sh
export SEASON_SIM_YEAR=2027
node scripts/season-sim/database-window.mjs --prepare 2026-10-29
export SEASON_SIM_FIXTURES="$SEASON_SIM_ROOT/window-fixtures"
export SEASON_SIM_DATABASE_WINDOW="$SEASON_SIM_ROOT/database-window.json"
node scripts/season-sim/database-window.mjs --run
```

Preparation refuses dates that already contain player stats.
The runner fixes the workload at two days within one season and uses the existing dispatcher, timers, handlers, score oracles, waiver scenarios, trades, and Realtime checks without skipping cadence ticks.
It permits an absent next-season fixture but refuses any attempt to serve that missing season.
Results appear in evidence/database-window-result.json only after both days pass, and native database clocks are restored on exit.

## Fixture collection

```sh
. ~/pancake-t_4ba51e0d/env.sh
cd "$TASK/lanes/sim/repo"
node scripts/season-sim/index.mjs --collect
node scripts/season-sim/index.mjs --collect-next
node scripts/season-sim/index.mjs --prepare-next
```

Collection pins public NBA CDN and ESPN responses by SHA-256.
`--collect-next` refuses a published schedule outside 2026–27.
`--prepare-next` maps historical same-team boxes and play-by-play into the first two fantasy weeks.
The published schedule is REAL-RAW; every mapped final box and live snapshot is SYNTHETIC.
The next-season mapping records each template, target game, time shift, and schedule hash.
No next-season box score is downloaded.
Known source limits stay pinned in `known-discrepancies.json` and `known-identities.json`.

## Replay

Preserve failed evidence before clearing the local test database.
Run fleet admission before starting a stack or replay.

```sh
node --input-type=module -e 'import { setupStack } from "./scripts/season-sim/local-stack.mjs"; await setupStack()'
node scripts/season-sim/index.mjs --replay --late-season --days 1
node scripts/season-sim/index.mjs --replay
node scripts/season-sim/report.mjs
```

The replay derives cron expectations from the ordered migrations and calls every scheduled business wake, pausing business time during I/O and waking worker timers at their business deadlines.
Direct stat or score dispatch fails while the production-only guard is active; standalone legacy fault diagnostics remain outside acceptance coverage.

The score read follows `lib/scoring.ts`; the private Realtime probe follows `hooks/use-matchup-data.ts`.
The independent score oracle uses stored player stat rows and locked starters.
Weekly checks require every expected matchup and member standing.
Playoff ties use higher maximum possible points, then home.
Rookie drafts default to linear order from prior standings: worse records pick first, ties use higher points per game, then the stored seed.
Saved snake drafts retain their chosen order, and traded picks keep their original slot and current owner.

## Segments

Snapshots contain a data dump, paused clock, driver cursor, fixture manifest hash, and local synthetic sessions.
Treat snapshots as private local test artifacts.
The restore path checks both dump and fixture hashes and writes only to the configured local stack.

```sh
SEASON_SIM_ROOT="$TASK/lanes/live" \
SEASON_SIM_PROJECT=pt4balive SEASON_SIM_PORT_PREFIX=573 \
node scripts/season-sim/index.mjs --segment live-week \
  --after-restore-sql /absolute/path/to/mutant.sql
```

| Segment | Intended coverage |
| --- | --- |
| `live-week` | Live scores, client subscription, finals |
| `pre-deadline` | Pending offer, blocked proposal and acceptance |
| `pre-playoffs` | Automatic seeding and bracket creation |
| `pre-rollover` | Champion, grace, rollover |
| `pre-draft` | Rookie order, traded owner, expiry |
| `next-season-start` | Skipped week 1, eligible weeks 2–3, DST, retained history |
| `waiver-week` | FAAB claims, roster failure, priority, budgets and add counts |

Run each selected segment without a mutation before using it as an oracle.
An unmeasured segment cannot establish mutation coverage.

## Validation and limits

```sh
node --test scripts/season-sim/*.test.mjs
npm run typecheck:e2e
```

The generated report records acceptance gaps explicitly.
Full acceptance requires a fresh committed-source replay with all required areas measured.
Ranking and projection inputs are outside the collected historical fixture set; their failed dispatches stay recorded as ancillary input gaps, and the report does not claim their output quality.
The driver probes every internal live-work read, worker completion, and live gate, and the report checks its time budget against measured execution time.
Earlier reports do not prove the current source passes.

## Cleanup

Restore native clocks before stopping only the configured project.

```sh
node --input-type=module -e 'import {readFile} from "node:fs/promises"; import {sql} from "./scripts/season-sim/local-stack.mjs"; const s=await readFile("scripts/season-sim/restore-clock.sql","utf8"); await sql(s.slice(s.indexOf("BEGIN;")))'
supabase-go stop --project-id "${SEASON_SIM_PROJECT:-pt4basim}"
```

## Mutation overlay order

The CLI restores data, starts the runtime, and then applies `--after-restore-sql`.
It compares application function fingerprints before and after the data restore and runtime startup; the overlay hash and resulting function fingerprint appear in the segment proof.
The data dump never supplies application DDL.
A baseline must pass before a mutation verdict counts.

## Source evidence

Build application code from the supplied integration archive.
Exclude `.env*`, `.git`, `node_modules`, `dist`, and `.expo` during source copies.
Place its commit, archive SHA-256, and archive harness hash in the lane's application-source file.
Each new driver records the current harness file hashes before business actions.
A working overlay is not a committed-source full replay.

The maximum-score oracle rebuilds roster eligibility from acquisition, drop, IR, and taxi transactions at game tipoff, including past bench players whose later drop removed their lineup rows.
`retained-check.mjs --date YYYY-MM-DD` checks retained finals, scores, standings, and delivery coverage without dispatching maintenance or changing application outcomes.

## Taxi acquisitions and legality

Every league uses the rookie-or-fewer-than-65-career-games rule; the simulator never changes it through league settings.
Week two adds an eligible veteran straight into taxi while the active roster stays full, then a genuine drop creates a taxi claim for another full team.
The production waiver worker must place that claim into taxi; the scenario drops the awarded player after verification to preserve later scoring inputs.
Both acquisitions update the independent weekly add and priority expectations.

At each day's end, the simulator checks current experience and career games for every taxi player.
An ineligible taxi player requires an authenticated acquisition refusal for that owner.
A non-rookie needs a known career count to enter taxi, and an unknown count never makes an existing taxi player illegal.
The refusal must name the illegal players and use the matching roster error code; IR and active roster problems can take precedence when those also exist.

## Official historical profile

Set `SEASON_SIM_PROFILE` to an absolute JSON file produced by `officialProfile`, keep it outside the checkout, and pin the two configuration snapshot hashes and an explicit action seed.
Set `SEASON_SIM_YEAR=2025` and `SEASON_SIM_MODE=two-season`; the usual fresh launcher then selects the official driver.
The profile recreates the historical managers, auction awards, roster places, and saved scoring rules; missing double-double and triple-double rules normalize to zero, and historical broad positions do not imply finer eligibility.

The driver derives periods from the retained schedule under the current calendar rule and saves the pre-playoff checkpoint on February 10, 2025, continuing through November 3, 2025.
Daily eligibility snapshots precede tipoff, and historical maximum checks use those retained snapshots.

The official replay, summary, and final-run reports distinguish bounded completion from full acceptance; missing gates and browser, load, or app-update evidence prevent it.
Forecast weeks 10, 13, and 16 form the calibration holdout; week 17 and playoffs form the final holdout, and missing probabilities count as cold coverage, never as successful predictions.

Start the official replay late without a saved checkpoint:

```sh
node scripts/season-sim/fresh-run.mjs --source-sha "$SEASON_SIM_SOURCE_SHA" --start 2025-02-10
```

Keep the official profile and two-season environment settings above.
The start date can fall within a week and must fall between October 22, 2024, and April 13, 2025; do not combine `--start` with either bounded launcher check flag.
The replay skips profile-skipped and pre-start weeks, runs through November 3, 2025, and omits the pre-playoff snapshot when the start falls on or after February 10; earlier windows read `not measured: late start`.
`lateStart.passed` records acceptance with `fullAcceptance` false, and every remaining check must pass with completed dates, zero invariant failures, and no runtime or cleanup failures.

Check the late-start rules without starting the replay:

```sh
node --test scripts/season-sim/launcher-check.test.mjs scripts/season-sim/official-replay.test.mjs scripts/season-sim/official-report.test.mjs
```

The official cursor state retains private manager sessions and completed evidence for recovery.
A snapshot restore must preserve its profile hash, fixture hashes, and database state.
After an infrastructure interruption, resume at the saved current clock without rewinding retained database results, and keep interrupted-run receipts distinct from uninterrupted fresh-run evidence.

### Official replay clock compression

The official driver uses PBP-derived live checkpoints and the installed cron catalog, keeping pre-tipoff, first-live, period, final, and unchanged-final retries while every worker keeps its real timer boundaries.
Other live polling intervals are omitted because the corpus has no archived 30-second provider responses; the work queue keeps every production minute and worker deadline.
Unknown cron commands keep their installed cadence.

The report stores source hashes and checkpoint, queue, job, and omitted-gate counts.
Set `SEASON_SIM_STRICT_TICKS=1` to retain every installed cron tick; a short compressed diagnostic does not certify the full date range, transaction lifecycle, or performance budget.
