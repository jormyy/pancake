# Release from a Mac

The runner reads evidence/release-inputs.json by default; `--config <file>` selects another file.
It needs Node 26, Git, Supabase CLI 2.122 or newer (including 3.x), gh, Deno, and tar; database dumps also need Docker.
Use the logged-in Supabase and gh CLIs for a live release.
Do not put production credentials in input files or receipts.
The production Supabase project is `ceeytbfmwsnzalxlkalc`.

## Inputs

`scripts/release/steps/runtime.mjs` validates inputs and accepts `frontendUrl`, `edgeUrl`, `expectedMain`, `stackRoot`, `replayReceipt`, `checksReceipt`, `pullRequestReceipt`, `releaseNotes`, and `recoverySql`, plus `projectRef`, `pr`, `expectedBundleDigest`, and `waitSeconds` for live releases.
A dry run may instead supply `previousEdgeMetadata` (a captured `supabase functions list -o json` array) and `previousEdgeDownloads` (a map from function slug to a read-only download directory); live releases reject both fields.
It may also supply `edgeDeployUrl`, a strictly `http://127.0.0.1[:port]` local deployment target that serves the function list and downloads and accepts installs; live releases reject it.

The checkout must be clean, the candidate must equal HEAD and include the local origin/main reference, and a live release needs a branch other than main.
Paths resolve from the candidate checkout; check-log paths resolve from the checks receipt's folder.
Keep evidence outside tracked files.

The replay receipt must name the candidate, or record it in `source.application.commit`, and must pass completely with zero invariant failures and a passing late start.
`fullAcceptance: true` can replace the lateStart fields.
Any recorded error, failure, cleanup error, or invariant failure blocks the release.
Do not invent replay evidence to unblock a rehearsal.
The late-season summary has no source commit; wrap it with its verified commit and keep the original beside the wrapper.

The checks receipt records `npm run check:comprehensive` and `npm run check:gate` with exit codes, log paths, and log hashes.
Logs must exist and match their hashes; the runner does not rerun the suites, and a focused check alone does not satisfy this receipt.

## Rehearse locally

Use a private mini stack with project ID `pt4bafablerelease` and ports 59400 through 59499.

