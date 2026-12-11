---
name: verify-pancake
description: Verify Pancake’s real web PWA with an isolated local database, seeded users, iPhone-sized browser journeys, screenshots, and stored-state evidence.
---

# Verify Pancake

Prove the requested behavior through the real UI and confirm its stored result.
Read [the feature map](features/README.md) before choosing journeys.
Complete every entry point a journey names, or report the unmet precondition.

## Launch

Prerequisites and helper commands: [helper reference](../../../tools/verify/README.md).

```sh
tools/verify/launch.sh
```

Pass a new absolute evidence directory outside the checkout, or use the printed default.
Copy the printed path into `EVIDENCE`:

```sh
EVIDENCE='/absolute/path/printed/by/launch'
BROWSER() { tools/verify/browser.sh "$EVIDENCE" "$@"; }
tools/verify/doctor.sh "$EVIDENCE"
tools/verify/browser.sh "$EVIDENCE" login
tools/verify/browser.sh "$EVIDENCE" snapshot -i
```

Wait for `READY`, then require Home to show the seeded team.
`READY` proves stack, fixtures, build, and read-only health; the UI login proves authentication in the exported app.
Login reads the generated test-credential source and types into the real sign-in form.
Never inject sessions, replace app requests, or use saved user profiles.
Never point a journey at hosted data, a production build, or the user's browsers.

## Doctor

Run `tools/verify/doctor.sh "$EVIDENCE"` whenever the UI looks wrong.
It is read-only and cannot substitute for visible sign-in or a feature journey.
Read that run's logs; never borrow another run's stack.

## Drive

```sh
tools/verify/browser.sh "$EVIDENCE" set viewport 390 844
tools/verify/browser.sh "$EVIDENCE" snapshot -i
tools/verify/browser.sh "$EVIDENCE" click '[aria-label="Open E2E Player001"]'
tools/verify/browser.sh "$EVIDENCE" find role button click --name 'Move E2E Player001 in lineup' --exact
```

The wrapper supplies a unique session and private headless configuration.
Use fresh snapshot references after each navigation or state change.
Use `eval` only to observe rendered state, geometry, or browser capabilities; never mutate through `eval`, database writes, or hidden endpoints and call it journey proof.
Read fixture IDs and dates from `fixture.json`.
Repeat journeys at 375×812 with separate screenshots; check document overflow and inspect every screenshot.
Chromium at iPhone size does not prove iOS Safari or home-screen standalone behavior.
Report physical installation, safe areas, keyboard, push, and standalone lifecycle as unverified until tested on a device. A task-owned iOS Simulator with Pancake added to its Home Screen (`features/pwa.md`, Standalone simulator) proves installed standalone UI and the keyboard. It does not prove physical safe areas or push.

## Desktop Web Push

Launch creates a per-run P-256 VAPID key pair and stores it in the private `functions.env` under the evidence directory. Use two disposable Chrome profiles and run:

```sh
node tools/verify/push.mjs "$EVIDENCE"
cat "$EVIDENCE/push-receipt.json"
```

The command signs in through Profile → Notification settings and selects **Turn on** for the opted-in seeded user. The other seeded user accepts that user's pending trade through the visible trade controls. It closes every Pancake app tab before the local `process-trades` event is drained, while a manifest resource tab keeps the browser origin permission available. It requires the opted-in service worker to show the Pancake notification, a stored subscription, and delivered web outbox rows. The control user is granted browser permission but never selects **Turn on**; the receipt requires no control subscription and zero displayed notifications. The first pass turns the opted-in user back off through the UI after recording proof, so the second run can use the other seeded user as the opted-in user and retain a true no-subscription control. The receipt's `passes` array retains both runs and records only push service hosts, never subscription endpoints; it contains no keys or credentials. Chrome profiles and processes started by the command are removed when it exits.

Run this journey twice on the same live stack to check repeat delivery, then clean up the stack. iOS simulators on this Mac cannot complete Home Screen Web Push: iOS 27.2 terminates `webpushd` at launch with a launch-constraint violation, and iOS 26.5 rejects the web clip origin for missing permissions, including over trusted HTTPS. iPhone delivery needs a physical iPhone with Pancake installed on the Home Screen.

