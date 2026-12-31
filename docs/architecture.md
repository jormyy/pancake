# Architecture

## Public API and CLI

The [read-only CLI](../packages/pancake-cli/README.md) and [agent guide](../public/agents.md) list the public views. `GET /public/v2/<resource>` serves JSON; `GET /public/web/<resource>` renders Markdown. The homepage links to the index without JavaScript.

`supabase/functions/api/public/policy.json` defines public fields, queries and record rules. `tools/verify/public-policy.mjs` generates schemas and the SQL reader; `--check` detects drift. A new field carries an optional `x-extension`. Only clients naming it in `Pancake-Extensions` receive it in JSON, so older CLIs can reject unknown fields. Markdown requests all extensions.

The service-role-only reader projects allowed fields before filtering, sorting and paging. It excludes deleted leagues, accounts, emails, invites, notifications, claims, bids, lineups, offers, votes and estimates. Trades require completion and `completed_at`; player logs require a player or week to bound the query.

`public_admit_read` counts up to 240 reads per client IP per minute in a separate transaction. The read itself holds no rate-counter lock. Self-hosted deployments must overwrite `CF-Connecting-IP` at trusted ingress; no other header identifies the client.

## Writes and offline replay

The server rechecks membership, locks, ownership and legality. Each logical write keeps its `x-request-id` UUID and original input across retries. `private.request_receipts` binds results to actor, function and input hash so replay cannot repeat the effect or substitute another payload or actor.

The queue saves account, league, input and request ID, never a bearer token. Offline expiry hides private views but preserves saved actions for the original account. A retryable failure holds later actions in its league until retry or discard.

Live bids, commissioner picks and auction nominations require an online manager. The app never queues them and marks previously saved attempts for discard instead of sending them. Older installations and open tabs can still replay picks and nominations until updated. These requests identify the draft and team, not the turn: a request ID prevents a duplicate write but cannot stop a delayed first delivery on a later turn for the same team.

## League rules

- A trade that fails a legality check stays accepted and shows **Needs attention**. The first roster problem found after review starts a 48-hour clock. Once 48 hours have passed, the next settlement check expires the trade and releases its assets only if the roster still breaks a rule. A repaired roster clears the clock. A live game, a service delay or a budget shortfall alone never starts it.
- Errors and the lock badge name the trade or claim that holds an asset.

## Interface rules

- Keep input text at 16px so iOS does not zoom.
- Wrap or shrink player names; do not truncate them with an ellipsis.