1. Copy the candidate's Supabase files into `stackRoot`, outside the candidate checkout.
2. Disable automatic migrations and seeds, start the stack, disable cron, then apply the candidate migrations.
3. Follow the [local stack setup](../../docs/verification.md#local-stack) for keys, functions, and the web export.
4. Stamp the local Edge source with the candidate SHA and keep its deployment inputs.
5. Serve the release export and API on loopback.
6. Run `node scripts/release/release.mjs --dry-run --candidate <full-sha>`.

The rehearsal runs every stage against local targets and never applies migrations.
When the local health marker is unstamped, the rehearsal needs the two fixture fields above; the runner identifies and archives each function from the supplied downloads without writing release markers.
No Supabase deploy, gh command, Vercel call, or remote Git query runs.
The receipt marks simulated steps and does not prove hosted behavior.
The dry-run `pullRequestReceipt` stands in for GitHub and holds `headRefOid` (the full candidate SHA), `baseRefOid` (the full origin/main SHA), `baseRefName` `"main"`, and `state` `"OPEN"`.
When you change the service worker or draft recovery, verify update paths with `tests/e2e/form-submission-update.mjs`.

## Release live

Use HTTPS targets, add `projectRef` and `pr`, and omit local-only inputs.
Link the checkout to the Supabase project first, use a reviewed PR with the exact candidate head and main base, and keep the previous deployed Edge commit in local Git history.
Its trusted source must reproduce the live health digest exactly; a mismatch blocks the release.
If health reports the unstamped placeholders, the runner reads the deployed function list and downloads each planned function, then finds the newest commit under `expectedMain` whose tree matches every downloaded file byte-for-byte.
It archives that commit unstamped at `previous-edge/functions/<slug>`, verifies every downloaded file hash, and refuses a function that no commit reproduces or a download missing its `index.ts`.
A planned function absent from the deployed list stays deployed on rollback.

```sh
npm run release -- --candidate <full-sha> --config evidence/live-release-inputs.json
```

Running this command, or its rollback, is the consent for its live writes: the Supabase CLI cannot ask anyone inside the runner.
Every hosted Supabase command names `projectRef`, so a project exported in the shell cannot redirect it.
The runner passes `--yes` to its queries, which only read, and to the Edge deploys and the migration push.
The dumps and the migration dry run need no consent and go without it, because CLI 3 reads `--yes` on a dump as leave to lift network bans.

This runner is Edge-first, unlike the manual order in the [database runbook](../../supabase/RELEASE-DB.md), so replay evidence must cover Edge compatibility with the old database.
Smoke needs healthy Edge, a fake chunk that returns `404` with `no-store`, and zero recent invocation errors.

## Resume and roll back

State lives in evidence/releases/<candidate>/<dry-run-or-live>/state.json; `--state <file>` moves it.
A lock stops two runs from sharing one state; after a crash, confirm the old process stopped, then remove its `.lock` directory.
Rerun the same command to resume at the first unfinished step, and keep completed backups and receipts' recorded hashes.

```sh
npm run release -- --rollback --candidate <full-sha>
```

Rollback reads its inputs from state, verifies the backup, redeploys the saved previous Edge source, and prints the saved recovery SQL path without executing it or reversing database migrations.
Unstamped backups redeploy each function from its own verified commit tree and record `restoredFunctions`; a live rollback then requires an unstamped healthy marker and an active deployed function.
New functions that the previous release lacks stay deployed and appear in the receipt.
Supabase CLI 3 refuses a config that says `[inbucket]`, as releases before its rename do, so the runner deploys those from a copy that says `[local_smtp]` and leaves the verified backup unchanged.
Verification runs before any deploy: changed, missing, or wrong-version backup files and metadata refuse the rollback with no function deployed.
Roll back the frontend yourself; a rolled-back state cannot resume promotion.
`--dry-run --rollback` checks the saved artifact without a deploy.

## Build provenance

`npm run build:web:release` exports the web app and writes dist/release-provenance.json with the source commit, a file manifest, the four deployment inputs, and a SHA-256 bundle digest.
Public copies and document markers belong to the manifest; do not change them after stamping.
`npm run release:recover-artifact` recovers a deployed artifact; its complete bundle digest must match the independently captured expected digest, and recovered inputs are evidence rather than commands.

Production builds copy the live release's public assets so open pages can load older route scripts.
They read the marker from `https://pancakedynasty.vercel.app`; `PANCAKE_PREDECESSOR_URL` overrides it and `PANCAKE_PREVIOUS_RELEASE_ROOT` uses a local previous export.
Remote recovery runs only with `VERCEL_ENV=production` or `PANCAKE_FETCH_PREDECESSOR=1`.
Changing the predecessor needs a clean export.

When a route loader keeps its filename but changes its targets, the build compares the loader with only its asset paths normalized; all other source text and dependency keys must match.
Every old target must remain available with its verified predecessor bytes, and every new target must exist in the output.
The compatibility receipt lists copied predecessor files, so it never marks that new loader as retained.

## Migration attestations

`tests/e2e/release-history-attestations.json` owns approved migration versions, fingerprints, and convergence bodies; `tests/e2e/db-security-catalog-attestations.json` owns the recorded production catalog phase.
Each applied range member must match its statement count and stored-SQL fingerprint, and each `convergenceRedefinitions` entry must name an approved migration containing the recorded body in dollar-quoted SQL.

Refresh the attestations only from an isolated local stack with every repository migration applied:

```sh
node scripts/regenerate-release-history-attestations.mjs
node scripts/regenerate-release-history-attestations.mjs --check
npm run security:db-catalog -- --local --phase=post-migration
```

Set `SUPABASE_DB_URL` and `PANCAKE_TEST_DB_PORT` to that stack and reset it after changing an applied migration.
An ordered upgrade must match a fresh installation at the same candidate version.
Do not regenerate pins from an unexplained live difference; advance the production catalog only with evidence captured at the exact deployed version.
An authorized manual application must exclude concurrent migration writers and repeat the immediate checks against the successful soak's plan digest.

## Focused checks

```sh
npx vitest run tests/release-script.test.ts
npm run lint:all
npm run typecheck
npm run typecheck:tests
```