## iPhone-sized WebKit push setting

WebKit has no push service, so this journey emulates only the browser surfaces WebKit lacks. Every API call, database row, sign-in, and visible control stays real:

```sh
node tools/verify/webkit-push.mjs "$EVIDENCE"
cat "$EVIDENCE/webkit-push-receipt.json"
```

It drives Playwright WebKit at 390×844 with an iPhone user agent and standalone display mode. The emulated parts are the Home Screen display mode, Notification permission answers, and PushManager subscription objects with their keys and their persistence across reloads. The receipt labels those parts and their limits. The journey requires: **Turn on** reaches consent and a browser-held, server-confirmed On state; a reload stays On; a deliberate database loss re-registers silently; denied, dismissed, registration-failure, and iPhone-browser-tab states each show their next step and never On; a second device stays enrolled after the first turns off; sign-out detaches the server registration and the next account starts off before its own **Turn on**; replacing an expired session on the same device drops the previous account's browser subscription without passing its opt-in to the next account, which still starts off. The receipt records only push service hosts, counts, and booleans, never subscription endpoints or keys.

The receipt's `screenshots` names five 390×844 images saved beside it: `webkit-push-confirmed-on.png`, `webkit-push-denied.png`, `webkit-push-dismissed.png`, `webkit-push-registration-failure.png`, and `webkit-push-not-installed.png`.

This proves the WebKit journey and honest setting, not iOS delivery. Desktop Chrome delivery is proved by `push.mjs`; physically installed iPhone delivery still needs a real iPhone.

## Evidence

Capture the UI before the action, the action’s selected state, and the final visible result.
Name snapshots and screenshots with the feature ID and viewport.
Keep private environment values out of screenshots and reports.

```sh
tools/verify/browser.sh "$EVIDENCE" snapshot > "$EVIDENCE/home-390.txt"
tools/verify/browser.sh "$EVIDENCE" screenshot "$EVIDENCE/home-390.png"
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/database-before.json"
```

After a mutation, observe again into `database-after.json`.
For Start, require a `lineup_player_pins` row with `pin=start` and a matching starter in `weekly_lineups`, then confirm persistence through the UI.
An accepted click, toast, or screenshot alone does not prove persistence.
Never report a missing fixture, skipped entry point, or broken journey as a pass.

## Cleanup

```sh
tools/verify/cleanup.sh "$EVIDENCE"
test -s "$EVIDENCE/home-390.png"
test -s "$EVIDENCE/database-after.json"
agent-browser session list
```

Cleanup closes only this run’s browser and stack, without backup.
Evidence survives, including failed-run logs; launch cleans up after setup failure.
After interruption, clean up before restarting.
Do not delete other stacks, volumes, profiles, or sessions.

## Helpers

[Helper reference](../../../tools/verify/README.md) covers commands, flags, isolation, and setup limits.
`launch.sh` creates the instance; `doctor.sh` checks it; `browser.sh` drives Chromium; `observe.mjs` reads stored state; `cleanup.sh` removes runtime resources.

## WebKit

Use WebKit when Chromium cannot show the behavior.
Mobile login creates a touch context below 960px; desktop uses mouse.
Run `viewport 1440 1000` before `login` for desktop; `observe` reports `inputMode: mouse`.
Login keeps the current viewport.
This path proves WebKit, not physical iOS Safari or an installed PWA.

```sh
node tools/verify/run.mjs webkit "$EVIDENCE"
node tools/verify/webkit.mjs "$EVIDENCE" login 0
node tools/verify/webkit.mjs "$EVIDENCE" viewport 390 844
node tools/verify/webkit.mjs "$EVIDENCE" observe
node tools/verify/webkit.mjs "$EVIDENCE" capture trade-player-stats-390
```

Start WebKit once per run; if startup fails, inspect `webkit.log`.
`click` takes an exact role/name or a CSS selector; `fill` takes a JSON target and value; `key` takes a Playwright key name.
`back` is browser Back; exercise the visible Back control in player pages too.
Repeat the full journey at 375×812 and 1440×1000.
The run records the WebKit process; cleanup stops it and keeps captures.

