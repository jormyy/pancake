# Layout stability sweep

This harness measures the release app in headless Chromium and WebKit.
Run it with `npm run e2e:layout-stability -- FLAGS`.
It never writes to production.
Its API, frontend, and database guards require loopback on their exact configured ports; the defaults are 56121, 56122, and 56190.

## Ports

For another assigned block, pass `--api-port`, `--db-port`, and `--frontend-port` to both the local environment helper and the sweep.
The stack configuration and static server must already use those ports.
CLI flags override `LAYOUT_STABILITY_API_PORT`, `LAYOUT_STABILITY_DB_PORT`, and `LAYOUT_STABILITY_FRONTEND_PORT`; without them the resolver reads ports from `E2E_SUPABASE_URL`, `SUPABASE_DB_URL`, and `E2E_FRONTEND_URL`.
An explicit port that disagrees with an endpoint fails before seeding.
The generated environment stores the ports, so later sweeps can omit the flags.
Non-loopback hosts, wrong protocols, mismatched ports, and the production reference remain forbidden.

The browser self-test needs no running stack or static server; its port probe intercepts the accepted request and rejects invalid ones before network access.

```sh
node tests/e2e/layout-stability.mjs --self-test \
  --targets=desktop-chromium-1440,desktop-webkit-1440 \
  --output-dir=../evidence/layout-stability/self-test
npx vitest run tests/e2e/layout-stability-ports.test.ts
```

## Stack setup

Use an isolated local project with its own project ID and loopback ports.
Install the pinned Playwright Chromium and WebKit browsers first.
Keep generated keys and seed state in the local directory outside the checkout.

```sh
supabase start -x studio,imgproxy,vector,logflare,supavisor
node tests/e2e/layout-stability-local.mjs --output-dir=../local --seed=true
mkdir -p ../evidence/before
nohup supabase functions serve --env-file ../local/functions.env \
  > ../evidence/before/functions.log 2>&1 < /dev/null &
echo $! > ../local/functions.pid
set -a
. ../local/local-stack.env
set +a
PANCAKE_RELEASE_SHA="$(git rev-parse HEAD)" \
  EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH=1 npm run build:web:release
nohup node tests/e2e/static-web-server.mjs --root=dist --port=56190 \
  > ../evidence/before/server.log 2>&1 < /dev/null &
echo $! > ../local/server.pid
```

`layout-stability-local.mjs` reads only `supabase status -o env` for local keys, stores them with mode 0600, and runs the seed outside the checkout.
The sweep adds populated rosters, starters, news, a pending trade, drafts, and playoff content, then creates and removes a separate league for the empty-matchup case.

## Verify the recorder

```sh
node tests/e2e/layout-stability.mjs --self-test \
  --targets=desktop-chromium-1440,desktop-webkit-1440 \
  --output-dir=../evidence/before/self-test
npx eslint tests/e2e/layout-stability*.mjs tests/e2e/layout-stability*.test.ts tests/e2e/web-targets-geometry.mjs
npx vitest run tests/e2e-web-geometry.test.ts tests/e2e/layout-stability*.test.ts
```

The probe checks opaque boot coverage, delayed seeded content, and a stable page, then inserts a banner, loading text, and a spinner.
It fails unless both engines detect these changes.
Chromium must also report positive CLS; WebKit must report CLS as `unsupported`.

## BEFORE and AFTER

```sh
node tests/e2e/layout-stability.mjs \
  --stack-env=../local/local-stack.env --state=../local/tests/e2e-state.json \
  --build-sha="$(git rev-parse HEAD)" \
  --latency-profile=seeded,slow --workers=4 --observe-ms=1000 \
  --label=before --output-dir=../evidence/before

node tests/e2e/layout-stability.mjs --notice-navigation \
  --stack-env=../local/local-stack.env --state=../local/tests/e2e-state.json \
  --targets=iphone-webkit-390-standalone,desktop-chromium-1440 \
  --build-sha="$(git rev-parse HEAD)" \
  --latency-profile=seeded --cycles=10 --workers=2 \
  --label=before --output-dir=../evidence/before
```

For AFTER, rebuild the fixed app with its SHA.
Keep the same seed, options, browser versions, and harness files; change only `--build-sha`, `--label`, and `--output-dir`.
Use `--help` and `--list` for narrower reruns.

The report owns the metric definitions, sampling limits, and required checks.
A failed cell records metrics, raw frame data, screenshots, and video references.
Displacement fails above two CSS pixels; any positive CLS, loading duration, spinner duration, blank frame, or reappearance fails.
FAIL can also mean an assertion or driver error, so inspect its reason.
An unfinished request alone is diagnostic, not a visible-layout failure.
A screenshot at completion can miss a brief failure; inspect its video and timed frame events.
`null` stability means content never arrives or changes continue at capture end, and a zero with no measured content is never success.
The recorder excludes content behind the opaque boot shell and cannot prove stability between samples or below the viewport.

## Compare releases

Keep each release in its own checkout with its own `dist` directory.
Build each with `PANCAKE_RELEASE_SHA` set to its full commit SHA.
Use the same harness, seed, ports, browser versions, and measurement options, and keep each run in a separate evidence directory.

## Compare completed reports

Copy all referenced raw captures before running this command.
The helper rejects mismatched surface, target, scenario, or latency combinations and writes comparison tables and per-failure facts for source review.
`--partial` permits a clearly marked progress report while a sweep runs.

```sh
node tests/e2e/layout-stability-analysis.mjs \
  --before-dir=/absolute/evidence/sweep/before \
  --after-dir=/absolute/evidence/sweep/after \
  --output-dir=/absolute/evidence/sweep
```

Read each failure's raw capture and affected route before assigning its source component; browser history captures can include a failure on the other screen.
Keep a corrected rerun inside each build's evidence directory; the merge replaces matching cells and rejects another release, another bundle, incomplete runs, and duplicate cells.

```sh
node tests/e2e/layout-stability-merge.mjs \
  --output-dir=/absolute/evidence/sweep/before \
  --rerun-dir=/absolute/evidence/sweep/before/reruns/corrected
```

`node tests/e2e/layout-stability-cls.mjs --output-dir=../evidence/before` recalculates CLS from the saved LayoutShift entries without rerunning browsers.

## Cleanup

Stop only the server processes recorded in ../local/functions.pid and ../local/server.pid, and check each saved command first.
Stop only the assigned Supabase project by its configured project ID.
Keep the local directory out of copied evidence; it contains generated keys and synthetic passwords.
