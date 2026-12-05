# Game-night replay lab

This lab runs real migrations, cron, the dispatcher, and Edge workers against a scripted NBA feed.
It creates its own local Supabase project, ports, and synthetic database, then stops that stack.
It rejects non-loopback database and API hosts and never needs production data or credentials.

## Run

Evidence must stay outside the repository; the default is a temporary `pancake-game-night` directory.

```sh
node scripts/bench/game-night/run.mjs --help
node scripts/bench/game-night/run.mjs --public-live --quality --policy --pool 2 --shared-buffers 32MB --evidence ../game-night-evidence
```

Training uses seven staggered games; held-out uses twelve with heavier overlap.
A normal sample has a four-minute real-time window and bounded final settlement.
Source cadence is not accelerated.

## Compare and verify

`architecture-series.mjs` interleaves baseline and public-mode candidate in ABBAAB order.
Pass `--baseline` for a separate reference checkout, `--candidate`, and `--evidence`.
Use `--baseline-worker-overlay` for declared reference-only correctness repairs; `--baseline-worker-source` selects their frozen source and each file hash stays in the report.
The older `--worker-overlay` option applies to both arms.
`settings-series.mjs` compares settings alone.
`series.mjs --help` grades existing reports without starting a stack.
`held-out-series.mjs` and `run.mjs --phase held-out` require passing training evidence.
Never use held-out data for tuning.

Reports include the cgroup anonymous refault rate, memory, diagnostic VM swap, WAL, function time, sessions, workers, connections, work counts, and quality gates.
The resource grader records VM available memory and foreign containers and rejects samples below the fixed 1 GiB floor.
Foreign containers stay untouched.
The kernel does not expose normal per-cgroup swap-out traffic; reports state that limit.

`--phase controls` proves broken finals and disabled ingestion fail.
With quality and phone options it also exercises failing action, broadcast, freshness, and phone-final gates.
`verify-phone-history.mjs` covers past days, official correction, and delayed-final handoff.
`verify-settings.mjs` runs selected SQL schedule checks on its own stack.
Action comparisons require frozen paired-reference limits through `--limits`.
The source, fixture, harness, settings, and grader hashes identify each report.
Quality grader v9 accepts independently timed, valid team scores during official handoff and records all phone renders.
Final scores, each official handoff, numerical validity, and the 45-second freshness limit remain mandatory.

## Cleanup and tests

Interrupted runs can be cleaned using their own metadata:

```sh
node scripts/bench/game-night/cleanup.mjs --evidence ../game-night-evidence --project <project-id>
node --test scripts/bench/game-night/*.test.mjs
```

Cleanup accepts only matching owned project metadata.
Measurement and SQL commands need Docker.
See [live scores](../../../docs/operations.md#live-scores) for the production contract, rollback, and hosted settings.
The synthetic league and feed use Eastern dates; a replay waits if its preparation, timed window, and settlement would cross midnight, and a paired series reserves four hours on one Eastern date before its first stack starts.

## Candidate-only review verification

`node scripts/bench/game-night/candidate-series.mjs --source <checkout> --reference <recorded-summary.json> --limits <recorded-action-limits.json> --evidence <external-directory>` runs three candidates with the same fixture and quality gates.
The comparison records that the reference is historical and the runs are unpaired.
The default ceiling is 35.09 anonymous refaults per second; the Supabase transfer exception permits at most 55%.