An admitted remote host may use an existing local Docker socket: set `PANCAKE_VERIFY_DOCKER_HOST=unix:///absolute/path/docker.sock` on launch, doctor, and cleanup.
Only a Unix socket is accepted.
Keep the source copy and evidence on that host; copy public proof files back after cleanup.

After a source edit, run `node tools/verify/run.mjs rebuild "$EVIDENCE"`.
Rebuild starts with doctor, keeps the database, and refuses a stack missing a checkout migration.
A build that stopped after export fails with `Release manifest does not match the complete export`; read `enrich.log`, fix, relaunch.
Enrichment asserts exact Trade History counts, so remove seasons a journey added before rebuilding.
Run `node tools/verify/run.mjs trade-player-stats "$EVIDENCE"` for the full matrix; its log stays with the evidence.


## Trade roster holds

Seed each case with `node tools/verify/seed-trade-roster-holds.mjs "$EVIDENCE" --case=<case>`.
Cases are `three-team`, `overlapping`, `waiver-before-hold`, and `free-agent-pool`.
Read ids from the seeder JSON.
Run `npm run test:db:trade-roster-holds` and `npm run test:db:trade-roster-holds-concurrency` first.
When the change touches acceptance, holds, roster capacity, or waiver claims, also run `npm run check:formal:trade-roster-holds` and `npm run test:db:trade-hold-model-replay`, as [formal-trade-roster-holds](../../../tools/formal/trade-roster-holds/README.md) describes.
Journeys: [Trades](features/trades.md) and [Players and Waivers](features/players-waivers.md).

## Auto Lineup injured reserve

Use [Auto Lineup IR](features/auto-lineup-ir.md); it owns the case list, expected results, and journey.

```sh
node tools/verify/seed-auto-ir.mjs "$EVIDENCE" --case=open-slot
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/auto-ir-before.json"
node tools/verify/trigger-lineup-optimizer.mjs "$EVIDENCE"
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/auto-ir-after.json"
```

Notices are never stored: open Lineup without touching a pin and require the notice, then close, reopen, and require it again.
In `pre_tipoff` mode the trigger prints the stored dispatch, transactions, lineup, and IR rows; require those, not the HTTP response alone.

## Usability fixtures

Seed birthday, dynasty rank, news, and waiver result dates with `node tools/verify/seed-usability.mjs "$EVIDENCE"`.
It prints ids, the birthday player's real headshot id, and expected dates and writes `usability-fixture.json`.
Journeys: [Player](features/player.md) and [Players and Waivers](features/players-waivers.md).

## Players compare fixtures

Seed two players with different fractional season averages, a true zero, and a no-games player with `node tools/verify/seed-compare.mjs "$EVIDENCE"`.
It prints each player's expected and stored averages, dynasty ranks, and `gamesStarted` for every period, seeds starter-slot lineup rows for player 1 and none for player 2, and writes `compare-fixture.json`.
Journeys: [Players and Waivers](features/players-waivers.md).

## Activity moves

Seed a claim and a drop for each of two managers with `node tools/verify/seed-activity-moves.mjs "$EVIDENCE"`, once per run. It writes `activity-moves.json` with each player's id, name, team and profile path.
Journey: [League](features/league.md), Activity player profiles.

## Weekly roster floor

Use [Weekly roster floor](features/roster-floor.md); it owns the counts, expected results, and journey.

```sh
node tools/verify/seed-roster-floor.mjs "$EVIDENCE" --count=14
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/roster-floor-before.json"
node tools/verify/trigger-roster-floor.mjs "$EVIDENCE"
node tools/verify/observe.mjs "$EVIDENCE" > "$EVIDENCE/roster-floor-after.json"
```

The trigger prints the week record and before/after/delta counts, and exits non-zero unless the week is `completed`.
`observe.mjs` does not read the floor week record or `faab_balances`; use the trigger output and a direct query for those.
Run the trigger a second time; each run fails unless its deltas match the seeded count, then zero.

## Public league pages

Use the journeys in [Public league pages](features/public-web.md).
Apply a new migration before `rebuild`, because rebuild refuses a stack that lacks a checkout migration.
Copy changed files in `supabase/functions/api/public/` into the run's work copy to reload the local function.
