# Verification

Verify every change on an isolated local stack.
Use [verify-pancake](../.claude/skills/verify-pancake/SKILL.md) for browser journeys and evidence.
Start it with `npm run verify:launch`.

## Rules

- Use an isolated checkout, Supabase project ID, and port block for database or browser fixtures.
- Never reset the shared Pancake stack or use another lane's stack.
- Never reuse the user's browser; use a separate automation browser.
- Do not copy private environment files between checkouts.
- Do not apply local dispatch wiring to a hosted project.
- A skipped check or a missing metric is not a pass.
- Negative controls must fail the same assertions used for acceptance.
- The full suite must report zero failures.
- A report from another source version does not certify the candidate.

## Edge runtime Deno

The hosted Supabase Edge Runtime runs Deno 2.1.4 (`DENO_VERSION` in supabase/edge-runtime) and strips types without checking them.
CI's `edge-runtime` job runs `npm run test:edge-runtime` on that Deno with `--no-check`; the `edge` job type-checks on a newer Deno.
On pull requests, both Edge jobs run only when Edge functions or their discovered dependencies change; pushes to `main` always run them.
When Supabase moves the runtime to a new Deno, update the job's `deno-version` to match.

## Local stack

Use Node 26, Docker, Supabase CLI 2.122 or newer (including 3.x), and PostgreSQL client 15 or newer.

1. Set the isolated project ID and all ports in `supabase/config.toml`.
2. Run `supabase start`.
3. Copy the values from `supabase status -o env` into `.env` from `.env.example`.
4. Run `supabase functions serve --env-file .env`.
5. Run `npm run e2e:seed` if the check needs the shared browser fixture.
6. Run `npm run build:web:release`.
7. Run `node tests/e2e/static-web-server.mjs --root=dist --port=8082` and set `E2E_FRONTEND_URL` to it.

The seed deletes the previous seed's league and users, so use only disposable data.
Internal jobs need `PANCAKE_EDGE_INTERNAL_TOKEN` to match the database dispatch token.
The dispatcher reads `app.edge_internal_token` and `app.supabase_url`, or their Vault fallbacks.

For `npm run test:db`, set `PANCAKE_TEST_DB_PORT`, `PANCAKE_TEST_API_PORT`, and `PANCAKE_TEST_PROJECT_ID` to this checkout's values, and keep them aligned with `supabase/config.toml`.
Leave the stack's cron jobs scheduled, because several recipes check them.
Run it with a real `psql` client and `node` on the `PATH`: some recipes load fixtures by running `node` from `psql`, so a `psql` wrapper that runs inside a container fails.

Stop the stack and remove supabase/.temp/start-secrets before you run the quality gate.

## Merge gate

`npm run check:gate` is the one local list of merge checks.
CI splits the gate across parallel jobs (`scope`, `quality`, `tests`, `edge`, `edge-runtime`, and `formal`), and every push to `main` runs all of it, including historical `work-queue` replays; the release preflight requires a green `npm run check:gate` log.
On pull requests `scripts/ci-scope.mjs` and `scripts/ci-test-plan.mjs` run only what the diff can affect, and run everything when they cannot tell; set the repository variable `PANCAKE_CI_TEST_SELECTION` to `full` to turn the selection off.
Lint and typechecks use Bun 1.5 in CI and locally when it is on the `PATH`, and fall back to ESLint and `tsc` (`scripts/fast-tool.mjs`).
Use `npm run test:changed` locally to run only the tests your current diff can affect.
A red gate blocks the merge, even when main fails the same way.
Fix the failure or delete the test in the same pull request.

## Checks

`npm run check:gate` runs the quality checks, the agent documentation check, the tests, the profile and oracle benchmark tests, the edge-function check, attestations, and every `tools/formal/*/check.mjs`.
`npm test` runs Vitest, the `node --test` suites, and the Python `unittest` tests under `scripts/mutation/live`.
`npm run test:db` runs the database recipes; append an area name to run one area, and `npm run` lists them.
Other gates are `npm run security:audit`, `npm run e2e:web-targets`, `npm run perf:budget`, and `npm run e2e:soak:release`.
Run focused tests while you work, and the full suites before a release.
`npm run test:db:bugs` reproduces known product bugs from `tests/db/known-bugs.json`; it fails when a bug no longer reproduces.

## Linked project checks

Two checks can run against the hosted project that this checkout is linked to:

```sh
npm run prod:data-health -- --linked
SUPABASE_PROJECT_REF=<linked ref> node tests/e2e/db-security-catalog.mjs --linked --phase=post-migration
```

