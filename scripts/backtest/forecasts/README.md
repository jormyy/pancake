# Forecast audit

For probabilities **during games**, see the [timed NBA replay and held-out results](live.md). The matchup audit below observes teams before the day's games start.

## Run locally or on an isolated runner

Use Node 26, `npm ci` and an empty directory outside the checkout. Only the two collection commands need the network. The audit runs the real model functions in memory. It needs no account, private league or database.

```sh
npm run backtest:pick-slots:collect -- "$DATA" --sleeper
node scripts/backtest/forecasts/sleeper-archive.mjs "$DATA"
npm run backtest:pick-slots -- "$DATA"
npm run backtest:forecasts -- "$DATA" fit "$REFERENCE" sleeper
npm run backtest:forecasts -- "$DATA" holdout "$REFERENCE" sleeper
npm run backtest:forecasts -- "$DATA" confirm "$REFERENCE" sleeper
npm run backtest:forecasts -- "$DATA" automatic "$REFERENCE" sleeper
```

`REFERENCE` is the **trusted source file** of another worker, `supabase/functions/matchup-forecast/compute.ts` in a second checkout with its adjacent shared modules. The audit gives both workers the same inputs, alternates their order and scores each on its own odds and point totals. To try another constant, edit that copy. Omit the argument to score only the current worker. Do not use an untrusted module.

The last argument is the best projection source available: `season` (default), `internal`, `sleeper` or `sleeper-prior`. A player missing from a source falls through to the next one, as in production. Freeze a candidate on `fit` before opening another set. Timings are per-call wall time on one Linux runner, excluding data collection, database reads, replay setup and network.

## What generates predictions

- **Head to head.** `supabase/functions/matchup-forecast/compute.ts` chooses saved starts or optimizes unfilled automatic slots. It freezes estimates on tipoff and scales remaining live points and variance by time left. Sources are dated fresh projections, then the season average, then zero; the worker flags the last two. A Sleeper or internal projection counts 70% and the season average 30%. FantasyPros values stand alone because no dated archive exists to test a blend. One start has a standard deviation of half the average season score on the two rosters, before widening its variance by 20% for each day left in the matchup. Until those averages show any scoring, this week's projections set that level. `core/src/forecast/matchup.ts` combines remaining points with current scores and evaluates the normal score difference; zero variance gives a deterministic result. `components/MatchupForecastSummary.tsx` splits a tie equally and falls back to a share of projected totals if odds are absent. That display fallback is not a fitted probability.
- **Season and draft.** `core/src/picks/projectedSlots.ts` simulates remaining weeks, injuries, roster strength, future aging and rookies, taxi and waiver limits, ownership, swaps and draft order. The engine produces slot probabilities, expected positions and a unique displayed order. `supabase/functions/_shared/pickPredictionWork.ts` turns those probabilities into fractional thirds and a weighted trade price. A fixed slot overrides the projection. The older logistic `predictPickFinishes` in `supabase/functions/_shared/pickPredictions.ts` has no production callers; its value-weighting helper still runs. Trade and dynasty rankings are utility scores, not event probabilities.
- **Postseason.** `lib/playoff-projection.ts` seeds the current standings using `lib/scoring.ts`, marks unresolved ties, and uses the real bracket once available. Clinch notifications are rules, not predictions. There is no separate probability of qualification or winning the title. Track entrants and seeds against final standings, not Brier or log loss for invented probabilities.
- **Players.** `supabase/sql/functions/by-name/public/get_league_projection_rows.sql` and `supabase/sql/functions/by-name/private/public_projection_rows.sql` score daily and weekly inputs. Sleeper takes priority, with fallbacks for missing games. FantasyPros daily, weekly average and weekly total require compatible scoring. `supabase/functions/sync-projections/index.ts` averages played stat lines over up to four weeks; season averages are the last fallback. `lib/projections.ts` scores day-specific Sleeper stats, and the optimizer, comparison views and dynasty tools consume projections rather than fitting new probabilities. Scheduled game counts, scoring multipliers and actual draft order are deterministic transformations.

## Data and scoring

The [pick replay](../pick-slots/README.md) supplies ten-team simulated leagues over real ESPN boxes. The six October–April extracts contained 946, 1,231, 1,231, 1,232, 1,234 and 1,235 events respectively. They include the collector's season-type classifications, not a claim of complete NBA coverage. The shortened 2020–21 prior stops before May. Results are **not** observed manager decisions or live production accuracy.

