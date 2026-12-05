# Browser and season checks

## Setup

Use the isolated [local stack recipe](../../docs/verification.md#local-stack).
The runner loads `.env` and accepts the app's public URL, public key, API URL, and local server secret.
`E2E_ADMIN_SECRET` must match the local Edge API value when a check uses E2E routes.
Never use production for fixture writes.

```sh
npm run e2e:seed
npm run build:web:release
node tests/e2e/static-web-server.mjs --root=dist --port=8082
```

Run the server in a separate terminal and set `E2E_FRONTEND_URL` to its URL.
Seeding removes the previous seed's owned resources; its generated state file contains local test credentials and stays untracked.

## Supported web clients

Pancake supports iPhone Safari, an installed iPhone PWA, and desktop browsers.
The matrix runs WebKit phone layouts at 390x844 and 393x852 in tab and simulated standalone mode, and desktop Chromium and WebKit at 1280x720 and 1440x900.
Safe-area insets are simulated.
Physical installation, the real iOS keyboard, and background suspension need a real iPhone.

```sh
npm run e2e:web-targets
npm run e2e:web-targets -- --actions
npm run e2e:web-targets -- --gameplay
```

The default matrix covers launch, layout, inputs, offline behavior, and update handling.
Actions add forms, settings, filters, paging, and pending controls.
Gameplay adds real local league, lineup, waiver, draft, and trade settlements.
Permission, clipboard, ranking-failure, and push responses are browser simulations; they do not prove provider delivery or physical device prompts.

`E2E_WEB_TARGET_FILTER`, `E2E_WEB_ACTION_CASE`, `E2E_WEB_ACTION_SCENARIO`, `E2E_BROWSER_ARTIFACT_DIR`, `E2E_PWA_PREVIOUS_ROOT`, and `E2E_PWA_NEXT_ROOT` select targets, cases, and artifacts.
Without both build roots the two-build check reports not run.
Bound long action and gameplay checks with separate invocations and filters.

## Layout stability sweep

Use the [layout guide](layout-stability-README.md).
`npm run e2e:layout-stability -- --help` lists flags; `--list` lists targets and scenarios.

## Focused browser scenarios

`tests/e2e/browser-scenario-manifest.mjs` lists scenario IDs and describes them.
Run one with `node tests/e2e/browser-ci-scenario.mjs --scenario=smoke`.
Common scenarios also have npm aliases; use the manifest and each scenario's source for flags.

[`isTaxiEligible`](../../core/src/roster/eligibility.ts) defines taxi eligibility.
The [installed-iPhone guide](../../docs/verification.md#installed-iphone-checks) covers Rookie and Taxi tags and acquisition controls.
Trade fixtures must use an open trade window and legal participating rosters.
The public activity feed shows completed trades without pending offers or trade-block changes.
A route-load screenshot does not prove settlement or full-season behavior.
Missing paint entries remain unknown; use `npm run e2e:pwa-paint-probe` for diagnosis.

## Performance budgets

`tests/e2e/performance-budgets.json` owns the workflow thresholds.
`npm run e2e:browser-perf` and `npm run e2e:data-latency` measure the seeded app; `npm run perf:budget -- --require-report --require-data-report` enforces saved reports.
Release shards also require workflow reports through `--require-workflow-reports`.
A contract-only budget pass does not prove measured browser or API performance.
Keep fixture setup outside measured segments and report missing metrics explicitly.

## Perpetual-season harness

`npm run e2e:perpetual` uses an isolated local stack and controlled time.
It checks finalization, playoff progression, rollover, new matchups, balances, the rookie fallback, grace-period immutability, and waiver-drain recovery.
The default covers two consecutive rollovers; `--rollovers=N` changes that count and `--disable-boundary` provides a negative control.
This synthetic harness differs from the [historical replay](../../docs/verification.md#historical-replay-acceptance).

## Soak and release shards

```sh
npm run e2e:soak
npm run e2e:soak:release
```

The exploratory command defaults to ten seasons; the release command requires twenty and enables mandatory slices.
The harness starts fake providers, but the running Edge functions must point to those endpoints.
The release gate needs a valid pre-upgrade baseline and the approved pending migration range; a fully migrated stack cannot prove the mid-life migration step.
`tests/e2e/backend-scenario-manifest.mjs` defines backend slices and `tests/e2e/soak-shards.mjs` assigns coverage across release shards.
Disabled exploratory slices stay skipped and cannot establish full acceptance.
Runtime and memory drift checks apply to runs of ten or more seasons and measure the harness on one host, not production growth or billing.
Use negative controls before trusting changes to assertion families.

## Generated files

`tests/e2e/surface-matrix.json` owns the route and evidence contract; run `npm run check:surface-matrix` after changing routes or evidence identifiers.
Default reports, seed state, screenshots, and snapshots use ignored paths under tests.
Custom output belongs outside the checkout or under the ignored artifact directory.
`npm run parity:players` writes source comparisons there without editing tracked docs.
