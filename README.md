<img src="assets/images/pancake_logo.png" alt="Pancake" width="112">

# Pancake

Dynasty fantasy basketball, built for your iPhone.

Pancake runs dynasty leagues with persistent rosters, future draft picks, startup auctions, and rookie drafts.
Managers set daily lineups, place scheduled FAAB claims, and make multi-team trades.
The app shows live scores, matchup forecasts, and trade estimates.
It installs as an iPhone PWA with web push notifications.

## Stack

The client uses Expo Router, React Native Web, and TypeScript.
Supabase provides Auth, Realtime, PostgreSQL, and Deno Edge Functions.
PostgreSQL enforces league rules.
`core/` shares calculations across the client, Edge, and tests.
Read the [architecture](docs/architecture.md) before you change a data path.

## Local development

Requires Node 22.12+, npm, Docker, and the Supabase CLI.

```sh
npm ci && cp .env.example .env
supabase start && supabase status -o env
```

Copy the local URLs and keys into `.env` (`EXPO_PUBLIC_API_URL` = local API URL + `/functions/v1/api`, `PANCAKE_SUPABASE_SECRET_KEY` = service key, plus a matching `PANCAKE_EDGE_INTERNAL_TOKEN`). Then run:

```sh
supabase functions serve --env-file .env
npm start
```

## Verification

Run `npm run check:gate` before opening a PR, `npm test` / `npm run test:db` while developing, and `npm run verify:launch` for isolated browser verification. See the [verification guide](docs/verification.md) and [verify-pancake](.claude/skills/verify-pancake/SKILL.md).

## Releases

Release the database first, then Edge, then merge the frontend.
A merge to main deploys the frontend on Vercel.
Follow the [release guide](scripts/release/README.md) and the [database runbook](supabase/RELEASE-DB.md).

## Documentation

| Guide | Use it for |
| --- | --- |
| [Architecture](docs/architecture.md) | Layers, screen views, cache, writes, workers, and the public API |
| [League rules](docs/roster-lifecycle.md) | Rosters, waivers, IR, taxi, trades, drafts, and playoffs |
| [Operations](docs/operations.md) | Scheduler, data sources, live scores, forecasts, and incidents |
| [Verification](docs/verification.md) | Local stack, checks, and evidence rules |
| [Interface design](docs/interface-design.md) | Tokens, shared controls, layout rules, and brand assets |
| [Release guide](scripts/release/README.md) | Release runner, build provenance, and migration history |
| [Database runbook](supabase/RELEASE-DB.md) | Current database release order and rollback |

## Public CLI

The `pancake` CLI reads public data from every league.
It needs no account or token.
The same data is readable without tools from the [public league pages](https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api/public/web).

```sh
npm install -g ./packages/pancake-cli
pancake describe
pancake leagues --json
```

The CLI uses the production Edge API by default; set `PANCAKE_API_URL` to override it.
The [public agent guide](https://pancakedynasty.vercel.app/agents.md) covers commands and schemas.
