# Pancake verification map

This map owns user-facing journeys for the real Pancake PWA.
Run the [skill](../SKILL.md) first and keep its evidence directory.

## Baseline preconditions

- The stack is healthy and the exported app shows the seeded signed-in team.
- `fixture.json` names the current week, manager, opponent, bench player, and free player.
- Both teams have starters, bench, IR, and taxi players.
- The league has a current matchup, a pending trade, and a pending waiver claim.
- A completed past season supplies history; the startup auction is completed for season play.

## Driving conventions

- `BROWSER` below means `tools/verify/browser.sh "$EVIDENCE"`.
- Take dynamic names, dates, and refs from a fresh `snapshot -i`; prefer exact names and `aria-label` selectors.
- Entry points are separate coverage obligations; a deep link does not prove navigation from a tab or sheet.
- Save before, action, and after screenshots, plus a full snapshot; for mutations, observe stored state before and after.
- Recreate the disposable run after destructive journeys.

## Proof and failure reporting

Record the feature ID, entry point, viewport, expected result, actual result, and artifact names.
Check content, selected state, persistence, and stored changes where applicable.
Report missing data as a failed precondition; never narrow a journey to make it pass.
Do not claim iOS home-screen behavior from Chromium viewport checks.

## Features

| Area | Coverage |
| --- | --- |
| [Sign-in](sign-in.md) | Sign-in, invalid input, sign-up, sign-out, restoration |
| [Home](home.md) | Matchup, day selector, team/player access |
| [Roster](roster.md) | Starters, bench, IR, taxi, other-team roster |
| [Lineup](lineup.md) | Start, Auto, Bench pins, day selection |
| [Auto Lineup IR](auto-lineup-ir.md) | IR seeding, background and screen triggers, notices, manual swap |
| [Weekly roster floor](roster-floor.md) | Floor seeding, background trigger, counts, repeat run, roster screen |
| [Players and Waivers](players-waivers.md) | Search, filters, rankings, news, claim/edit/cancel |
| [Trades](trades.md) | Builder, multi-team, offers, analyzer, block, history |
| [League](league.md) | Standings, schedule, activity, settings, history, bracket, picks, guarded dynasty calendar-year repair |
| [Player](player.md) | Profile, statistics, season picker, news, roster actions |
| [Drafts](draft.md) | Auction, rookie draft, mock rooms, draft board |
| [Settings](settings.md) | Profile, theme, notifications, desktop Web Push delivery, create/join, password |
| [PWA](pwa.md) | Update, offline banner, recovery, standalone limitations |
| [Public league pages](public-web.md) | No-JavaScript discovery, name search, CLI parity, privacy, read limit |
| [Design system](design-system.md) | Shared type and spacing, flat backdrop, safe areas, 44px targets, fixed journeys |
