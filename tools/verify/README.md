# Pancake verification helpers

These helpers build and drive a disposable local Pancake PWA.
The full journey instructions live in [verify-pancake](../../.claude/skills/verify-pancake/SKILL.md).

## Commands

Use Node 22, Docker, the Supabase CLI, a PostgreSQL client, and the installed `agent-browser` CLI.
Install the repository’s existing dependencies before launch.

```sh
npm ci --ignore-scripts --no-audit --no-fund
tools/verify/launch.sh
```

Launch prints `READY`, its URL, the generated test-credential source, and its evidence directory.
Set `EVIDENCE` to that exact directory.
An optional launch argument chooses a new directory outside the repository.

```sh
EVIDENCE='/absolute/path/from/launch'
tools/verify/doctor.sh "$EVIDENCE"
tools/verify/browser.sh "$EVIDENCE" login
tools/verify/browser.sh "$EVIDENCE" snapshot -i
tools/verify/browser.sh "$EVIDENCE" screenshot "$EVIDENCE/home-390.png"
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/database-before.json"
node tools/verify/seed-auto-ir.mjs "$EVIDENCE" --case=open-slot
node tools/verify/trigger-lineup-optimizer.mjs "$EVIDENCE"
node tools/verify/seed-roster-floor.mjs "$EVIDENCE" --count=14
node tools/verify/trigger-roster-floor.mjs "$EVIDENCE"
tools/verify/browser.sh "$EVIDENCE" set viewport 375 812
tools/verify/cleanup.sh "$EVIDENCE"
test -s "$EVIDENCE/home-390.png"
```

Use the Chromium wrapper or WebKit controls for every browser action.
It supplies an isolated session and ignores personal browser profiles and saved authentication.
`login` types the generated credentials into the real form at 390×844.
It reports submission; require Home’s seeded team before declaring sign-in successful.
Pass a zero-based seed index after `login` to use another generated manager.
Other arguments pass directly to `agent-browser`.
`trade-grouping.mjs EVIDENCE --label=NAME --teams=2|3 --width=W --height=H [--details=1]` drives Propose Trade and Review in its own WebKit touch context, compares grouped routes with the stored draft, measures the builder's position through add, remove and reroute, and writes a receipt. It never sends a trade.
Use `node tools/verify/capture.mjs EVIDENCE FEATURE LABEL` to save a snapshot, screenshot, layout, and database observation together.

`seed-auto-ir.mjs EVIDENCE --case=NAME` reshapes E2E Team 1 into one Auto Lineup IR case and prints the involved players, counts, and expected moves or notices as JSON.
Cases are `open-slot`, `full-bench-swap`, `no-legal-swap`, `swap-available`, `swap-locked`, `uncertain`, `locked`, `taxi-ineligible`, `incumbent-exchange`, `incumbent-tie`, `incumbent-boundary-tie`, and `incumbent-unknown`.
It enables that member’s lineup optimizer and is idempotent per case.
`trigger-lineup-optimizer.mjs EVIDENCE [--date=YYYY-MM-DD] [--mode=daily|pre_tipoff] [--tipoff=ISO] [--candidate-injury=healthy|out]` posts to the run’s local Edge route with the generated internal token and prints the optimizer JSON plus the stored dispatch, member, transaction, lineup, and IR rows.
For an activated policy league it creates the league-scope dispatch and posts `leagueId`; otherwise it uses the shared scope.
The token is read from `functions.env` and never printed.
`seed-roster-floor.mjs EVIDENCE [--count=14|15|16|17] [--team=NAME]` sets the fixture league’s floor policy, reshapes the named team to the requested active count, fills the other teams to 16, and prints the involved players and counts as JSON.
`trigger-roster-floor.mjs EVIDENCE` posts to the run’s local `process-waivers` Edge route with the generated internal token and prints the week record, team counts, and the before/after/delta award, transaction, and roster counts for the fixture league and every league.
`seed-rookie-draft.mjs EVIDENCE` adds a two-manager offseason league with a full active roster, a full taxi, a traded third-round pick, one exercised and one unused swap, and undrafted, wrong-year, duplicate and missing-id decoys. It writes `rookie-draft-fixture.json`.
`rookie-draft-walk.mjs EVIDENCE` drives both managers through that draft at 390 and 1440 wide, with cancel, an out-of-turn request, a double tap, drops, Drop rookie, offline and reload. It writes screenshots and `walk.json` to the sibling `rookie-draft` folder and fails unless every board agrees.
`rookie-pick-timer.mjs EVIDENCE --label NAME` seeds the Official League by its fixed id under a new name and starts drafts through the season-boundary function. It covers the untouched two-week default, a saved shorter timer and Unlimited, each crossing the old one-minute deadline, then a manual two-week skip at its exact deadline, a protected existing draft with history, an unrelated league named OFFICIAL LEAGUE, an Official mock and an auction. It writes `rookie-pick-timer-NAME-receipt.json` with the source head and fails on any unmet check.
`rookie-pick-timer-ui.mjs EVIDENCE` captures setup, League Settings and the rooms at 375, 390 and 1440 wide in the sibling `rookie-pick-timer-ui` folder. It replaces earlier OFFICIAL LEAGUE lookalikes on the disposable stack, then writes `ui-receipt.json`.

