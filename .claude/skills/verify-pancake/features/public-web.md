# Public league pages

Anyone can find a league by name and read every public CLI resource without signing in, JavaScript, or tools.
The pages are Markdown served by the `api` Edge function at `/public/web` and `/public/web/<resource>`, and show the same records as `/public/v2`.

## Sub-features

- `public-web-discovery` links the homepage's `noscript` block to the start page, which lists leagues and explains name search.
- `public-web-search` resolves a full name, a partial name, an ambiguous name, and a missing name.
- `public-web-parity` shows each resource with every filter, sort, direction, limit, and cursor exactly as JSON does.
- `public-web-privacy` never shows deleted leagues, account emails, invite codes, pending trades, notes, or claims.
- `public-read-limit` admits a fixed per-IP read budget for JSON, CLI, and page reads per minute, then returns 429 with `Retry-After`.

The league home links every shipped resource, including game logs and NBA games, season totals and recent form, weekly standings and the week calendar, league history, playoff brackets and seeds, season rules, dynasty rankings and pick values, draft order and swaps, completed trade terms, and rookie prospects.
The game log link opens week 1 because player game logs require a player or week filter.

## How to get to it (user POV)

- Open the homepage without JavaScript and follow Browse public leagues.
- Follow a league's League home link, then a resource link such as Standings or Schedule.
- Add `?query=NAME` to the leagues page to search.

## Driving it with agent-browser

Preconditions:

- A healthy disposable stack, any new checkout migration applied, and a rebuild.

Add synthetic fixtures in the disposable database: a second active league whose name contains the first one's name, a deleted league, and a pending-trade note.
Write every private value to a sentinel file in the evidence directory: account emails, invite codes, non-completed trade ids, claim ids, the note, and the deleted league's name.

```sh
node tools/verify/public-web.mjs --api="$E2E_API_BASE_URL" --frontend="$E2E_FRONTEND_URL" \
  --name='<league name>' --ambiguous='<text both active names contain>' --missing='Nonexistent Club' \
  --forbid-file="$EVIDENCE/private-sentinels.txt" --limit-ip=198.51.100.40 --receipt="$EVIDENCE/public-web-receipt.json"
```

The tool follows the homepage link, runs the four searches, and compares every page with its JSON source per resource, filter, sort, direction, limit, and cursor.
It fails if any sentinel appears in any response.
Against production the tool waits out 429 responses.

## Gotchas

- Keep the receipt, the sentinel file, and a copy of the start, search, league home, and standings pages.
- With `--allow-skips`, name the missing public data in the report.
- A sentinel-free response proves privacy only for the values you seeded.