- Fit on 20 odd-numbered leagues, 2021–22 through 2023–24 for matchups and players. For matchups, use 100 even-numbered leagues (2–200) in 2024–25 and 2025–26, then 100 different ones (202–400) in those same two seasons. The second group changes simulated managers, not the underlying NBA games. Pick horizons use all five target seasons, split by league.
- Set the week's saved lineups on Monday from prior positions, team, season production and appearance in one of the last two team games. Use the actual schedule as known; schedule changes are not reconstructed. No later player appearance may choose a start. An absent starter still occupies the slot and scores zero. Daily observations precede tipoff, include only earlier scores and history, and require a game day and a remaining start. A week without Monday boxes is omitted. For automatic lineups, another 20 leagues (402–440, even) choose starts each morning with the same roster and updated pre-tip averages. The audit checks those daily choices against the worker without disclosing them to earlier forecasts. The independent pick replay uses its existing daily manager rules, including simulated knowledge of who plays that day. Daily observations share outcomes, and leagues share NBA players: counts are not independent trials.
- Sleeper keeps past daily projections, but only each game's **last** version. A replayed forecast carries the player's newest row up to that morning forward for at most seven days; it never reads a later date. The same day's row can still hold a scratch announced after the morning, so `sleeper-prior` stops at the day before. Real forecasts should fall between those two rows. The archive is matched to box scores by player name and game dates. It holds no injury bulletins, so a manual starter ruled out early in the week is not measured separately.
- Score one side per matchup, ties as half wins. Brier is mean squared probability error. For picks sum squared errors across all slots per pick; tier targets split a boundary slot between its thirds. Log loss uses natural logs with a probability floor of 1e-12. Calibration error (ECE) is the count-weighted gap between predicted and observed frequency in ten equal bins, pooled across classes for picks. The JSON includes binary bin counts, mean predictions and observed rates. Lower is better. Point estimates use mean absolute error (MAE), root mean square error (RMSE) and bias, not probability scores.

## Results

The previous worker gave each player the sample variance of the last 30 games, widened by days left only for season averages. Provider and internal projections kept the unwidened spread, so their odds were too certain: forecasts of 80–90% on Sleeper projections averaged 85.3% and won 76.1%. The current worker averages 85.2% and wins 83.7% there. It needs no box-score history, which removes that query, its stored rows and its index.

| Matchup replay | Source | Forecasts | Brier before → after | Log loss before → after | ECE before → after | Median µs |
|---|---|---:|---:|---:|---:|---:|
| Development | Sleeper | 32,295 | .101438 → .096126 | .339199 → .299771 | 4.48% → 1.05% | 74 → 71 |
| Development | Four-week internal | 32,295 | .114844 → .108087 | .393150 → .338310 | 5.96% → 2.39% | 64 → 61 |
| Development | Season average | 32,295 | .106386 → .107034 | .329366 → .333770 | 0.40% → 2.06% | 69 → 66 |
| Holdout | Sleeper | 105,982 | .107268 → .102159 | .359257 → .317735 | 4.57% → 0.57% | 70 → 67 |
| Holdout | Sleeper, day before | 105,982 | .122920 → .115423 | .425786 → .359547 | 6.56% → 2.43% | 75 → 68 |
| Holdout | Four-week internal | 105,982 | .124866 → .117831 | .420256 → .364579 | 6.26% → 2.08% | 63 → 59 |
| Holdout | Season average | 105,982 | .117133 → .117627 | .360307 → .363299 | 0.32% → 1.84% | 63 → 59 |
| Fresh leagues | Sleeper | 105,975 | .106948 → .101901 | .356263 → .317271 | 4.46% → 0.39% | 68 → 65 |
| Fresh leagues | Four-week internal | 105,975 | .121903 → .115578 | .411383 → .359933 | 5.90% → 1.50% | 62 → 58 |
| Fresh leagues | Season average | 105,975 | .115222 → .115500 | .356451 → .359017 | 0.59% → 1.28% | 62 → 58 |
| Automatic | Sleeper | 21,197 | .093368 → .091338 | .300268 → .289072 | 2.40% → 2.43% | 231 → 232 |
| Automatic | Sleeper, day before | 21,197 | .111598 → .105732 | .368724 → .329914 | 4.69% → 0.75% | 224 → 223 |
| Automatic | Four-week internal | 21,197 | .123303 → .116503 | .416389 → .362586 | 6.36% → 1.93% | 206 → 202 |
| Automatic | Season average | 21,197 | .113990 → .114145 | .353942 → .356623 | 0.94% → 1.54% | 209 → 205 |

**Where it is worse.**

