# Players and Waivers

Managers find players, inspect rankings and news, and submit or revise waiver claims.

## Sub-features

- `players-search` searches and filters players.
- `players-rankings` changes rankings, statistics, and season views.
- `players-news` opens player news and marks rostered players as `Your team`.
- `players-compare` puts two players side by side, marks the leader per metric, and replaces either player.
- `waiver-claim` submits a claim with a FAAB bid.
- `waiver-manage` edits or cancels a pending claim.
- `waiver-claim-profile` opens the claimed and dropped players' profiles from a claim.
- `waiver-result-dates` shows each finished claim's result date.
- `waiver-roster-hold` warns when an accepted trade needs the roster spot a claim would take.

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
- **Filters.** Run `BROWSER click '[aria-label="Show filters"]'`. Snapshot Availability, Position, Team, Health, Game today, Experience, Sort, Statistics, and Season. Change one, require filtered rows, then choose `Clear all filters`.
- **Sections.** Use the Players sections control to visit Rankings and News. Require ranked rows and news cards or an explicit empty state.
- **Compare.** Choose Compare, then (if the search is not already open) `Choose player 1`, fill `[aria-label^="Search players to compare"]`, and choose `Compare <name>`; the picker moves to player 2. Require both slots, the period label, and one row per metric with the leader emphasized. Choose `Change <name>` on either slot and require only that slot to change. Cross-check each value against the same player's Players row and profile: averages one decimal, games whole, missing `—`, zero `0` or `0.0`. Repeat at 390×844 WebKit and 1440×1000.
- **Team news.** Seed `node tools/verify/seed-usability.mjs "$EVIDENCE"`. In All news require only the printed rostered item to show `Your team` and the accent edge, with every item still in published order. Switch to My players and require the rostered feed.
- **Result dates.** Open Waivers. Require `Succeeded · Dec 6` and `Failed: outbid · Dec 4` from the printed processed dates; pending claims keep `Processes <date>`.
- **Claim.** Open Player052 and choose its visible Claim action. Require Waiver Claim. Run `BROWSER fill '[aria-label="FAAB bid amount"]' '2'`. Choose a legal drop if requested, then run `BROWSER click '[aria-label="Submit waiver claim"]'`.
- **Persist.** Require the pending claim in the waiver view and a matching `waiver_claims` row with bid 2. Reopen it, change the bid, and choose `Save waiver claim`.
- **Claim profiles.** In Waivers, choose `View <claimed player> stats` and require `/player/<waiver_claims.player_id>` with that player's heading, then Back to Waivers. Add a drop with `Edit claim and drop`, choose `View <dropped player> stats` under `Drop`, and require that player's page. Require pending claims unchanged in `observe.mjs`. Cancel, bid, reorder, and edit stay separate controls.
- **Cancel.** Use the claim’s visible cancel control and confirm. Require its removal from pending claims and terminal stored status.
- **Roster hold.** Seed `node tools/verify/seed-trade-roster-holds.mjs "$EVIDENCE" --case=free-agent-pool`. Submit a claim without a drop and require the immediate roster-hold warning before submit; add a drop and require the claim to be accepted. A held three-team offer where another team has not accepted offers Undo acceptance; tapping it and confirming removes that conflict and clears only your `accepted_at`. A two-team held offer you proposed says to withdraw and shows no Undo. Seed `--case=waiver-before-hold`, run the waiver processor, and require the claim to fail with the roster-hold message, no FAAB or priority change, and the next claim to proceed.
- **Narrow view.** Repeat filters and claim review at 375×812. Require the submit action to remain reachable.

## Gotchas

- Pending claims reserve FAAB. An available balance can differ from the total budget.
- IR and taxi destinations have separate eligibility rules.
- News needs a news fixture to prove a populated list. An empty state does not prove article navigation.
- A free-agent add and a waiver claim have different outcomes. Record which path the UI chooses.
