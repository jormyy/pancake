# App performance baseline

`npm run perf:app` starts its own Supabase project, seeds it from `scripts/bench/profile-seed.sql`, and stops it before returning.
It needs Docker, Supabase CLI 2.122 or newer, Deno, and Playwright Chromium.
Progress goes to stderr, JSON to stdout, and any error exits 1.
Temporary config, builds, logs, and results stay in the untracked tools/perf/.cache directory; it never reads environment files or a hosted database.

Run it twice to print each metric's change and noise.
Alternating control/slow pairs prove every section can detect a regression.

These are Chromium timings of this build on this Mac, not iPhone Safari.
