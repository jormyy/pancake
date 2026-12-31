# League

League provides standings, schedule, activity, draft tools, picks, settings, and season history.

## Sub-features

- `league-standings` shows team positions and opens team rosters.
- `league-schedule` shows weekly matchups and opens matchup details.
- `league-past-scores` shows every team's stored total through a past matchup's Other matchups strip.
- `league-activity` shows public league events and pagination.
- `league-settings` shows rules, invite code, waiver order, and commissioner controls.
- `league-picks` shows future pick ownership.
- `dynasty-pick-calendar-years` repairs the approved legacy pick years and preserves traded ownership and frozen references.
- `league-bracket` shows playoff matchups.
- `league-history` shows completed Pancake seasons, final standings, and season statistics.
- `league-trade-history` shows every distinct completed trade, a per-manager trade counter for the selected season, and an all-season counter.

## How to get to it (user POV)

- Select League for Standings. Schedule and Playoffs are the other primary tabs.
- On Standings below 560 px, use the League tools row for Picks, Draft, History, Activity or Settings. Wider screens keep More below the standings.
- Select a team in Standings or a matchup in Schedule.
- Settings → bracket or commissioner settings.
- History → the completed season named in `fixture.json`, then Trade History.
- For `dynasty-pick-calendar-years`, switch to Draft year verification, then select League → Picks → All and Traded.

## Driving it with agent-browser

Preconditions:

- Require the active league and current matchup. History requires a completed Pancake season with final standings and statistics.

- **Standings.** Select League and snapshot `League sections`. Select Standings and require all seeded teams. Select the opponent and compare its roster.
- **Schedule.** Select Schedule. Require the current week in view with a Now badge, and outcome plus both scores in fixed right-aligned columns with whole numbers. Open the current week’s matchup and require both teams, date range, scores, and day controls.
- **Past scores.** Select Schedule, then a completed week. Scroll to Other matchups and swipe through every team. Compare totals with stored matchups. Open another team's card. Return to Schedule and repeat with a different completed week.
- **Activity.** Select Activity. Read the visible events and exercise Load more when present. Compare their order and contents with stored transactions.
- **Activity player profiles.** Run `node tools/verify/seed-activity-moves.mjs "$EVIDENCE"` once per run; it adds a recent claim and drop for the signed-in manager and for `otherMemberId`, and writes `activity-moves.json`. At 390×844 touch, select Activity and tap each of the four players (`View <name> stats`). Require the player profile for that exact player, with the URL `profilePath`, then return with the visible Back control to Activity. Repeat at 375×812.
- **Settings.** Select Settings. Require rules, invite code, and waiver order. Open commissioner controls as the owner, change one reversible setting, save, reopen, and compare stored league settings.
- **Picks and bracket.** Select Picks and confirm future ownership against stored picks. Require each round in slot order, by the draft order's slot once set and the projected slot until then, with a gap between years and a heavier rule between rounds; at 1440×1000 a band names each year in place of the gap. Open Bracket from Settings and follow a matchup.
- **History.** Select History and require the `pastSeasonYear` from `fixture.json`. Open it and compare final positions and statistics with `fixture.json.history`. Return with All seasons.
- **Trade History.** At the top of History, select Trade History. Without another tap, require the manager table with an in-progress current-season column and an all-seasons column, plus the current season's trades newest first. Compare every count with `fixture.json.tradeHistory`. The current-season totals, per-manager counts, all-season totals, and the selected past season’s counts must match; pending, rejected, withdrawn, vetoed, expired, and other-league trades must not appear. Require the teams and received players/picks on each row, and state that all seasons means every season played in Pancake. Tap `pastSeasonYear` once and require the first column and the trade list to change; the all-seasons column stays. Switch back to Winners and require the season list unchanged. At 375×812 confirm the season switch scrolls inside its own row without sideways page scroll and trade cards have no horizontal overflow.
- **Fixture.** `tools/verify/fixture.mjs` prepares completed two-team and three-team trades in the current season, one trade in `pastSeasonYear`, the excluded statuses, and trades in another league; `enrich.mjs` adds one completed pick trade and one completed three-team trade in the current season. Launch fails unless the seeded completed trades and all-season counts are present before enrichment; `fixture.json.tradeHistory` states the final counts after it.
- **Widths and return.** Run `node tools/verify/league-tools.mjs "$EVIDENCE"` against the launch fixture. Repeat with 20 teams for the scroll check. Both roles use touch at 375×812 and 390×844, then a mouse at 1440×1000. On phones require one tap without scrolling from Standings, then focus on League sections. Sort points for ascending, scroll down, open Picks and return. Require the same sort, bounded offset and focus on Picks. On desktop keep the More card.
- **Accessibility and failures.** Follow the primary tabs with arrow keys, then Tab through each tool. Activate with Enter or Space. Check the announced section, visible focus, 200% text wrapping, long names and 44 px targets. Hold the standings read: tools must work independently. Fail a read and retry, checking that Back remains available. Go offline with and without a saved section. Check nested returns, new visits and identity changes separately.

