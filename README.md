<img src="assets/images/pancake_logo.png" alt="Pancake" width="112">

# Pancake

Dynasty fantasy basketball, built for your iPhone.

Pancake runs dynasty leagues with persistent rosters, future draft picks, startup auctions, and rookie drafts. Managers set daily lineups, place scheduled FAAB claims, and make multi-team trades. The app shows live scores, matchup forecasts, and trade estimates, and installs as an iPhone PWA with web push notifications.

## Stack

The client is a React PWA built with Vite and React Router, with TypeScript. Components render DOM elements styled with CSS Modules; see [the component guide](docs/frontend-migration.md). Supabase provides Auth, Realtime, PostgreSQL, and Deno Edge Functions. PostgreSQL enforces league rules; the client shows results and never decides legality. `core/` shares calculations across the client, Edge, and tests.

## Local development

Requires Node 26 (see `.nvmrc`), npm, Docker, and Supabase CLI 2.122 or newer.

```sh
npm ci && cp .env.example .env
supabase start
supabase functions serve --env-file .env
npm start
```

Fill `.env` from `supabase status -o env`; `.env.example` names each value.

## Guides

- [Verification](docs/verification.md): run `npm run check:gate` before opening a PR.
- [Releases](scripts/release/README.md): follow the [database runbook](supabase/RELEASE-DB.md), then deploy Edge and merge the frontend. Merging to main deploys the site on Vercel.
- [Operations](docs/operations.md): scheduler, data sources, live scores and forecasts.

## Public CLI

[Install the read-only CLI](packages/pancake-cli/README.md) to browse leagues, scores, schedules and player data without signing in. Run `pancake describe` for the current resources and filters. The CLI uses production by default; set `PANCAKE_API_URL` and `PANCAKE_WEB_URL` for local reads.

Without the CLI, open the [public league pages](https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api/public/web) or the [agent guide](https://pancakedynasty.vercel.app/agents.md).
