# Trades

Managers build offers, review assets, analyze trades, and manage received or sent offers.

## Sub-features

- `trade-build` builds and reviews a two-team offer.
- `trade-multi` adds participants and routes assets.
- `trade-offers` accepts, rejects, counters, or withdraws an offer.
- `trade-analyze` compares assets and projected impact.
- `trade-history` filters all seasons by status and participation, searches across pages, and opens details.
- `trade-block` manages trade-block listings.
- `trade-player-stats` opens existing profiles and keeps selection separate.
- `trade-roster-holds` warns about, undoes, and releases the roster room an accepted trade needs.
- `trade-grouping` shows Propose Trade and Review grouped by receiving team and keeps the builder steady while editing.
- `trade-picker` shows age and experience in the Add players, picks or FAAB picker, keeps it open across player Adds and Removals until closed, and keeps the built trade when a player's page opens.

## How to get to it (user POV)

- Trades → Propose trade.
- Other team roster → Propose trade with this team, or Request on an eligible draft pick.
- Trades → an offer card → its details or analyzer.
- Trades → History, Analyzer, or Trade block through Trade sections.
- Tap a player name, photo, or row; use the adjacent Add/Remove control to change selection.

## Driving it with agent-browser

Preconditions:

- Require the pending trade fixture and two managers with tradable players and picks.
- Require the completed two-team and multi-team fixtures for history. Use a fresh disposable offer for acceptance.

- **Build.** Run `BROWSER click '[aria-label="Propose trade"]'`. Choose a partner with `Choose a team to trade with`, then one offered and one requested asset from fresh snapshots.
- **Roster request.** In League standings, open a rival with two acquired picks in the same year and round. Request one by its slot and original team. Require only that pick from the current owner under You get, no offer and disabled Review. Remove it, open a player and return, then reload. Require that it stays removed. Request it again in a fresh visit, add an offer and check the same pick and directions in Review. No offer or notification should exist for this draft until Send. Confirm the stored pick IDs and directions after Send, with ownership unchanged.
- **Review.** Run `BROWSER click '[aria-label="Review trade proposal"]'`. Require both team names, directions, player names, and any FAAB or picks.
- **Submit.** Select the visible submit button once. Require the new Sent offer and its stored trade/assets. Reopen to confirm terms.
- **Multi-team.** Add a third participant with `Add another team to this trade` (or `Add team`), choose the team in the `Trade with` sheet, route assets, and require the correct recipients in review before submitting.
- **Received offer.** Sign in as the generated recipient through the real form. Open the card, inspect all terms, then exercise Counter or Reject. Require a changed offer/status in the database.
- **Acceptance.** On a fresh legal offer, accept and verify terminal status plus transferred roster assets. Reload both teams before declaring success.
- **Multi-team partial acceptance.** Seed with `node tools/verify/seed-trade-acceptance.mjs "$EVIDENCE" --full='E2E Team 3' --mode=net-plus-one --plan=drop`. Team 1 proposes, Team 2 is the middle team, Team 3 is at its roster limit. Sign in as Team 2 (`BROWSER login 1`) and accept. Require `pending`, Team 2 `accepted_at` set, Team 3 `accepted_at` null, no roster change. Sign in as Team 3 (`BROWSER login 2`) and accept. Require `accepted`, then complete with `psql "$SUPABASE_DB_URL" -c 'select public.process_due_accepted_trades_atomic()'`. Require the sent player on Team 3, the planned drop gone, FAAB moved, and every team at or under its limit.
  With `--plan=none` the last acceptance must fail with `E2E Team 3: Regular roster is 1 over the limit of <n>` and move nothing. A repeated acceptance reports that the trade is no longer pending. `--mode=net-neutral` sends one player back, so the full team needs no plan.
  Seeding is setup, not proof. Proof is `observe.mjs` stored state for `trades.status`, `trade_participants.accepted_at` and `drop_player_ids`, `roster_players` counts, and `roster_transactions`; `faab_balances` needs a direct query because `observe.mjs` does not read it.
  The app disables Accept for an over-limit last team and shows `Invalid roster • 1 over roster limit (17/16)`. Prove the server rule with a direct POST of `{"memberId":"<full team>","dropPlayerIds":[],"rosterMoves":[]}` to `$E2E_API_BASE_URL/trades/<id>/accept` with the participant token and an `x-request-id`; expect 409 with the same roster message and an unchanged trade. Prove the failure first on the unfixed stack: tap Accept and poll the page text for `over the limit` every 125 ms, because the toast is transient.