## Isolation and evidence

Launch creates `~/Documents/pancake-verify-evidence/<run-id>/` by default.
It copies tracked sources into `work/`, excluding private environment files and key files.
It copies the current helper sources so uncommitted helper edits are included.
It links installed dependencies without copying personal configuration.
It compiles the core package inside the disposable copy and points that copy’s workspace package at the compiled result.
All compilation, generated seed files, database configuration, and logs stay in that directory.

The copied Supabase config receives a unique project ID and an unused port block.
The original config stays unchanged, including on failure.
Launch disables cron jobs in its own database before creating fixtures.
This prevents scheduled ingestion from calling external providers.
It starts the project’s Edge functions with generated local values.
It runs `npm run e2e:seed`, adds verification fixtures, and runs `npm run build:web:release`.
It then adds local news and statistics fixtures and stamps the complete export again. Doctor checks the export manifest.
The project’s static server serves that build on loopback.

`run.json` records source revision, ports, process identities, and cleanup completion.
`fixture.json` records safe fixture IDs, dates, and expected coverage.
`local-env.json`, `functions.env`, `stack.log`, and `work/tests/e2e-state.json` contain local secrets.
The parent directory is private. Do not share those files.
Share screenshots, snapshots, and filtered database observations instead.

Cleanup checks process start times before terminating recorded process groups.
It stops only the unique copied Supabase project and removes its database volume with `--no-backup`.
It closes only the recorded browser session.
It preserves the evidence directory, including setup failures and screenshot files.
Rerunning cleanup is supported; doctor rejects an already cleaned run.

## Fixture coverage

| Fixture | Setup |
| --- | --- |
| Managers | Existing seed creates ten confirmed local accounts |
| Current matchup | Current Eastern-time week, two populated teams |
| Roster | Fourteen active players, one IR player, and one taxi player per team |
| Lineup | Five initial starters; Player008 begins on the first manager’s bench |
| Taxi | Synthetic draft acquisition uses the database’s taxi authorization and eligibility checks |
| Waivers | One pending bid and unrostered players for new claims |
| Trades | One pending two-team offer |
| Auto Lineup IR | `seed-auto-ir.mjs` reshapes E2E Team 1 into one named IR case and enables its optimizer |
| Weekly roster floor | `seed-roster-floor.mjs` sets the fixture league’s floor policy and reshapes E2E Team 1 to one count |
| Drafts | Seeded auction and rookie draft; startup auction completes for season play |
| Rookie selection | `seed-rookie-draft.mjs` adds a two-manager league with traded picks, swaps, full rosters and class decoys |
| Past season | Completed season with two regular-season games, a final, standings, and expected history results |

Direct fixture writes only prepare test state.
Journey proof must use visible controls and read-only stored-state checks.

## Local setup limits