Both query the linked project whatever `SUPABASE_PROJECT_ID` names, and run no hosted query when no project is linked.
On Supabase CLI 3 each query runs with `--read-only`, which refuses writes, unless the script consents to that query with `--yes`.
Without a write flag, only three reads carry `--yes`, because `--read-only` cannot run them: the source-health totals, whose functions its role may not execute, and the two catalog scripts, which open their own read-only transaction.
CLI 2.122 never asks and has no read-only mode.

- `--allow-prod-writes` lets the data check insert, update, and delete its own probe row in `live_poll_leases`. On the linked project `E2E_ALLOW_PROD_WRITES` alone does not. Without the flag the report is BLOCKED and the exit status is 1, even when every read passes.
- The catalog check also tries to sign up with a 7-character password; `--catalog-only` skips that. If the project accepts the password, the report is BLOCKED and names the user it created.
- `--allow-probe-cleanup` lets the catalog check delete the user that the same run created. Remove a user left by an earlier run by hand.

## Documentation checks

These tests read docs and need no database:

```sh
npx vitest run tests/release-edge-compatibility.test.ts tests/e2e-release-contracts.test.ts tests/release-script.test.ts
npm run check:surface-matrix
npm run check:attestations
npm test
```

The release-order test reads `supabase/RELEASE-DB.md`.
It fails when the release order, production head, or newest migration is missing.

## Local builds

Keep `VERCEL_ENV` non-production and `PANCAKE_FETCH_PREDECESSOR` unset for local builds.
For update checks, point `PANCAKE_PREVIOUS_RELEASE_ROOT` at a verified local export.
This keeps local builds from contacting the live release.

## Formal checks

`npm run check:formal` runs `tools/formal/*/check.mjs` in parallel; `npm run check:gate` includes it.
Pass `-- --suites=<names>` to run a subset, `-- --replays` to include historical `work-queue` replays, and `-- --install` once to fetch the pinned TLC jar into `~/.cache/pancake-formal`.
It needs Java 11 or later.
The trade-roster-holds check fails when a covered file or the migration set differs from `tools/formal/trade-roster-holds/coverage.json`.
`npm run test:db:trade-hold-model-replay` replays the model's failure paths on a disposable database.
See the [formal-trade-roster-holds](../tools/formal/trade-roster-holds/README.md) guide.

## Installed iPhone checks

Before a release, check these on a real iPhone: Home Screen launch, keyboard placement, status bars, scroll restoration, and background return.
Browser emulation does not prove them.

## Historical replay acceptance

Use the [season simulator](../scripts/season-sim/README.md) to collect, replay, and clean up.
A resumed replay proves only its measured dates and actions.
A late start records earlier windows as unmeasured and keeps `fullAcceptance` false.
Check scores against an independent oracle, plus ownership, pick history, rollover, and the cutoff.
Keep missing source data separate from arithmetic failures.
Outbox rows do not prove push delivery or device display.

## Tool guides

- [Browser checks](../tests/e2e/README.md) and [layout stability](../tests/e2e/layout-stability-README.md)
- [App performance](../tools/perf/README.md) and [verify tools](../tools/verify/README.md)
- [Capacity benchmarks](../scripts/bench/README.md) and [game-night replay](../scripts/bench/game-night/README.md)
- [Season simulator](../scripts/season-sim/README.md)
- [Mutation tests](../scripts/mutation/live/README.md) and [post-game mutation tests](../scripts/mutation/post/README.md)
- [Load tests](../scripts/load/README.md)

## Trade settlement and waiver release