- **Withdraw.** Sign in as proposer and withdraw a pending offer. Require it to leave pending views.
- **Undo acceptance.** Shown on the offer card and in the roster-spot warning only for a pending trade with three or more teams, after you accept and while another team has not. Two-team offers show Edit and Withdraw only, and their roster-spot warning says to withdraw the offer with no button. When it appears beside Edit and Withdraw, all three share one row at 320 px. The request carries the offer version; the database rechecks under the trade lock and rejects a replaced offer, an old version, a two-team offer, an offer every team accepted, and a caller who has not accepted, each with 409 and no change. A successful undo clears your `accepted_at` and raises the offer version, so an Accept sent for the earlier version gets 409 and changes no answer or saved drop. The button leaves at once after your undo, after another team edits the offer, and after the last team accepts. Seed a three-team offer you accepted, a three-team offer you proposed, a two-team sent and received offer, and an all-accepted offer, and check 390, 375 and 320.
- **Roster holds.** Seed with `node tools/verify/seed-trade-roster-holds.mjs "$EVIDENCE" --case=three-team`. The near-full team has accepted and the middle team has accepted. Sign in as the full team, open the offer, and require the roster-hold warning to name the accepted trade. Add a drop and accept; require `accepted` and the planned drop. Before the full team accepts, undo the middle team's acceptance and require its `accepted_at` cleared, the trade still pending, and the other acceptances kept. Accept again and require `accepted`. Seed `--case=overlapping` and require both offers to show the same team accepted without adding their holds; make one unanimous and require the 409 `roster_hold` conflict for the other, then have the other offer's proposer withdraw it and require the first to complete. Every blocked write path returns 409 with `code: 'roster_hold'` and the `conflicts` array.
- **Analyze and history.** Open the analyzer from a trade and from its section. Require asset identities and results. Open History and compare a completed offer’s assets and date.
- **Filter History.** Require Completed + Accepted, Mine off and no text on entry. Search by player, pick and manager across the ten-row boundary. Select Rejected in the status menu, press Done, then toggle Mine. Compare cards and counts with the signed-in member’s visible trades, including third-team participation. Check that a different member cannot find a private rejection. Check Back from Details, a player and Revalue at a saved scroll position. Clear only the search, then Reset everything. Distinguish failed refresh, offline and no matches.
- **Trade block.** Open its section, list a rostered player, reopen, and remove the listing. Verify stored listing changes.

**Trade player stats.** Run `node tools/verify/trade-player-stats.mjs "$EVIDENCE"`; the [helper reference](../../../../tools/verify/README.md) describes its receipt contract.
The receipt must cover every entry point: propose, edit and counter asset columns with separate Add/Remove and unchanged picks; stats targets scoped to their asset column in every builder; multi-team routes and summary; removal and restore through the summary; proposal review and its roster plan; received, sent and completed offer cards and details; analyzer rows; own and other trade-block listings and roster picker; pending-acceptance roster plan and both trade activity groupings; a no-stats player; tab order, visible focus and token-sized targets; equal Add/Remove widths at every viewport; and seeded descending builder order.

The completed fixtures use the real proposal, acceptance, and completion rules; a completed pick exchange proves pick rows still open trade details.
The first manager receives a reverse offer; the second receives the original.
Success requires the named receipt for every documented entry point at every requested viewport, and capture names must be unique within a viewport.

**Trade picker.** Open either side's `Add players, picks or FAAB` control (or `Add players or picks` when FAAB is off) at 390×844 and 375×812.
Player rows use the Roster tags: `R` for a rookie, the age, and `Yr N` from `years_exp + 1`; an unknown age or experience shows no tag.
The seed gives no birthdates and only rookies or `years_exp=3`, so set a rookie, an unknown and a veteran on both teams in the disposable database first.
Search, scroll the picker list, open a fully visible player's profile, then return with the profile's Back and with browser Back.
Require the picker to reopen on the same side with the same search, filtered rows and scroll position. Close it and require the same partner, players, picks, FAAB, notes and expiry, with nothing added.
From Offers, scroll down to a sent offer, open a player there and require Back to return to that same place in the list.
From the player's page, start an offer elsewhere instead, such as from Trade block, and require none of the earlier trade in it. Sending or discarding removes only that visit's draft from `sessionStorage`. Compare earlier proposals, edits, counters and multi-team drafts byte for byte, including notes, expiry, FAAB, routes and roster plans. Changing league or signing out clears all trade drafts.
Tap Add on two players in a row and require the picker to stay open, show both rows selected with Remove controls, let Remove toggle a player back to Add without closing, and keep every asset intact after closing the picker. Choosing a pick or editing FAAB also keeps the picker open.
Require draft picks in the order the Picks screen uses: by year, then round, then the slot each label shows.

**Trade grouping.** Run `node tools/verify/trade-grouping.mjs "$EVIDENCE" --label=<name> --teams=2|3 --width=<w> --height=<h> [--details=1]`.
It opens its own headless WebKit touch context, signs in through the form, builds a draft through visible controls, and never sends it.
Propose Trade shows `You get` and `<team> gets` sections above Trade value; every row says `From <team>`. Review shows the same sections inside the Draft card, with Trade value directly under it and no Details toggle.
The helper compares every shown section and row with the draft in `sessionStorage` (`pancake:trade-composer-draft`) on both screens. The three-team draft sends two assets from different teams to you.
Add, remove and reroute run with the edited sender panel scrolled below the summary. The helper fails on more than 2 px of movement or any sideways scroll.
Removing from the very last panel at the bottom lets the browser clamp the scroll by the removed row's height; the receipt marks it `bottomClamp` and the old build behaves the same.
`--details=1` opens Trade value details first, which used to collapse into a spinner during each update.

## Gotchas

- The fixtures include received offers for both managers, completed two-team and multi-team history, and a rostered player without statistics.
- Do not test acceptance by directly updating a trade’s status.
- Review ownership and destination for every asset; two columns that merely render are insufficient proof.
- Capture builder and review at both widths. The team columns must remain readable.
- The routing sheet names your own team by team name, while the grouped sections call it `You`.
- Tap only a fully visible picker row; the browser scrolls a half-hidden row into view first, which changes the offset you compare.
