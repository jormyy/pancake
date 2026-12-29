# Pancake CLI

Read public Pancake data without signing in. Requires Node 22+, no runtime dependencies. Install from a checkout (not npm):

```sh
npm install -g ./packages/pancake-cli
pancake leagues --json
pancake teams --league "$LEAGUE_ID"
pancake rosters --league "$LEAGUE_ID" --team "$TEAM_ID"
pancake player-games --league "$LEAGUE_ID" --week 1
pancake describe player-games
pancake explain trades.completedAt
```

`describe` lists all resources, filters, sort fields, required alternatives and schemas offline. `explain` describes one field. League resources except `leagues` require `--league`. Continue a page with `--cursor` and the same options. Only completed trades are public; no claims, bids, private lineups, account data or write commands.

```sh
pancake web                                       # Markdown index
pancake web teams --league "$LEAGUE_ID"          # Same filters as JSON
pancake web agents.md                             # Full guide; llms.txt for the short index
pancake push-config                              # Public configuration, no subscription
pancake games-today
pancake live                                      # Or --date YYYY-MM-DD (today or yesterday, Eastern)
pancake health
pancake headshot 1641705 > player.png
```

`games-today` reports the saved schedule, including `game_time` when the tipoff is known. `live` reports each game's stat provider in `source`. Player IDs in `onCourt` use that provider's IDs. A missing `onCourt` is not a report that everyone is on the bench. `completionPending` is not a certified final.

`--json` gives machine output (including quoted Markdown or a base64 PNG object). League pages use JSON when piped and text on a terminal unless you choose `--json` or `--text`. `--no-cache` and `--cache-dir` control local ETag caching of JSON league pages only. Data goes to stdout and errors to stderr.

The default Edge API is `https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api`. Override with `--api-url` or `PANCAKE_API_URL`. Live scores and guides use the web origin (`--web-url` or `PANCAKE_WEB_URL`); a custom API defaults to its own origin. Use HTTPS or loopback HTTP.

Requests share a 15-second budget across up to three attempts. Responses are limited to 2 MiB and pages to 50 records. Exit codes: 0 success, 2 usage, 4 missing, 5 rate limit, 6 transport before a response, 7 server or invalid response.

See [the agent guide](https://pancakedynasty.vercel.app/agents.md), [v2 schemas](schemas/v2.json) and [public API architecture](../../docs/architecture.md#public-api-and-cli).
