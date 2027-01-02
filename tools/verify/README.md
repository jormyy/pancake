# Pancake verification helpers

These helpers build and drive a disposable local Pancake PWA.
The full journey instructions live in [verify-pancake](../../.claude/skills/verify-pancake/SKILL.md).

## Commands

Use Node 26, Docker, Supabase CLI 2.122 or newer, a PostgreSQL client, Google Chrome, and the installed `agent-browser` CLI.

```sh
npm ci --ignore-scripts --no-audit --no-fund
tools/verify/launch.sh
```

Launch prints `READY`, its URL, the generated test-credential source, and its evidence directory.
Set `EVIDENCE` to that exact directory; an optional argument chooses a new directory outside the repository.

```sh
EVIDENCE='/absolute/path/from/launch'
tools/verify/doctor.sh "$EVIDENCE"
node tools/verify/cached-return.mjs "$EVIDENCE"
tools/verify/browser.sh "$EVIDENCE" login
tools/verify/browser.sh "$EVIDENCE" snapshot -i
tools/verify/browser.sh "$EVIDENCE" screenshot "$EVIDENCE/home-390.png"
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/database-before.json"
node tools/verify/trigger-lineup-optimizer.mjs "$EVIDENCE" --mode=pre_tipoff
tools/verify/browser.sh "$EVIDENCE" set viewport 375 812
tools/verify/cleanup.sh "$EVIDENCE"
```

Desktop Web Push proof uses the real local event and two seeded users. Launch now generates a fresh P-256 VAPID pair into the private `functions.env` in that evidence directory. Run the journey while the stack is live:

```sh
node tools/verify/push.mjs "$EVIDENCE"
cat "$EVIDENCE/push-receipt.json"
tools/verify/cleanup.sh "$EVIDENCE"
```

`push.mjs` starts Google Chrome with two new throwaway profiles, signs in through the app, opts in one seeded user through Notification settings, and has the other seeded user accept a real pending trade through the visible Accept controls. It closes Pancake tabs before draining the event, then checks the displayed service-worker notification and stored outbox delivery. The first pass turns push off through the UI afterward so the next pass can use the other seed as a clean control. The receipt's `passes` array retains both runs and contains only push service hosts, notification titles, and pass/fail counts; it never contains a subscription endpoint, VAPID material, or login credentials. It stops and removes only the Chrome profiles it started. Run it twice on a stack to repeat the proof.

This proves desktop Chrome Web Push. iOS simulators on this Mac cannot complete Home Screen Web Push: iOS 27.2 terminates `webpushd` at launch with a launch-constraint violation, and iOS 26.5 rejects the web clip origin for missing permissions, including over trusted HTTPS. iPhone delivery requires a physical iPhone with Pancake installed on the Home Screen.

The iPhone-sized WebKit push setting journey uses the same live stack:

```sh
node tools/verify/webkit-push.mjs "$EVIDENCE"
cat "$EVIDENCE/webkit-push-receipt.json"
tools/verify/cleanup.sh "$EVIDENCE"
```

`webkit-push.mjs` drives Playwright WebKit at 390×844 with an iPhone user agent and standalone Home Screen display mode. WebKit has no push service, so it emulates only the surfaces WebKit lacks: the standalone display mode, Notification permission answers, and PushManager subscription objects with their keys and their persistence across reloads. The app UI, API calls, database rows, sign-in, sign-out, and account switch are real. The receipt's `emulated` and `real` lists state that boundary, and its `limits` field says it is not iOS delivery. It requires consent to a browser-held, server-confirmed On state, On after reload, silent re-registration after a deliberate database loss, a next step with no On for denied/dismissed/registration-failure/not-installed states, a second device that stays enrolled after the first turns off, an account switch that leaves no row on the previous account, and an expired-session replacement that drops the previous account's browser subscription without inheriting its opt-in (its server row is left for the sender to prune on rejection). Receipts contain push service hosts, counts, and booleans only, never subscription endpoints or keys. The receipt's `screenshots` lists the five 390×844 state images saved beside it: `webkit-push-confirmed-on.png`, `webkit-push-denied.png`, `webkit-push-dismissed.png`, `webkit-push-registration-failure.png`, and `webkit-push-not-installed.png`.

