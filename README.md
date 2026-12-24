<img src="assets/images/pancake_logo.png" alt="Pancake" width="112">

# Pancake

Dynasty fantasy basketball, built for your iPhone.

Pancake runs dynasty leagues with persistent rosters, future draft picks, startup auctions, and rookie drafts. Managers set daily lineups, place scheduled FAAB claims, and make multi-team trades. The app shows live scores, matchup forecasts, and trade estimates, and installs as an iPhone PWA with web push notifications.

## Stack

The client is a React PWA built with Vite and React Router, with TypeScript. Components still render through React Native Web while they move to DOM elements and CSS Modules; see [the migration guide](docs/frontend-migration.md). Supabase provides Auth, Realtime, PostgreSQL, and Deno Edge Functions. PostgreSQL enforces league rules; the client shows results and never decides legality. `core/` shares calculations across the client, Edge, and tests.

## Local development

Requires Node 26 (see `.nvmrc`), npm, Docker, and Supabase CLI 2.122 or newer.

```sh
npm ci && cp .env.example .env
supabase start
supabase functions serve --env-file .env
npm start
```

Fill `.env` from `supabase status -o env`; `.env.example` names each value.

## Verification

Run `npm run check:gate` before opening a PR. See the [verification guide](docs/verification.md).

## Releases

Release the database first, then Edge, then merge the frontend. A merge to main deploys the frontend on Vercel. Follow the [release guide](scripts/release/README.md) and the [database runbook](supabase/RELEASE-DB.md).

## Documentation

[Operations](docs/operations.md) covers the scheduler, data sources, live scores, and forecasts.

## Public CLI

The `pancake` CLI reads public data from every league, including game logs, league history, playoff brackets, dynasty values and draft order, and needs no account or token. The same data is readable without tools from the [public league pages](https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api/public/web).

```sh
npm install -g ./packages/pancake-cli
pancake describe
pancake leagues --json
```

The CLI uses the production Edge API by default; set `PANCAKE_API_URL` to override it. The [public agent guide](https://pancakedynasty.vercel.app/agents.md) covers commands and schemas.
