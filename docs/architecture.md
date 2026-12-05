# Architecture

## Public API and CLI

Every non-deleted league is public through `GET /public/v2/<resource>`, and `GET /public/web/<resource>` renders the same page as Markdown with links.
The homepage links there from a `noscript` block, and the `pancake` CLI in `packages/pancake-cli` reads it and performs no writes; [the agent guide](../public/agents.md) covers commands and schemas.
`supabase/functions/api/public/policy.json` is the source of truth for public fields, source queries, and record rules; `tools/verify/public-policy.mjs` generates the response schemas and SQL reader, and `--check` detects drift.
The reader is a security definer function that only the Edge service role can call, and it applies record rules and field projection before filters, sorting, and paging.
The privacy boundary excludes accounts, emails, invites, notifications, claims, bids, lineups, offers, votes, and estimates; only completed trades with a `completed_at` are public.
Admission allows 240 reads per client IP per minute in a separate `public_admit_read` transaction, which never updates rate counters or holds their row locks.
Only `CF-Connecting-IP` identifies the client; a self-hosted deployment must overwrite this header at its trusted ingress.