- With neither a provider nor a recent-form value for anyone, saved lineups are slightly worse (.4% on Brier in the holdout), and calibration error rises by 0.6 to 1.7 points in the table above. That is the last fallback in production, and keeping it exact would keep the history query.
- On the matchup's closing day, Sleeper Brier is level or slightly worse (.0339 to .0343 in the holdout, unchanged in the fresh leagues). All six earlier days improve in every Sleeper and internal group except automatic day six (.0571 to .0574).
- Automatic lineups on Sleeper projections gain on Brier and log loss, but calibration error does not improve (2.40% to 2.43%).
- With automatic lineups on Sleeper projections, Yahoo scoring loses slightly on Brier (.08160 to .08164) and calibration (2.9% to 3.6%), and half-point scoring on calibration (3.0% to 3.2%). Season averages alone lose on Brier under both.
- If every forecast already held each day's final provider number, which none can, the new spread would be too wide: Brier .0710 to .0750 with saved lineups.

The blend also moves the point totals: average miss per team falls from 72.91 to 71.21 on Sleeper and from 116.66 to 115.49 on internal projections. Season-average totals are identical by design.

### Other scoring systems and longer matchups

These replays ran once, after the constants were frozen, in a one-off copy of this harness on other simulated leagues. Everything above uses the scoring in `scripts/backtest/pick-slots/backtest.mjs`. Yahoo scoring is points 1, rebounds 1.2, assists 1.5, steals and blocks 3, turnovers −1. Half-point scoring is points, rebounds, assists and threes .5, steals and blocks 1, turnovers −.5. Those two and the two-week matchups, which join pairs of weeks, use 2024–25 and 2025–26. The 2026–27 rows cover its first nine weeks. The archive has no Sleeper projections for 2017–19. Automatic lineups here also skip players Sleeper had ruled out. Each entry is before → after.

| Replay | Source | Forecasts | Brier | Log loss | ECE |
|---|---|---:|---:|---:|---:|
| Yahoo, saved | Sleeper | 8,480 | .09544 → .09039 | .3330 → .2844 | 5.1% → 1.6% |
| Yahoo, saved | Internal | 8,480 | .12519 → .11484 | .4805 → .3579 | 8.1% → 2.2% |
| Yahoo, saved | Season average | 8,480 | .11663 → .11612 | .3664 → .3618 | 3.0% → 2.3% |
| Yahoo, automatic | Sleeper | 8,478 | .08160 → .08164 | .2719 → .2623 | 2.9% → 3.6% |
| Yahoo, automatic | Internal | 8,478 | .08739 → .08439 | .3031 → .2695 | 3.7% → 2.6% |
| Yahoo, automatic | Season average | 8,478 | .08371 → .08473 | .2659 → .2704 | 1.7% → 2.7% |
| Half-point, saved | Sleeper | 8,476 | .09209 → .08832 | .3411 → .2824 | 4.3% → 1.6% |
| Half-point, saved | Internal | 8,476 | .11745 → .10776 | .4229 → .3347 | 7.3% → 1.7% |
| Half-point, saved | Season average | 8,476 | .10752 → .10747 | .3358 → .3345 | 1.8% → 1.6% |
| Half-point, automatic | Sleeper | 8,477 | .08052 → .07980 | .2771 → .2587 | 3.0% → 3.2% |
| Half-point, automatic | Internal | 8,477 | .08703 → .08355 | .3073 → .2686 | 3.8% → 2.6% |
| Half-point, automatic | Season average | 8,477 | .08206 → .08243 | .2645 → .2661 | 2.3% → 2.6% |
| Two weeks, saved | Sleeper | 16,960 | .10405 → .09506 | .4007 → .2969 | 6.3% → 1.2% |
| Two weeks, saved | Internal | 16,960 | .11391 → .10374 | .4427 → .3233 | 6.8% → 1.6% |
| Two weeks, saved | Season average | 16,960 | .10885 → .10212 | .3952 → .3179 | 4.4% → 1.4% |
| Two weeks, automatic | Sleeper | 16,960 | .09039 → .08599 | .3184 → .2721 | 4.3% → 1.4% |
| Two weeks, automatic | Internal | 16,960 | .10083 → .09198 | .3748 → .2888 | 5.7% → 0.9% |
| Two weeks, automatic | Season average | 16,960 | .09299 → .08903 | .3300 → .2804 | 2.8% → 1.1% |
| 2026–27, saved | Sleeper | 9,440 | .11882 → .11262 | .3909 → .3482 | 5.6% → 2.5% |
| 2026–27, saved | Internal | 9,440 | .12369 → .11830 | .4080 → .3696 | 5.6% → 2.1% |
| 2026–27, saved | Season average | 9,440 | .11803 → .11872 | .3635 → .3692 | 1.0% → 2.0% |
| 2026–27, automatic | Sleeper | 9,440 | .09995 → .09762 | .3213 → .3069 | 2.7% → 1.3% |
| 2026–27, automatic | Internal | 9,440 | .10398 → .10003 | .3451 → .3160 | 3.5% → 0.5% |
| 2026–27, automatic | Season average | 9,440 | .10047 → .09932 | .3179 → .3133 | 2.9% → 0.9% |
| 2017–19, saved | Internal | 17,120 | .09603 → .09197 | .3238 → .2942 | 4.3% → 1.7% |
| 2017–19, saved | Season average | 17,120 | .09115 → .09159 | .2858 → .2919 | 1.1% → 1.6% |
| 2017–19, automatic | Internal | 17,600 | .09598 → .09174 | .3255 → .2922 | 4.2% → 1.8% |
| 2017–19, automatic | Season average | 17,600 | .09050 → .09085 | .2841 → .2887 | 1.4% → 1.5% |

