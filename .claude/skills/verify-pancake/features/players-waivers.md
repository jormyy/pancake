# Players and Waivers

Managers find players, inspect rankings and news, and submit or revise waiver claims.

## Sub-features

- `players-search` searches and filters players.
- `players-rankings` changes rankings, statistics, and season views.
- `players-team-rankings` narrows dynasty rankings to one league team's roster.
- `players-news` opens player news and marks rostered players as `Your team`.
- `players-compare` compares any two players on every stored stat, bio and current detail over a shared or separate period, and replaces either player.
- `waiver-claim` submits a claim with a FAAB bid.
- `waiver-manage` edits or cancels a pending claim.
- `waiver-claim-profile` opens the claimed and dropped players' profiles from a claim.
- `waiver-result-dates` shows each finished claim's result date.
- `waiver-roster-hold` warns when an accepted trade needs the roster spot a claim would take.
- `waiver-full-roster` lets a claim to a full active roster go without a drop; the waiver run fails it only if no spot opened first.

## How to get to it (user POV)

- Select Players from the main navigation.
- Select a player’s claim action from search, a quick view, or the full player page.
- Open pending waivers from the app’s waiver view or Home waiver summary.
- Legacy `/dynasty` bookmarks lead to Players rankings.
- Select Compare in the Players sections control; `/players?section=compare&a=<id>&b=<id>` restores a pair.

## Driving it with agent-browser

Preconditions:

- Require an available player, sufficient FAAB, roster capacity or a legal drop, and the pending waiver fixture.

