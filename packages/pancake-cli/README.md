# Pancake CLI

Read public data from every non-deleted league without signing in or obtaining a share token.
Requires Node 22 or later. The package has no runtime dependencies.
The package is not published on npm. Install it from a checkout of [the public repository](https://github.com/jormyy/pancake).

```sh
npm install -g ./packages/pancake-cli
pancake leagues --json
pancake teams --league "$LEAGUE_ID" --json
pancake rosters --league "$LEAGUE_ID" --team "$TEAM_ID" --json
pancake free-agents --league "$LEAGUE_ID" --query Jokic
pancake trades --league "$LEAGUE_ID"
pancake trade-assets --league "$LEAGUE_ID" --trade "$TRADE_ID"
pancake player-games --league "$LEAGUE_ID" --player "$PLAYER_ID" --season 2027
pancake player-windows --league "$LEAGUE_ID" --days 7
pancake league-history --league "$LEAGUE_ID"
pancake playoff-bracket --league "$LEAGUE_ID"
pancake dynasty-rankings --league "$LEAGUE_ID"
pancake weeks --league "$LEAGUE_ID"
pancake rookie-prospects --league "$LEAGUE_ID"
pancake describe
pancake explain trades.completedAt
```

The default API is `https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api`.
API v2 is available there. No endpoint configuration is needed.
Override it with `PANCAKE_API_URL` or `--api-url` when needed.

Every data command except `leagues` requires `--league`. Use `describe` for commands, filters, schemas, and exit codes.
The JSON contract is `schemas/v2.json`. Continue pagination with the returned `nextCursor` and unchanged options.
Fields added to v2 after its first release name an `x-extension` in that contract and are optional. The CLI asks for every extension its contract names in a `Pancake-Extensions` request header. A server that does not send those fields still reads correctly. Version 2.1.0 adds the `pick-slots` extension: each `pick-values` row gains `projectedSlot`, `projectedSlotOdds`, `slotProjectionVersion` and `slotProjectedAt`.
Version two replaces token-scoped access. Version one routes return HTTP 410.

Beyond the original league, roster, schedule, stats, draft, and trade reads, the CLI exposes `player-games`, `nba-games`, `player-season-totals`, `player-windows`, `weekly-standings`, `weeks`, `league-history`, `playoff-bracket`, `playoff-seeds`, `season-settings`, `dynasty-rankings`, `dynasty-pick-values`, `pick-values`, `draft-order`, `draft-swaps`, `trade-terms`, and `rookie-prospects`.
The new options are `--days 7|15` for recent form, `--date YYYY-MM-DD` for NBA games, `--source` for dynasty rankings, and `--source` and `--tier` for dynasty pick values.
`player-games` needs `--player` or `--week`; run `pancake players --league ID` to find player IDs.

Only completed trades with a completion time are public. Pending offers, accepted unexecuted trades, bids, claims, messages, account data, and lineups are excluded.
Waiver eligibility describes an unrostered player. It does not reveal a manager's pending claims or legal roster capacity.
No share token, Supabase key, database connection, or commissioner action is required.
The package contains no operator command and performs no mutations.

Stdout contains data; stderr contains errors. Use `--json`, `--text`, `--no-cache`, or `--cache-dir` as needed.
Requests have a 15-second total timeout and at most two retries for safe transient failures.
Output is capped at two MiB. Page sizes are capped at 50.
Unbounded source text returns a documented public prefix. Oversized pages return fewer records and a continuation cursor.
Missing required or malformed UUID options fail locally with a lookup command.
Exit codes are 0 for success, 2 for usage and invalid options, 4 for valid but unavailable resources, 5 for rate limits, 6 for transport failure before any HTTP response, and 7 for server/schema failures.
All retries share a 15-second budget. Once any HTTP response arrives, exhausted retries return 7.
An interrupted response body also returns 7.

See the [public agent guide](https://pancakedynasty.vercel.app/agents.md) for installation and usage.
Production v2 supports anonymous reads at the default API URL.
See the [public API architecture](../../docs/architecture.md#public-api-and-cli) for the privacy boundary and checks.