Use the Chromium wrapper or WebKit controls for every browser action.
They supply an isolated session and ignore personal browser profiles and saved authentication.
`login` types the generated credentials into the real form at 390×844.
It reports submission only; require Home's seeded team before declaring sign-in successful.
Pass a zero-based seed index after `login` to use another generated manager.

`trade-grouping.mjs` drives Propose Trade and Review in its own WebKit touch context, compares grouped routes with the stored draft, and never sends a trade.
`capture.mjs` saves a snapshot, screenshot, layout, and database observation together.
The seeding and trigger helpers (`tools/verify/seed-auto-ir.mjs`, `tools/verify/trigger-lineup-optimizer.mjs`, `tools/verify/seed-roster-floor.mjs`, `tools/verify/trigger-roster-floor.mjs`, `tools/verify/seed-compare.mjs`, `tools/verify/seed-activity-moves.mjs`, the rookie-draft helpers, and `tools/verify/pick-years.mjs`) validate cases, counts, and flag combinations; their assertion messages list accepted values.

## Isolation and evidence

Launch creates `~/Documents/pancake-verify-evidence/<run-id>/` by default.
All compilation, generated seed files, database configuration, and logs stay there.
Launch copies the installed root and workspace dependencies, preserving npm’s relative links so Vite resolves the local workspace packages inside the copy.
It does not install packages again. Allow space for a second dependency tree on filesystems without copy-on-write support.
The copy gets a unique project ID and unused ports; the original config stays unchanged, including on failure.
Cron is disabled in the copy before fixtures so scheduled ingestion cannot call external providers.

The generated local-env.json, functions.env, stack.log, and copied tests state file contain local secrets.
The parent directory is private: share screenshots, snapshots, and filtered database observations instead.

Cleanup checks process start times before stopping recorded process groups and only the unique copied project.
It removes the copied dependency trees, preserves the evidence directory including setup failures, and can be rerun; doctor rejects an already cleaned run.

## Fixture coverage

Direct fixture writes only prepare test state.
Journey proof must use visible controls and read-only stored-state checks.
The run's fixture.json records the prepared IDs, dates, and expected coverage.

## Local setup limits

The run uses desktop Chromium with iPhone viewport dimensions.
It does not prove Safari, physical home-screen launch, keyboard safe areas, or push delivery.
Update tests need a second verified local build at the same origin.
The extended seed supplies two statistics seasons, local news, and a third roster; current-season playoffs need an additional fixture.

Docker Desktop must already be running; the helper does not start or reconfigure it.
No hosted credentials or production services are required.

## Focused checks

```sh
node --test tools/verify/*.test.mjs
npx eslint tools/verify/*.mjs
sh -n tools/verify/launch.sh tools/verify/doctor.sh tools/verify/cleanup.sh tools/verify/browser.sh
```

Runtime acceptance requires launch, doctor, real login, Home day selection, Start-pin persistence, both viewport widths, and cleanup with surviving evidence.

## WebKit controls

Run `node tools/verify/run.mjs webkit "$EVIDENCE"` once, then use `node tools/verify/webkit.mjs "$EVIDENCE" COMMAND`.
TARGET is JSON with `role` and exact `name`, or `selector`; `fill` also requires `value`.
Use WebKit at 1440×1000, 390×844, and 375×812 for `trade-player-stats`.
This is WebKit web evidence; physical iOS Safari and installed PWA lifecycle need separate device proof.

If the host uses an existing Docker Unix socket, pass it as `PANCAKE_VERIFY_DOCKER_HOST`.
`node tools/verify/run.mjs rebuild "$EVIDENCE"` refreshes app sources and the exported build after an edit while keeping the run's database and services; restart that run's WebKit control before rerunning the journey.

The `dynasty-pick-calendar-years` journey uses `pick-years.mjs EVIDENCE prepare FILTERED_BEFORE`, then `apply`, `rollback REVIEWED_SQL`, `check` and `drive after`.
The before-snapshot and reverse SQL stay external evidence inputs, never repository fixtures or credentials.