### How the constants were chosen

All choices used the 2021–22 to 2023–24 development games. The score is mean log loss over the three scoring systems with saved and automatic lineups, counting Sleeper odds twice and season-average odds once. Lower is better. Sample variance alone scored .31400, and widening it with the previous worker's day table on every source .27642.

| Variance added per day left | Spread .45 | Spread .47 | **Spread .50** | Spread .52 | Spread .55 |
|---|---:|---:|---:|---:|---:|
| 10% | .27921 | .27641 | .27481 | – | – |
| 15% | .27585 | .27412 | .27341 | – | – |
| **20%** | .27395 | .27309 | **.27309** | .27369 | .27470 |
| 25% | – | – | .27346 | .27457 | .27602 |
| 30% | – | – | .27429 | .27582 | .27765 |

A spread of .47 ties to five places; .50 has the lower calibration error on saved lineups (1.1% against 1.7%). Discounting later days by 20% scored .27132, but put the odds against the projected winner in 1.2% of forecasts, so it was not used.

The 70% weight has the lowest average miss on single player games from a player's tenth game on: 9.89 points, against 9.97 for Sleeper alone and 9.94 at 50%. On matchup odds 50% was slightly better still with saved lineups (Brier .09378 against .09405, and .09509 for Sleeper alone). With each day's final provider number, which already knows late scratches, 70% was best there too (.07683 against .07702).

Also rejected on development games, or level with a simpler rule: a lookup table by days left on every source, spreads proportional to each projection, an error shared by a player's games in one week, season averages ahead of internal ones, and a separate spread for zero estimates.

### Other forecasts

| Other forecasts, first holdout | N | Brier | Log loss | ECE | Median µs |
|---|---:|---:|---:|---:|---:|
| Draft slot, 2,000 draws | 60,000 | .836920 | 2.034739 | .171% | 4,718 per snapshot |
| Draft slot, 1,000 draws | 60,000 | .837245 | 2.037803 | .094% | 2,508 per snapshot |
| Trade tier, 2,000 draws | 60,000 | .458705 | .906871 | .661% | Same simulation |
| Trade tier, 1,000 draws | 60,000 | .458920 | .907802 | .627% | Same simulation |
| Retired tier model, proxy inputs | 60,000 | .635086 | 1.296928 | 17.28% | 282 per snapshot |
| Points share if all odds were absent | 105,981 | .217357 | .628235 | 28.60% | .40 per matchup |

Keep 2,000 draws: less sampling saved time but worsened both proper scores in both groups. All eight existing slot-distance limits held. In this group mean absolute miss was 1.91 slots for the expected position and 2.09 for the unique displayed order. The retired model uses preseason player projections in place of unavailable historical trade prices. Points share is a counterfactual on the same estimated totals, not measured frequency or accuracy of missing-odds rows. Neither is a substitute for the current models.

Current standings correctly identified 80.33%, 86.25% and 91.42% of final playoff entrants after weeks 4, 8 and 12, with exact seeds at 25.08%, 32.42% and 43.00% (1,200 entries per checkpoint; median 20 µs per bracket). No change to seeding rules.

| Player prediction | N | MAE | RMSE | Median µs for arithmetic |
|---|---:|---:|---:|---:|
| Season average | 32,139 | 9.913 | 12.796 | 3.86 |
| Four-week internal | 32,139 | 10.141 | 13.098 | 3.58 |
| Last five within that window | 32,139 | 10.375 | 13.420 | 2.94 |
| Recent 30 | 32,139 | 10.032 | 12.830 | .36 on prepared fantasy points |
| Four weeks plus five season-average games | 32,139 | 9.899 | 12.777 | Requires both inputs |
| Pregame Sleeper | 1,507 | 10.318 | 13.393 | .58 on prepared stats |

Internal and season rows reconstruct stat rounding and scoring for played games with prior observations in the four-week window. A shorter history lost accuracy. Pregame Sleeper is a different cohort: two October 2026 fixture weeks matched to 92 completed games by date, team and unique normalized name. Of 2,330 projections, 456 lacked a unique match and 367 were not pre-tip; 133 matched non-appearances scored zero. Do not compare this directly with the played-only rows. No timestamped FantasyPros archive exists, and the undated parser example cannot establish accuracy.