Rehearse [the ordered upgrade](../supabase/RELEASE-DB.md#trade-settlement-and-waiver-release) on the isolated stack from the 864-migration baseline and compare it with a fresh 902-migration install. Check the previous workers and web app against the upgraded database, then the previous app against the new `api`, then the new app. Use the same candidate for all release checks. The documentation check alone does not exercise `/bid` or establish which workers import a shared change.

- Compare the reviewed diff with `origin/main` using `changedFunctions` and `configuredFunctions` from `scripts/release/steps/changed-functions.mjs`, with the same source set as `edgePlan` in `scripts/release/steps/rollout.mjs`. Check the runbook against the complete set, including indirect imports, before deploying. Do not run the Edge-first release command to find it.
- Run `npm run test:db:sweep`. `node scripts/db-tests.mjs --omit-registered --list` should include `trade-settlement-fairness.sql`, `trade-settlement-batch.sql`, `waiver-batch-preparation.sql`, `playoff-entry.sql`, `playoff-branch-order.sql`, `setup-schedule-transitions.sql`, `manual-season-advance.sql`, `waiver-bid.sql`, `forecast-overnight.sql`, `playoff-skipped-weeks.sql`, `playoff-all-skipped.sql`, `locked-playoff-starts.sql`, `mock-room-delete.sql`, `mock-room-delete-race.sql`, `commissioner-calendar-rollover.sql`, `forecast-locked-starters.sql`, `forecast-lineup-pins.sql`, `auction-nomination-candidates.sql`, `idempotency-settings.sql`, `idempotency-profile-names.sql`, `projection-game-dates.sql`, `projection-cold-live.sql`, `player-projection-dates.sql`, `notification-closed-offer.sql`, `notification-draft-up-next.sql`, `notification-faab-outbid.sql`, `notification-review-withdrawal.sql`, `notification-scan-dispatch-clock.sql`, `lineup-refill-recovery.sql`, `final-score-precedence.sql`, `public-bracket-weeks.sql`, `quick-add-drop.sql`, `lineup-pin-views.sql`, `trade-settlement-isolation.sql`, `trade-roster-expiry.sql`, `trade-preview-privacy.sql`, `retention-growth.sql`, `screen-read-shapes.sql` and `excellence-public-read-retention.sql` under `tests/db`.
- Check the whole alert batch, not only the new row. Use loopback receivers only. Repeat the scan-clock and refill timing cases 3–5 times. Confirm a keyed retry can reclaim an abandoned refill without a new roster change, and a stale completion cannot erase a newer claim.
- Reapply a late schedule to a verified final and replay a newer score correction. Do the same to a live game with recorded play, with no tip and with a later tip: the starter must stay locked and keep the points after a drop. Compare online and saved CLI bracket results for both weeks of a final and for a single-week matchup with a null end. Run `node tools/verify/public-model.mjs` and check the CLI and API options together.
- Before seeding, run the separate nightly award check below. Exercise the `process-waivers` Edge tests, including Auto IR past 1,000 members and retry after contention. Check both zone orders, a trade behind 50 holds and a skipped trade lock. A failed Auto IR or trade preparation, including a dropped connection or a missing function, must leave claims pending and balances unchanged until a healthy retry. Priority one must win in rolling and tied-bid leagues. Replay must not move ownership or charge again.
- Run `supabase/functions/api/waivers.test.ts` for legacy inline `/edit`, full edits and `/bid` routing. In the seeded app, queue an inline bid offline, replace or clear the drop in another session, then reconnect. Verify the latest choice, amount and award in storage. Retry both old and new inline requests and check that the original receipts prevent a second write.
- Check a fifth manager joining before and after schedule lock, an expired preview rolling into a real auction, and recovery with and without archived previews. Exercise two- and three-team brackets and refuse premature seeds. Save a break in week 16, reopen settings and try to move two one-week rounds to weeks 15–16. Require a visible refusal and no change in storage. A break in week 14 must allow those rounds. With weeks 1 and 2 skipped and playoffs starting in week 3, verify the automatic bracket appears only after grace. A missing schedule must not qualify. Check the historical zero-score preview against a starter who played 12 minutes without scoring: only the empty preview can roll. Generate a two-week final in an undrafted league, run scoring past it and require no score, champion or final alert. Repeat with weeks 1 and 2 skipped and let the setup expire: the next auction must open. With open semifinals, manual advance must leave the same season playable; after a winning final, confirm the champion in History.
- Run `npm run test:db:cdn-completion`, `npm run test:db:playoff-missing-stats` and the `syncStats.finalScore`, `live-poll` and `seasonBoundaryCalendar` Edge tests. A final with inconsistent team and player points must not replace a good reading or advance a seed. A did-not-play line with time or scoring statistics must not certify a final either. A corrected retry can. Check that direct, prepared and compact forecasts keep a live start across Eastern midnight and remove it at final without changing the official score.
- Rehearse an existing locked final on a break through the real upgrade. Confirm the same game on Schedule and Home, then run scoring and automatic advancement through History. Keep completed games unchanged and refuse used or ambiguous rounds. A delayed old-year setting must not overwrite a newer year. Verify an expired untouched preview can start an auction, but a scored playoff cannot roll as a preview.
- Run `npm run test:db:worker-contention` and the forecast event cadence recipe. Check transfer and drop during play, overnight ownership, pin-only invalidation and the next eligible day. Rehearse a delayed mock-room delete behind Start. Confirm `api/live/[date].js` reports the latest validated final correction and never replaces a newer reading with an older one.
- Verify both auction search orders with a rostered player among the first 20. Exclude that player only for a real auction in that league and season. Confirm the existing mock and rookie results.
- Prepare forecast inputs for a live starter with a later scheduled game before changing the projection readers. Confirm both the forward migration and its undo retire those inputs and that preparing again matches the direct reader. Verify `node tools/verify/public-policy.mjs --check` without rewriting the historical pick-slot migration.
- Run `npm run test:db:trade-roster-holds` and `npm run test:db:trade-roster-holds-concurrency`. Exercise a three-team Undo with both plain and planned Accepts. A delayed versioned Accept must get 409 without a drop. A fresh Accept must succeed once. Verify the old client still works, but do not expect Undo to block an unversioned request.
- Save both Profile names while a league update holds a required row. Verify neither changes on refusal and both are stored exactly once on retry. Have two people sharing two leagues save in opposite leagues at once. Repeat the contention cases 3–5 times. Check the display-name-only path and refusal of another member’s team. Verify the form retains both edits on failure and the old database fallback handles a missing function before and after the API schema refresh.
- Use two signed-in test sessions. Change separate alert switches and verify both choices and one receipt per request in storage. Check a delayed reply, an offline queued full save, an endpoint mismatch and an unregistered device. The device test must not reach the other subscription. With a damaged sign-in, require a generic notification without private details or a deal link. Use a disposable push transport, not real phone notifications.

The SQL sweep does not run `tests/db/nightly-trade-awards.mts`. This worker processes claims across leagues, so start with **no leagues** on a disposable migrated [local stack](#local-stack). Export that stack's `SUPABASE_DB_URL` and `SUPABASE_URL` on `127.0.0.1`, its `PANCAKE_SUPABASE_SECRET_KEY` and `PANCAKE_EDGE_INTERNAL_TOKEN`, and the matching test ports and project ID. Repeat the lock cases 3–5 times, not the whole sweep.

```sh
node scripts/db-local-guard.mjs && deno test --no-lock --allow-env --allow-read --allow-net=127.0.0.1,localhost --allow-run=psql tests/db/nightly-trade-awards.mts
```

## Offers decisions

`view_trades` with `tab: "offers"` and `offerDecisions: true` checks the authenticated membership and returns current-season cards, `offerCounts` and an opaque cursor. An alert outside the loaded pages can request its own `offerId` under the same rules. Do not query each trade or walk History. Older requests keep their original shape and cursor. The new client keeps rows usable without `offerCounts` but cannot infer a total or an empty state from one page.

`incoming`, `vetoes`, `fixes`, `waiting` and `review` are totals **before** paging. Only the first three add to **Needs you now**. Both navigation badges count only unanswered pending offers. `validUntil` is the next pending or review deadline; the shared context includes timed reply expiries and a count timestamp so other tabs can remove expired replies and ignore older counts. An indefinite offer has no deadline. Recheck on return, reconnect, expiry and confirmed changes.

Run `tests/db/trade-offer-decisions.sql` on an isolated database with the local guard as for other database recipes. Verify the following in the [seeded Trades journeys](../.claude/skills/verify-pancake/features/trades.md):

1. Start with one reply and one sent trade. Accept a three-team trade while a third answer is missing. Expect two **Waiting on others**, **All clear** and no badges. Undo restores the reply. Reject and withdraw with confirmations to reach **No open offers**. Creating a draft, planning drops and viewing estimates do not create offers.
2. With no replies, check one open veto and two personal roster issues on one accepted trade: two decisions. Voting moves a still-open window to **Under review**. Check member and commissioner modes, including co-commissioners, participants, prior votes, disabled voting, and the exact deadline. Save a valid plan in Details → Make it legal. Another team's problem, an ordinary reservation, a processing error and optional cancellation do not count.
3. Check that an accepted trade with neither participant records nor routed terms appears only in History, including when opened from an alert. With routed terms alone, exclude senders and receivers from the veto window but keep it for eligible outsiders. Compare eleven replies with the ten-row first page. Check tied dates, expired and replaced offers, switched accounts and leagues, a linked offer beyond the page, and finished links with the selected History filters. Verify loading, first-load retry, saved/offline and refresh failure without an all-clear claim, then retry a failed page without dropping the loaded cards.
4. At 320, 375 and 390 px and on desktop, check full terms, progress, deadlines, Details, Revalue, Edit, Counter, Review and optional actions. Check enlarged text, keyboard focus and return, heading names, reply-only labels and 44 px targets. Compare each transition with stored participants, votes, plans and statuses.
5. On an iPhone with VoiceOver, listen to the reply badges and groups. Accept and undo a partial offer, then return from Details and a cancelled confirmation. Check each spoken update occurs once and focus returns. Browser accessibility data alone cannot establish speech or VoiceOver focus.