The verification run uses desktop Chromium with iPhone viewport dimensions.
It does not prove Safari, physical home-screen launch, keyboard safe areas, or push delivery.
The default run includes one release; update tests require a second verified local build at the same origin.
The extended seed supplies two statistics seasons, local news, and a third roster. Current-season playoffs need an additional fixture.

Node 22 must precede the Mac’s default Node on PATH.
On the implementation Mac, it is installed at `/Users/michaelchen/.nvm/versions/node/v22.23.2/bin`.
That path is a machine-specific prerequisite, not a portable helper assumption.
Docker Desktop is already running on that Mac; the helper does not start or reconfigure it.
The installed Supabase CLI provides local Docker images and status credentials.
The browser command uses the Mac’s installed agent-browser and browser binary.
The implementation run uses PostgreSQL client 14.21, Supabase CLI 2.114.0, and agent-browser 0.25.4.
These helpers do not need the newer psql commands used by the repository’s separate database test recipes.
The initial install uses `--ignore-scripts`; the helper builds the required core output explicitly.
No hosted credentials or production services are required.

## Focused checks

The repository’s selector currently reports these new helper files as unmapped.
Run only their covering checks during iteration.

```sh
node --test tools/verify/run.test.mjs
npx eslint tools/verify/*.mjs
node --check tools/verify/seed-auto-ir.mjs
node --check tools/verify/trigger-lineup-optimizer.mjs
sh -n tools/verify/launch.sh tools/verify/doctor.sh tools/verify/cleanup.sh tools/verify/browser.sh
```

The guard test includes hosted and lookalike endpoints that must fail.
The config test checks copied project identity and private ports.
The feature-map test checks the required areas and generator section shape.
The cleanup test covers late browser creation, repeated cleanup, surviving evidence, and a rejected doctor call after cleanup.
The selector suggests Vitest for the new `.test.mjs` filename, but this file uses Node’s test runner.
Use the explicit `node --test` command above.
Runtime acceptance requires launch, doctor, real login, Home day selection, Start-pin persistence, both viewport widths, and cleanup with surviving evidence.

## WebKit controls

Run `node tools/verify/run.mjs webkit "$EVIDENCE"` once, then use `node tools/verify/webkit.mjs "$EVIDENCE" COMMAND`.
Commands are `login [seed-index]`, `viewport WIDTH HEIGHT`, `snapshot`, `observe`, `capture LABEL`, `click TARGET`, `focus TARGET`, `scroll TARGET`, `fill TARGET`, `key KEY`, `open LOCAL-PATH`, and `back`.
TARGET is JSON with `role` and exact `name`, or `selector`; `fill` also requires `value`.
The browser uses a fresh private context and signs in through visible controls.
The run tracks its server process for cleanup.
Captures stay outside the checkout and survive cleanup.
Use WebKit at 1440×1000, 390×844, and 375×812 for `trade-player-stats`.
Fixture Node processes use fresh local HTTP connections to avoid stale forwarded sockets during seeding. The scoped preload preserves request headers and bodies and does not retry writes.
This is WebKit web evidence; physical iOS Safari and installed PWA lifecycle need separate device proof.

If the host uses an existing Docker Unix socket, pass it as `PANCAKE_VERIFY_DOCKER_HOST` for launch, doctor, and cleanup.
This explicit setting supplies Docker access without reading any private configuration.

`node tools/verify/run.mjs rebuild "$EVIDENCE"` refreshes app sources and the exported build after an edit.
It retains this run's database, configuration, and recorded services.
It stamps the current source revision, reapplies idempotent enrichment, and runs doctor before and after the build.
Restart only this run's WebKit control with `node tools/verify/run.mjs webkit "$EVIDENCE"`, then rerun the journey.

The `dynasty-pick-calendar-years` journey uses `pick-years.mjs EVIDENCE prepare FILTERED_BEFORE`, then `apply`, `rollback REVIEWED_SQL`, `check` and `drive after`.
Its fixture helper recreates only sanitized pick identities with synthetic users.
The before-snapshot and reverse SQL remain external evidence inputs, never repository fixtures or credentials.
The League feature map specifies exact prerequisites, proof files and fresh-install versus ordered-upgrade behavior.
