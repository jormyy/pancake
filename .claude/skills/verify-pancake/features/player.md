# Player screen

Player pages show statistics, projections, games, news, league history, and available roster actions.

## Sub-features

- `player-identity` preserves the selected player’s identity.
- `player-stats` changes statistics season and displays projections.
- `player-games` expands recent game statistics.
- `player-actions` offers legal claim, drop, or trade actions.
- `player-save` saves or unsaves the player from the full page header.
- `player-history` expands league history and news.
- `player-birthday` badges the player photo and says the birthday age on the birthday.
- `player-rank-source` explains the stored dynasty rank on tap.
- `trade-player-stats` opens profiles from all trade views and restores trade state on Back.

## How to get to it (user POV)

- Open a player from Home, Roster, or Players.
- Follow the quick-view action to the full player page.
- Open a saved `/player/<id>` link.
- Tap a trade player name, photo, or row.

## Driving it with agent-browser

Preconditions:

- Require a rostered player and a free player. Populated statistics need game-stat and projection fixtures.

- **Identity.** Run `BROWSER click '[aria-label="Open E2E Player001"]'` from Roster, then choose `View E2E Player001 player page`. Require the same name, team, and position.
- **Stats.** Snapshot the season and statistics controls. Select another available season, then return. Keep focus on the season, with the same player name and no stale previous-season values. Check all ten league averages.
- **Games and news.** With at least 15 games, check the first 10 on phones or 12 on wider screens. Open a row by touch and keyboard, check the full box score including FG, FT and plus/minus, and close back to the same row and offset. Require DNP only once with no invented stats. Expand, page and collapse the log. Check News and League history, including Load More.
- **Player info.** In the summary above the statistics, check the availability alongside or above the row joining age and experience with the `Dynasty rank #N` control by `·`, so the rank matches the age and experience font, weight, color and baseline. A missing rank leaves no trailing separator, and missing age and experience leave no leading separator. Then require `Taxi: N GP` text when taxi applies, then listed size and draft or `Undrafted`. Omit unknown parts. Below size and draft, require the latest measured NBA.com combine wingspan (Jaylen Brown: `Wingspan 6′11.75″`). Open a player without a measurement (Nikola Jokić) and require no wingspan row or placeholder. FP/G stays the first highlighted statistic.
- **Rank source.** Tap `Dynasty rank #N`. Require the sheet to name the source from the stored field, the points-league horizon, that Pancake does not compute it, and the last update date.
- **Birthday and news.** Seed `node tools/verify/seed-usability.mjs "$EVIDENCE"`. Open the printed birthday player and require the birthday label on the photo and `Turns N today` in the summary. Expand News and require each item's event date from `published_at` beside its source.
- **Actions.** On a free player, choose Claim and require the same player in Waiver Claim. On a rostered player, inspect only the actions legal for the current manager.
- **Save.** On an unsaved free player's full page choose `Save <name> to saved list`. Require the selected bookmark, reload and require it still selected, then go Back to Players → Saved and require exactly one row for that player; query `player_watches` for one row for that league, member and player.
- **Deep link.** Copy the observed player URL, reopen it, and require the same player page after reload.
- **Widths.** Capture statistics and actions at both widths; check the final table column and bottom action.

The `trade-player-stats` journey in [Trades](trades.md) owns the profile round trip from trade rows, photos, and names, including Back restoring selections and Add/Remove leaving the trade view.
The automated WebKit result does not prove physical iOS Safari or installed PWA behavior.

## Gotchas

- The extended seed includes two statistics seasons and local news for Player001 and Player052.
- Wait for the selected season’s rows before comparing values. Show all reveals the rest of the loaded games before Load more games fetches another page.
- A quick view is not the full player page; exercise both.
