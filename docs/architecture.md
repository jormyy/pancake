# Architecture

## Public API and CLI

Every non-deleted league is public through `GET /public/v2/<resource>`, and `GET /public/web/<resource>` renders the same page as Markdown with links.
The homepage links there from a `noscript` block, and the `pancake` CLI in `packages/pancake-cli` reads it and performs no writes; [the agent guide](../public/agents.md) covers commands and schemas.
`supabase/functions/api/public/policy.json` is the source of truth for public fields, source queries, and record rules; `tools/verify/public-policy.mjs` generates the response schemas and SQL reader, and `--check` detects drift.
A field added after v2 shipped carries an `x-extension` name and is optional in the schema. The Edge reader sends it only to a JSON client that names that extension in a `Pancake-Extensions` header, because installed CLIs reject unknown fields.
The reader covers the original league, roster, schedule, statistics, draft, and trade resources plus player game logs and NBA games, season totals and recent form, weekly standings and the week calendar, league history, playoff brackets and seeds, season rules, dynasty rankings and pick values, draft order and pick swaps, completed trade terms, and the rookie prospect pool.
Player game logs require a player or week filter so an unfiltered read cannot exceed the reader timeout.
The reader is a security definer function that only the Edge service role can call, and it applies record rules and field projection before filters, sorting, and paging.
The privacy boundary excludes accounts, emails, invites, notifications, claims, bids, lineups, offers, votes, and estimates; only completed trades with a `completed_at` are public.
Admission allows 240 reads per client IP per minute in a separate `public_admit_read` transaction, which never updates rate counters or holds their row locks.
Only `CF-Connecting-IP` identifies the client; a self-hosted deployment must overwrite this header at its trusted ingress.

## Writes and offline replay

Every write runs on the server.
The client gives each logical write one request UUID and sends it as `x-request-id`.
Retries and offline replay keep the UUID and the original input.
`private.request_receipts` binds the result to the actor, function, and input hash.
A repeated request returns the saved result and repeats no effect.
Another actor or a changed payload cannot reuse a receipt.
The server rechecks membership, locks, ownership, and legality on every write.

The offline queue stores the account, league, input, and request ID, but no bearer token.
Reconnect replays actions in order under the matching account.
A failed action blocks later actions until the user retries.

## League rules

- A trade settlement that fails legality keeps the trade accepted and marks it **Needs attention**.
- Errors and the lock badge name the trade or claim that holds an asset.

## Interface rules

- Keep input text at 16px so iOS does not zoom.
- Wrap or shrink player names; do not truncate them with an ellipsis.