- **Search.** Select Players. Run `BROWSER fill '[aria-label="Search players"]' 'Player052'`. Require only matching rows.
- **Search scroll.** Search `pl` so matches overflow the screen, then scroll with real input until the list stops moving. Require the last match visible and selectable with the query unchanged, in Players search and the Compare picker, at 390×844 touch and 1440×1000 wheel. The wrapper's `mouse wheel` and `scroll` do not move inner scroll containers; drive Playwright with CDP `Input.synthesizeScrollGesture` (touch) or `page.mouse.wheel` instead.
- **Filters.** Run `BROWSER click '[aria-label="Show filters"]'`. Snapshot Availability, Position, Team, Health, Game today, Experience, Draft Age, Sort, Statistics, and Season. Change one, require filtered rows, then choose `Clear all filters`.
- **Return from a profile.** Set filters and type a search in Players and Saved, pick a view, team and search in Rankings, and scroll each list. Open a player, go back with the app button and with the browser's, and require the same filters, search text, results and scroll position. Switching to Home and back must keep them too.
- **Draft Age.** The default seed has no birthdays. Prepare disposable waiver entries using the bios in `tests/db/players-draft-age.sql`, with recorded game stats and a taxi-eligible player with known career games. From Waivers choose `Find a player to claim`, open Filters and set Availability to On waivers. Select Draft Age → Before 19. Require LeBron James, Cooper Flagg and Devin Booker in that order. Each row keeps FP, minutes and any applicable taxi game count, without `Drafted at` details. Before 20 also includes Bradley Beal (drafted on his 19th birthday), Anthony Edwards and Bronny James. Neither cutoff includes undrafted players or missing dates. Switch Draft Age to All to restore the previous sort, then Clear all to restore free agents.
- **Team logos.** Open `Team: All`. Require 30 `[role=checkbox]` choices, each with its code and a loaded `img` whose ESPN source matches that code (`GSW`→`gs`, `NOP`→`no`, `NYK`→`ny`, `SAS`→`sa`, `UTA`→`utah`, `WAS`→`wsh`); `naturalWidth > 0` rules out broken logos. Select `ATL`, choose Done, and require only `ATL ·` rows; reopen, choose `Clear teams`, and require the unfiltered count.
- **Sections.** Use the Players sections control to visit Rankings and News. Require ranked rows and news cards or an explicit empty state.
- **League team.** In Rankings, open `League team: All teams` and require every league team, yours first and marked `(you)`. Pick another team and require only that team's rostered players, in ranking order, with a count of rostered players the view does not list. Search within the team, switch views, then pick `All teams` and require the full list.
- **Compare.** Seed `node tools/verify/seed-compare.mjs "$EVIDENCE"` and read its printed expected values and `compare-fixture.json`. Choose Compare; the empty player 1 slot becomes the search field `[aria-label^="Search players to compare"]`. Fill it and choose `Compare <name>`; player 2's slot becomes the search field. Require both slots, default period `This season`, one shared line for the season and coverage (for example `2024-25 · 80 of 82 scheduled games recorded`), and each player's own `70 G · Oct 22 – Apr 13` beneath their column. Require six groups, all open and in this order: Per game (FP first, then GP, then GS), Shooting, `Rebounds, fouls, +/− & games`, Totals, Current, Bio. Each group must collapse on its own. Require `GS` directly after `GP` as a whole number; player 1 shows the printed nonzero `gamesStarted` for each period and player 2 shows `0` while its `GP` is above `0`. Require Bio and Current to say `Today`; age shows the birthdate, height is feet-inches, draft shows year, round and pick or `Undrafted`.
- **Compare periods.** Open the shared period control with `[aria-label^="Period"]` and require This season, Past 7 days, Past 15 days, Past 30 days, All records, Rookie season, every season either player has records for, and Custom dates. Choose Custom dates, fill the native date fields with the printed cross-season span, and require the inclusive game count and totals. Turn on `Separate periods`, choose a different period for each slot with `[aria-label^="Player 1 period"]` and `[aria-label^="Player 2 period"]`, and require each column's own full span and game count. The shared line must disappear when the seasons differ. With the seeded drafted and undrafted players choose `Rookie season` for both; require the drafted rule (draft year + 1) and the experience rule (current season − years) and `Pancake has no records for <season>` because that season has scheduled but unrecorded games. Without opening anything, require FGM-FGA, FG%, 2PM-2PA, 2P%, 3PM-3PA, 3P%, FTM-FTA, FT%, eFG%, TS%; OREB, DREB, PF, +/−, DD, TD, DNP, teams; and whole-number totals with GP. Cross-check the seeded numbers: missing steal shows a visible partial marker and `in 2 of 3 games` in the accessible label, a zero-point game shows `0.0`, the zero-attempt three-point split shows `—` with `0 attempts`, the no-games player shows `No games in this span`, and the current season span says `through <date>, latest saved game`. Restore `/players?section=compare&a=<id>&b=<id>&p=<code>` and `pa`/`pb` links from `compare-fixture.json`.
- **Compare speed.** At 390×844 and 375×812, each slot is one 46px row. It shows the Matchups-style name (`S. Gilgeous…`), team and position, plus a `Change` part at least 44px wide. The accessible labels keep full names (`Open <full name>`, `Change <full name>`). During a replacement the active slot becomes the search field with `Cancel replacing <full name>`, and the other slot stays filled. Cancel restores the slot. Require a pair in 3 taps and 2 typed searches and a replacement in 2 taps and 1 typed search, with no scrolling to reach the slots, period control or Per game rows. Require no document overflow. At 1440×1000 require full names and the small player photo. On an installed iPhone app (see `pwa.md` Standalone simulator), with the keyboard open, require at most 57px between the slot top and the first result, at least 5 full result rows above the keyboard, and the keyboard to stay open when search moves from slot 1 to slot 2.
- **Team news.** Seed `node tools/verify/seed-usability.mjs "$EVIDENCE"`. In All news require only the printed rostered item to show `Your team` and the accent edge, with every item still in published order. Switch to My players and require the rostered feed.
- **Recent results.** After `node tools/verify/seed-usability.mjs "$EVIDENCE"`, run `node tools/verify/waiver-results.mjs "$EVIDENCE"`. Require the printed processed dates on Succeeded and Failed: outbid. The successful claim and its Drop profile should sit side by side with separate 44 px targets. Open each and return to Waivers. The failed result without a drop uses the full width. Check that long names and reasons wrap and that large text stacks before the targets collide. Pending claims keep `Processes <date>`.
- **Claim.** Open Player052 and choose its visible Claim action. Require Waiver Claim. Run `BROWSER fill '[aria-label="FAAB bid amount"]' '2'`. Choose a legal drop if requested, then run `BROWSER click '[aria-label="Submit waiver claim"]'`.
- **Persist.** Require the pending claim in the waiver view and a matching `waiver_claims` row with bid 2. Reopen it, change the bid, and choose `Save waiver claim`.
- **Claim profiles.** In Waivers, choose `View <claimed player> stats` and require `/player/<waiver_claims.player_id>` with that player's heading, then Back to Waivers. Add a drop with `Edit claim and drop`, choose `View <dropped player> stats` under `Drop`, and require that player's page. Require pending claims unchanged in `observe.mjs`. Cancel, bid, reorder, and edit stay separate controls.
- **Cancel.** Use the claim’s visible cancel control and confirm. Require its removal from pending claims and terminal stored status.
- **Full roster.** With the active roster full and no roster hold, open a claim. Require `DROP A PLAYER (optional)`, the note `Your active roster is full. Without a drop, this claim goes through only if a spot opens before it processes.`, and an enabled `Submit waiver claim`. Submit without a drop and require a pending `waiver_claims` row with no `drop_player_id`. Picking a drop hides the note. [Auto Lineup IR](auto-lineup-ir.md) Nightly order shows how the run decides it.
- **Roster hold.** Seed `node tools/verify/seed-trade-roster-holds.mjs "$EVIDENCE" --case=free-agent-pool`. Submit a claim without a drop and require the immediate roster-hold warning before submit; add a drop and require the claim to be accepted. A held three-team offer where another team has not accepted offers Undo acceptance; tapping it and confirming removes that conflict and clears only your `accepted_at`. A two-team held offer you proposed says to withdraw and shows no Undo. Seed `--case=waiver-before-hold`, run the waiver processor, and require the claim to fail with the roster-hold message, no FAAB or priority change, and the next claim to proceed.
- **Narrow view.** Repeat filters and claim review at 375×812. Require the submit action to remain reachable.

## Gotchas

- Pending claims reserve FAAB. An available balance can differ from the total budget.
- IR and taxi destinations have separate eligibility rules.
- News needs a news fixture to prove a populated list. An empty state does not prove article navigation.
- A free-agent add and a waiver claim have different outcomes. Record which path the UI chooses.
