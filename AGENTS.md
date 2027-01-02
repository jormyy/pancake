# Pancake Agent Instructions

Follow these project rules for testing, verification, and releases. Where these rules address test execution and repetition, they override generic multi-run defaults.

## Merge Gate

Run `npm run check:gate` before opening or updating a pull request (CI splits these checks across parallel jobs in `.github/workflows/ci.yml`, filtering tests and the Edge and formal checks to what a pull request can affect while running full coverage including historical `work-queue` replays on `main`). It covers:

- `npm run check:quality` (ESLint, TypeScript typechecks across app/tests/e2e/live/core, Knip dead-code check, edge shared/inventory checks, DB function source checks, surface matrix, design system)
- `npm run check:agent-docs` (validates `npm run` scripts and repository paths referenced in Markdown files)
- `npm test` (`npm run test:vitest`, `npm run test:python`, `npm run test:node`)
- `npm run test:pick-workers`, `npm run test:bench:profile`, `npm run test:bench:oracle`
- `npm run check:edge-functions`, `npm run check:attestations`, `npm run check:formal`

Docs-only changes and doc-only review follow-ups (such as `AGENTS.md` or `supabase/RELEASE-DB.md`) need only focused doc and release-contract checks locally (`npm run check:agent-docs` and relevant documentation checks) before PR CI, instead of repeating the full local `npm run check:gate`.

See [docs/verification.md](docs/verification.md) for local stack rules, documentation checks, database recipes, and linked-project checks.

## Test Repetition Policy

- **Guard the bug family.** Every bug fix must add or extend one short, lasting check for its root cause. Prefer a type, then a lint rule, then a focused test with a fixed clock when time matters.
- **Run deterministic suites once.** Unit, Deno, Node, Python, typecheck, lint, and static gate suites (`npm test`, `npm run check:quality`, `npm run test:pick-workers`, `npm run test:bench:profile`, `npm run test:bench:oracle`, `npm run check:gate`) are deterministic—run them **once** per candidate commit. Do not run 10-iteration local loops.
- **Reserve 3–5x repetition for concurrency, race, or timing tests.** Repeat a test 3–5 times only when adding, editing, or diagnosing concurrency, lock-order, contention, race, or timing-sensitive tests (such as `test:db:*-concurrency`, `*-race`, `*-contention`, `*-lock-order`, or `*-clock` recipes).
- **Red-then-green check for new or edited tests.** Confirm once that a new or edited test fails without the fix (or with the guarded behavior broken), restore the fix, and run it once (or 3–5x if concurrency/timing-sensitive).

## Linux Test Offload (Fly Sprites)

Offload Linux-compatible Node, Deno, Python, typecheck, lint, and full-gate suites (`npm run check:gate`, `npm run check:quality`, `npm test`, `npm run test:pick-workers`, `npm run test:bench:profile`, `npm run test:bench:oracle`, and focused Vitest/Deno/Node runs) to **Fly Sprites** via the `sprite` CLI when available instead of saturating local Macs.

- Before running Pancake’s merge checks on a Fly Sprite, use the Deno version in the edge job of `.github/workflows/ci.yml`. Verify it with `deno --version`. Keep the separate edge-runtime check on its own pinned version.
- Pass `--skip-console` on `sprite create` and `--force` on `sprite destroy`.
- Use a unique per-task Sprite name prefix, check org capacity before creating Sprites, and destroy only—and every—Sprite your task created before finishing (including on errors).
- Keep local Docker/Supabase stack verification (`npm run verify:launch`, `npm run test:db`), browser journeys (`.claude/skills/verify-pancake/SKILL.md`), and macOS/iOS-only checks on isolated local environments.

## Local Stack & Releases

- Use an isolated checkout, Supabase project ID, and port block for database or browser verification; never reset a shared stack or point verification at hosted production data.
- Stop the local Supabase stack and remove supabase/.temp/start-secrets before running `npm run check:gate`.
- **Unique migration timestamps:** When a plan starts multiple database-migration tasks, assign distinct migration timestamps and merge order up front (or sequence them with dependencies). Check open branches before choosing a new migration timestamp under `supabase/migrations/`.
- **Single migration after merge:** Use [the database-first runner](scripts/release/db-first.mjs) with the [release plan and authorization requirements](supabase/RELEASE-DB.md#single-migration-after-merge). Do not substitute the Edge-first runner.
- **Release order:** Default live rollout order is database first, then Edge Functions, then frontend merge to `main`; follow [scripts/release/README.md](scripts/release/README.md) and [supabase/RELEASE-DB.md](supabase/RELEASE-DB.md). State the true release order on cards: backward-compatible migrations merge first and apply via `afterMerge`, while changes that break without the live migration first ask for live DB/Edge consent on a decision card before merging.