### Dynasty pick calendar years

Use a disposable stack and the filtered before-snapshot supplied for the approved repair.
It contains league, pick and member UUIDs, years, rounds and usage state, with no production users or personal data.
Never restore a production backup or borrow production credentials for this journey.

```sh
node tools/verify/pick-years.mjs "$EVIDENCE" prepare "$FILTERED_PICK_BEFORE"
node tools/verify/pick-years.mjs "$EVIDENCE" apply
node tools/verify/pick-years.mjs "$EVIDENCE" rollback "$REVIEWED_PICK_ROLLBACK"
node tools/verify/pick-years.mjs "$EVIDENCE" check
node tools/verify/run.mjs rebuild "$EVIDENCE"
node tools/verify/run.mjs webkit "$EVIDENCE"
node tools/verify/pick-years.mjs "$EVIDENCE" drive after
```

Preparation creates deliberately wrong-year picks from the approved UUID identities and synthetic local users, reproduces the fixture’s ownership differences, and adds a sentinel league when the stack has none so the missing-target refusal and other-league preservation use real data.
A frozen quote, nested history snapshot, block listing and value cache exercise dependent state.
The helper refuses an existing target fixture and any database except the recorded loopback instance.

`apply` proves the missing-target and drift refusals in rolled-back transactions, then applies the migration or replays the repair on a fresh install and checks every row: one-year shifts, unchanged traded owners and other columns, intact trade/block identities, corrected references and markers, and unchanged root season years and labels. A second execution must produce identical state and the same receipt timestamp.
`rollback` tests the reviewed reverse SQL, restores the exact before-state, and leaves derived caches expired.
`check` runs the calendar, generation, rollover, rookie, trade-window and valuation recipes plus focused Edge tests against this owned stack. Run the opt-in `harness` for the database-backed future-pick chain.

`drive after` signs in through visible controls in WebKit at 390×844, 375×812 and 1440×1000.
It selects the fixture league, opens Picks, selects All, and requires the full 2027–2031 window.
Traded must contain all seven expected original/current owners with their corrected years.
The journey saves screenshots, accessibility snapshots and viewport receipts; phone widths use touch, desktop uses mouse.

An ordered upgrade can run `drive before` before applying the migration; its old application and database must show all 150 picks in 2028–2032.
A current-head fresh installation already uses the corrected window, so use the stored before-state for that precondition instead of crediting an old-source screenshot as final-head proof.

Keep `pick-years-before.json`, `pick-years-after.json`, `pick-years-repeat.json`, `pick-years-rollback.json`, `pick-years-restored-candidate.json`, `pick-years-migration-receipt.json`, recipe logs and the after-UI receipt.
Run normal cleanup and prove the screenshots and after-UI receipt survive unchanged.
Run `node tools/verify/pick-years.mjs "$EVIDENCE" catalog` on both instances, then `node tools/verify/pick-years.mjs "$EVIDENCE" retained <other evidence dir>`; it fails unless the proof files remain and both catalogs match.
Then run `node tools/verify/pick-years.mjs "$EVIDENCE" attest` on the fresh instance to regenerate the required repository attestations from its local database.

A missing filtered snapshot or reviewed rollback is a failed precondition, not a skipped proof.
The fixed repair accepts only its recorded league and exact before-state; do not weaken its guard to fit another fixture.
Production application, live reconciliation and release remain supervisor actions.

## Gotchas

- Activity shows transactions. History shows completed Pancake seasons.
- Require `completedPastSeason: true` and the matching final matchup before testing History.
- No playoff fixture means bracket population remains unverified.
- Do not count imported non-Pancake seasons as eligible history.
